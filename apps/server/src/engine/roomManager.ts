import { randomInt } from 'node:crypto';
import type { RoomConfig } from '@noir-holdem/shared';
import type { LedgerStore } from '../store/ledgerStore.js';
import { MAX_SEATS, TableRoom } from './tableRoom.js';

/** Unambiguous uppercase alphanumeric alphabet (excludes 0, O, 1, I) */
const ROOM_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const ROOM_CODE_LENGTH = 6;

export const DEFAULT_ROOM_CONFIG: RoomConfig = {
  smallBlind: 1,
  bigBlind: 2,
  defaultBuyIn: 200,
  turnSeconds: 20,
  allowRabbitHunt: true,
  requireApproval: true,
};

export interface RoomSummary {
  exists: boolean;
  roomCode: string;
  hostPlayerId: string;
  phase: string;
  paused: boolean;
  seatedCount: number;
  maxSeats: number;
  spectatorCount: number;
  handNumber: number;
  config: RoomConfig;
  createdAtMs: number;
}

export function normalizeInitialRoomConfig(partial?: Partial<RoomConfig>): RoomConfig {
  const smallBlind =
    partial?.smallBlind !== undefined && Number.isFinite(partial.smallBlind)
      ? Math.max(1, Math.floor(partial.smallBlind))
      : DEFAULT_ROOM_CONFIG.smallBlind;

  const rawBigBlind =
    partial?.bigBlind !== undefined && Number.isFinite(partial.bigBlind)
      ? Math.floor(partial.bigBlind)
      : Math.max(DEFAULT_ROOM_CONFIG.bigBlind, smallBlind * 2);
  const bigBlind = Math.max(smallBlind, rawBigBlind);

  const rawDefaultBuyIn =
    partial?.defaultBuyIn !== undefined && Number.isFinite(partial.defaultBuyIn)
      ? Math.floor(partial.defaultBuyIn)
      : Math.max(DEFAULT_ROOM_CONFIG.defaultBuyIn, bigBlind * 100);
  const defaultBuyIn = Math.max(bigBlind, rawDefaultBuyIn);

  const rawTurnSeconds =
    partial?.turnSeconds !== undefined && Number.isFinite(partial.turnSeconds)
      ? Math.floor(partial.turnSeconds)
      : DEFAULT_ROOM_CONFIG.turnSeconds;
  const turnSeconds = Math.max(5, Math.min(180, rawTurnSeconds));

  const allowRabbitHunt =
    partial?.allowRabbitHunt !== undefined
      ? Boolean(partial.allowRabbitHunt)
      : DEFAULT_ROOM_CONFIG.allowRabbitHunt;

  const requireApproval =
    partial?.requireApproval !== undefined
      ? Boolean(partial.requireApproval)
      : DEFAULT_ROOM_CONFIG.requireApproval;

  return {
    smallBlind,
    bigBlind,
    defaultBuyIn,
    turnSeconds,
    allowRabbitHunt,
    requireApproval,
  };
}

export class RoomManager {
  private readonly rooms = new Map<string, TableRoom>();
  private readonly ledgerStore: LedgerStore;
  private readonly timerScale: number;

  constructor(opts: { ledgerStore: LedgerStore; timerScale?: number }) {
    this.ledgerStore = opts.ledgerStore;
    this.timerScale = opts.timerScale ?? 1;
  }

  public destroy(): void {
    for (const room of this.rooms.values()) {
      room.destroy();
    }
    this.rooms.clear();
  }

  private generateUniqueRoomCode(): string {
    for (let attempt = 0; attempt < 100; attempt++) {
      let code = '';
      for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
        code += ROOM_CODE_ALPHABET[randomInt(0, ROOM_CODE_ALPHABET.length)]!;
      }
      if (!this.rooms.has(code) && !this.ledgerStore.getRoom(code)) {
        return code;
      }
    }
    throw new Error('Failed to generate unique 6-character room code');
  }

  public createRoom(initialConfig?: Partial<RoomConfig>): TableRoom {
    const roomCode = this.generateUniqueRoomCode();
    const config = normalizeInitialRoomConfig(initialConfig);
    const createdAtMs = Date.now();

    this.ledgerStore.createRoom({
      roomCode,
      hostPlayerId: '',
      config,
      createdAtMs,
    });

    const room = new TableRoom({
      roomCode,
      hostPlayerId: '',
      config,
      createdAtMs,
      ledgerStore: this.ledgerStore,
      timerScale: this.timerScale,
    });

    this.rooms.set(roomCode, room);
    return room;
  }

  public getRoom(rawCode: string): TableRoom | null {
    const code = rawCode.trim().toUpperCase();
    if (!code) return null;

    const active = this.rooms.get(code);
    if (active) return active;

    // Rehydrate room metadata from SQLite if persisted across restarts
    const stored = this.ledgerStore.getRoom(code);
    if (!stored || stored.closedAtMs !== null) {
      return null;
    }

    const rehydrated = new TableRoom({
      roomCode: stored.roomCode,
      hostPlayerId: stored.hostPlayerId,
      config: stored.config,
      createdAtMs: stored.createdAtMs,
      ledgerStore: this.ledgerStore,
      timerScale: this.timerScale,
    });

    // Restore any players who still held active stacks/rebuys in SQLite across a cold restart
    const storedPlayers = this.ledgerStore.listRoomPlayers(code);
    let nextSeatIdx = 0;
    for (const sp of storedPlayers) {
      if ((sp.currentStack > 0 || sp.pendingRebuy > 0) && nextSeatIdx < MAX_SEATS) {
        rehydrated.state.seats[nextSeatIdx] = {
          seatIndex: nextSeatIdx,
          playerId: sp.playerId,
          nickname: sp.nickname,
          avatar: sp.avatar,
          online: false,
          sitOut: false,
          waitingForBigBlind: false,
          stack: sp.currentStack,
          pendingRebuy: sp.pendingRebuy,
          currentBet: 0,
          totalCommittedThisHand: 0,
          status: 'IDLE',
          secretHoleCards: null,
          voluntarilyRevealed: [false, false],
          isPeeking: false,
        };
        nextSeatIdx += 1;
      } else {
        rehydrated.state.spectators.push({
          playerId: sp.playerId,
          nickname: sp.nickname,
          avatar: sp.avatar,
          online: false,
        });
      }
    }

    this.rooms.set(code, rehydrated);
    return rehydrated;
  }

  public getRoomSummary(rawCode: string): RoomSummary | null {
    const room = this.getRoom(rawCode);
    if (!room) return null;

    return {
      exists: true,
      roomCode: room.roomCode,
      hostPlayerId: room.state.hostPlayerId,
      phase: room.state.phase,
      paused: room.state.paused,
      seatedCount: room.getSeatedCount(),
      maxSeats: MAX_SEATS,
      spectatorCount: room.state.spectators.length,
      handNumber: room.state.handNumber,
      config: { ...room.state.config },
      createdAtMs: room.createdAtMs,
    };
  }

  public getActiveRoomCount(): number {
    return this.rooms.size;
  }
}
