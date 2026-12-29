import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  ClientToServerMessageSchema,
  type RoomConfig,
  type ServerToClientMessage,
} from '@noir-holdem/shared';
import { RoomManager } from './engine/roomManager.js';
import type { RoomClientConnection, TableRoom } from './engine/tableRoom.js';
import { LedgerStore } from './store/ledgerStore.js';

export interface BuildServerOptions {
  dbPath?: string;
  timerScale?: number;
  clientDistPath?: string;
  logger?: boolean;
}

export interface SpeakeasyServer extends FastifyInstance {
  ledgerStore: LedgerStore;
  roomManager: RoomManager;
}

function resolveClientDistDirectory(explicitPath?: string): string | null {
  const candidates = explicitPath
    ? [path.isAbsolute(explicitPath) ? explicitPath : path.resolve(process.cwd(), explicitPath)]
    : [
        fileURLToPath(new URL('../../../client/dist', import.meta.url)),
        path.resolve(process.cwd(), 'apps/client/dist'),
        path.resolve(process.cwd(), '../client/dist'),
      ];

  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, 'index.html'))) {
        return dir;
      }
    } catch {
      // ignore invalid path candidate
    }
  }
  return null;
}

function extractInitialRoomConfig(body: unknown): Partial<RoomConfig> | undefined {
  if (!body || typeof body !== 'object') {
    return undefined;
  }
  const obj = body as Record<string, unknown>;
  const source =
    obj.config && typeof obj.config === 'object'
      ? (obj.config as Record<string, unknown>)
      : obj;

  const partial: Partial<RoomConfig> = {};
  if (typeof source.smallBlind === 'number') partial.smallBlind = source.smallBlind;
  if (typeof source.bigBlind === 'number') partial.bigBlind = source.bigBlind;
  if (typeof source.defaultBuyIn === 'number') partial.defaultBuyIn = source.defaultBuyIn;
  if (typeof source.turnSeconds === 'number') partial.turnSeconds = source.turnSeconds;
  if (typeof source.allowRabbitHunt === 'boolean') partial.allowRabbitHunt = source.allowRabbitHunt;
  if (typeof source.requireApproval === 'boolean') partial.requireApproval = source.requireApproval;

  return Object.keys(partial).length > 0 ? partial : undefined;
}

export async function buildServer(opts?: BuildServerOptions): Promise<SpeakeasyServer> {
  const app = Fastify({
    logger: opts?.logger ?? false,
  });

  const ledgerStore = new LedgerStore(opts?.dbPath);
  const roomManager = new RoomManager({
    ledgerStore,
    timerScale: opts?.timerScale ?? 1,
  });

  app.decorate('ledgerStore', ledgerStore);
  app.decorate('roomManager', roomManager);

  app.addHook('onClose', async () => {
    roomManager.destroy();
    ledgerStore.close();
  });

  // Lightweight CORS support for local Vite dev / cross-port API calls
  app.addHook('onRequest', async (req, reply) => {
    if (req.url.startsWith('/api')) {
      reply.header('Access-Control-Allow-Origin', '*');
      reply.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      reply.header('Access-Control-Allow-Headers', 'Content-Type');
      if (req.method === 'OPTIONS') {
        return reply.code(204).send();
      }
    }
  });

  await app.register(fastifyWebsocket);

  // REST Endpoints
  app.get('/api/health', async () => {
    return {
      status: 'ok',
      ok: true,
      activeRooms: roomManager.getActiveRoomCount(),
      uptimeSec: Math.floor(process.uptime()),
      timestampMs: Date.now(),
    };
  });

  app.post('/api/rooms', async (req, reply) => {
    const initialConfig = extractInitialRoomConfig(req.body);
    const room = roomManager.createRoom(initialConfig);
    return reply.code(201).send({
      roomCode: room.roomCode,
      config: { ...room.state.config },
      createdAtMs: room.createdAtMs,
    });
  });

  app.get<{ Params: { roomCode: string } }>('/api/rooms/:roomCode', async (req, reply) => {
    const summary = roomManager.getRoomSummary(req.params.roomCode);
    if (!summary) {
      return reply.code(404).send({
        exists: false,
        roomCode: req.params.roomCode.trim().toUpperCase(),
        error: 'Room not found',
      });
    }
    return summary;
  });

  // WebSocket Real-Time Authoritative Channel
  app.get('/ws', { websocket: true }, (socket, req) => {
    const query = (req.query as Record<string, unknown> | undefined) ?? {};
    const queryRoomCode =
      typeof query.roomCode === 'string' && query.roomCode.trim().length > 0
        ? query.roomCode.trim().toUpperCase()
        : undefined;

    let currentRoom: TableRoom | null = null;

    const conn: RoomClientConnection = {
      connId: `ws_${randomBytes(6).toString('hex')}`,
      playerId: null,
      send: (msg: ServerToClientMessage) => {
        if (socket.readyState === 1) {
          socket.send(JSON.stringify(msg));
        }
      },
      close: () => {
        try {
          socket.close();
        } catch {
          // ignore close error
        }
      },
    };

    socket.on('message', (rawBuffer: Buffer | ArrayBuffer | Buffer[]) => {
      let rawText: string;
      try {
        rawText =
          typeof rawBuffer === 'string'
            ? rawBuffer
            : Buffer.isBuffer(rawBuffer)
              ? rawBuffer.toString('utf8')
              : Array.isArray(rawBuffer)
                ? Buffer.concat(rawBuffer).toString('utf8')
                : Buffer.from(rawBuffer).toString('utf8');
      } catch {
        conn.send({ type: 'ACTION_REJECTED', reason: 'Unreadable message payload' });
        return;
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        conn.send({ type: 'ACTION_REJECTED', reason: 'Malformed JSON payload' });
        return;
      }

      if (
        parsedJson &&
        typeof parsedJson === 'object' &&
        (parsedJson as Record<string, unknown>).type === 'JOIN_ROOM' &&
        !(parsedJson as Record<string, unknown>).roomCode &&
        queryRoomCode
      ) {
        (parsedJson as Record<string, unknown>).roomCode = queryRoomCode;
      }

      const parsed = ClientToServerMessageSchema.safeParse(parsedJson);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        conn.send({
          type: 'ACTION_REJECTED',
          reason: issue ? `Invalid message: ${issue.message}` : 'Invalid message schema',
        });
        return;
      }

      const msg = parsed.data;
      if (msg.type === 'JOIN_ROOM') {
        const targetCode = (msg.roomCode || queryRoomCode || '').trim().toUpperCase();
        const room = roomManager.getRoom(targetCode);
        if (!room) {
          conn.send({
            type: 'ACTION_REJECTED',
            reason: `Room ${targetCode || '(empty)'} does not exist`,
            code: 'ROOM_NOT_FOUND',
          });
          try {
            socket.close(4004, 'Room not found');
          } catch {
            // ignore close error
          }
          return;
        }
        if (currentRoom && currentRoom !== room) {
          currentRoom.handleDisconnect(conn);
        }
        currentRoom = room;
        room.handleJoin(conn, {
          playerToken: msg.playerToken,
          nickname: msg.nickname,
          avatar: msg.avatar,
        });
        return;
      }

      if (!currentRoom) {
        conn.send({
          type: 'ACTION_REJECTED',
          reason: 'Send JOIN_ROOM before issuing table actions',
        });
        return;
      }

      currentRoom.handleClientMessage(conn, msg);
    });

    const cleanup = () => {
      if (currentRoom) {
        currentRoom.handleDisconnect(conn);
        currentRoom = null;
      }
    };

    socket.on('close', cleanup);
    socket.on('error', cleanup);
  });

  // Static serving of built client SPA when available
  const clientDistDir = resolveClientDistDirectory(opts?.clientDistPath);
  if (clientDistDir) {
    await app.register(fastifyStatic, {
      root: clientDistDir,
      prefix: '/',
      wildcard: false,
    });

    app.setNotFoundHandler((req, reply) => {
      if (
        req.url === '/api' ||
        req.url.startsWith('/api/') ||
        req.url === '/ws' ||
        req.url.startsWith('/ws?')
      ) {
        return reply.code(404).send({ error: 'Not Found' });
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        return reply.sendFile('index.html');
      }
      return reply.code(404).send({ error: 'Not Found' });
    });
  } else {
    app.get('/', async () => ({
      service: 'noir-speakeasy-holdem-server',
      status: 'ok',
      clientBuilt: false,
    }));
  }

  return app as unknown as SpeakeasyServer;
}
