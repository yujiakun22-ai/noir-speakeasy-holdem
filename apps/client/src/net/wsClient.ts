import type {
  AvatarConfig,
  ClientToServerMessage,
  RoomConfig,
  ServerToClientMessage,
} from '@noir-holdem/shared';

export type WsConnectionStatus = 'disconnected' | 'connecting' | 'connected';

const PROFILE_STORAGE_KEY = 'noir_speakeasy_profile_v1';
const ROOM_TOKEN_PREFIX = 'noir_speakeasy_token_';

export const DEFAULT_AVATAR: AvatarConfig = {
  hat: 'fedora',
  glasses: 'aviator',
  mask: 'none',
  suitColor: 'charcoal',
};

export interface StoredPlayerProfile {
  nickname: string;
  avatar: AvatarConfig;
}

const VALID_HATS = new Set<AvatarConfig['hat']>(['fedora', 'bowler', 'flatcap', 'none']);
const VALID_GLASSES = new Set<AvatarConfig['glasses']>(['aviator', 'round', 'clubmaster']);
const VALID_MASKS = new Set<AvatarConfig['mask']>(['half', 'domino', 'none']);
const VALID_SUITS = new Set<AvatarConfig['suitColor']>([
  'charcoal',
  'burgundy',
  'navy',
  'pinstripe',
]);

function sanitizeAvatar(raw: unknown): AvatarConfig {
  if (typeof raw !== 'object' || raw === null) return { ...DEFAULT_AVATAR };
  const obj = raw as Record<string, unknown>;
  return {
    hat: VALID_HATS.has(obj.hat as AvatarConfig['hat'])
      ? (obj.hat as AvatarConfig['hat'])
      : DEFAULT_AVATAR.hat,
    glasses: VALID_GLASSES.has(obj.glasses as AvatarConfig['glasses'])
      ? (obj.glasses as AvatarConfig['glasses'])
      : DEFAULT_AVATAR.glasses,
    mask: VALID_MASKS.has(obj.mask as AvatarConfig['mask'])
      ? (obj.mask as AvatarConfig['mask'])
      : DEFAULT_AVATAR.mask,
    suitColor: VALID_SUITS.has(obj.suitColor as AvatarConfig['suitColor'])
      ? (obj.suitColor as AvatarConfig['suitColor'])
      : DEFAULT_AVATAR.suitColor,
  };
}

export function normalizeRoomCode(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);
}

export function loadStoredProfile(): StoredPlayerProfile {
  if (typeof window === 'undefined') {
    return { nickname: '', avatar: { ...DEFAULT_AVATAR } };
  }
  try {
    const raw = window.localStorage.getItem(PROFILE_STORAGE_KEY);
    if (!raw) return { nickname: '', avatar: { ...DEFAULT_AVATAR } };
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const nickname = typeof parsed.nickname === 'string' ? parsed.nickname.slice(0, 18) : '';
    return {
      nickname,
      avatar: sanitizeAvatar(parsed.avatar),
    };
  } catch {
    return { nickname: '', avatar: { ...DEFAULT_AVATAR } };
  }
}

export function saveStoredProfile(nickname: string, avatar: AvatarConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      PROFILE_STORAGE_KEY,
      JSON.stringify({ nickname: nickname.trim().slice(0, 18), avatar })
    );
  } catch {
    // Ignore storage quota errors in private browsing
  }
}

export function loadRoomPlayerToken(roomCode: string): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const code = normalizeRoomCode(roomCode);
  if (!code) return undefined;
  try {
    const token = window.localStorage.getItem(`${ROOM_TOKEN_PREFIX}${code}`);
    return token && token.trim().length > 0 ? token.trim() : undefined;
  } catch {
    return undefined;
  }
}

export function saveRoomPlayerToken(roomCode: string, token: string): void {
  if (typeof window === 'undefined') return;
  const code = normalizeRoomCode(roomCode);
  if (!code || !token) return;
  try {
    window.localStorage.setItem(`${ROOM_TOKEN_PREFIX}${code}`, token);
  } catch {
    // Ignore storage quota errors
  }
}

export function readRoomCodeFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('room');
  if (!raw) return null;
  const code = normalizeRoomCode(raw);
  return code.length === 6 ? code : null;
}

export function writeRoomCodeToUrl(roomCode: string | null): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  if (roomCode && normalizeRoomCode(roomCode).length > 0) {
    url.searchParams.set('room', normalizeRoomCode(roomCode));
  } else {
    url.searchParams.delete('room');
  }
  window.history.replaceState({}, '', url.toString());
}

export function buildInviteUrl(roomCode: string): string {
  if (typeof window === 'undefined') return `?room=${normalizeRoomCode(roomCode)}`;
  const url = new URL(window.location.href);
  url.searchParams.set('room', normalizeRoomCode(roomCode));
  return url.toString();
}

export async function createRoomRequest(
  initialConfig?: Partial<RoomConfig>
): Promise<{ roomCode: string }> {
  const res = await fetch('/api/rooms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(initialConfig ?? {}),
  });

  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    // Non-JSON error response
  }

  if (!res.ok) {
    const errMsg =
      typeof payload === 'object' &&
      payload !== null &&
      'error' in payload &&
      typeof (payload as { error?: unknown }).error === 'string'
        ? (payload as { error: string }).error
        : `创建包间失败 (HTTP ${res.status})`;
    throw new Error(errMsg);
  }

  const roomCode =
    typeof payload === 'object' &&
    payload !== null &&
    'roomCode' in payload &&
    typeof (payload as { roomCode?: unknown }).roomCode === 'string'
      ? normalizeRoomCode((payload as { roomCode: string }).roomCode)
      : '';

  if (!roomCode) {
    throw new Error('服务端未返回有效房间号');
  }

  return { roomCode };
}

export interface ConnectSessionParams {
  roomCode: string;
  nickname: string;
  avatar: AvatarConfig;
}

export interface WsClientHandlers {
  onStatusChange: (status: WsConnectionStatus) => void;
  onMessage: (msg: ServerToClientMessage) => void;
  onTransportError: (reason: string) => void;
}

export class SpeakeasyWsClient {
  private ws: WebSocket | null = null;
  private handlers: WsClientHandlers;
  private session: ConnectSessionParams | null = null;
  private shouldReconnect = false;
  private reconnectAttempts = 0;
  private reconnectTimerId: number | null = null;

  public constructor(handlers: WsClientHandlers) {
    this.handlers = handlers;
  }

  public connect(params: ConnectSessionParams): void {
    const code = normalizeRoomCode(params.roomCode);
    if (code.length !== 6) {
      this.handlers.onTransportError('请输入 6 位有效私密包间号');
      return;
    }

    const nickname = params.nickname.trim() || '神秘牌客';
    saveStoredProfile(nickname, params.avatar);

    this.clearReconnectTimer();
    this.shouldReconnect = true;
    this.reconnectAttempts = 0;
    this.session = {
      roomCode: code,
      nickname,
      avatar: params.avatar,
    };

    this.openSocket();
  }

  public disconnect(): void {
    this.shouldReconnect = false;
    this.session = null;
    this.reconnectAttempts = 0;
    this.clearReconnectTimer();

    if (this.ws) {
      const sock = this.ws;
      this.ws = null;
      sock.onopen = null;
      sock.onmessage = null;
      sock.onerror = null;
      sock.onclose = null;
      try {
        sock.close(1000, 'client_leave');
      } catch {
        // ignore
      }
    }
    this.handlers.onStatusChange('disconnected');
  }

  public stopAutoReconnect(): void {
    this.shouldReconnect = false;
    this.clearReconnectTimer();
  }

  public send(message: ClientToServerMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    try {
      this.ws.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  private openSocket(): void {
    if (!this.session || typeof window === 'undefined') return;

    if (this.ws) {
      const prev = this.ws;
      this.ws = null;
      prev.onopen = null;
      prev.onmessage = null;
      prev.onerror = null;
      prev.onclose = null;
      try {
        prev.close();
      } catch {
        // ignore
      }
    }

    this.handlers.onStatusChange('connecting');

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws?roomCode=${encodeURIComponent(
      this.session.roomCode
    )}`;

    let socket: WebSocket;
    try {
      socket = new WebSocket(wsUrl);
    } catch {
      this.scheduleReconnect();
      return;
    }

    this.ws = socket;

    socket.onopen = () => {
      if (this.ws !== socket || !this.session) return;
      this.reconnectAttempts = 0;
      this.handlers.onStatusChange('connected');

      const playerToken = loadRoomPlayerToken(this.session.roomCode);
      const joinMsg: ClientToServerMessage = {
        type: 'JOIN_ROOM',
        roomCode: this.session.roomCode,
        ...(playerToken ? { playerToken } : {}),
        nickname: this.session.nickname,
        avatar: this.session.avatar,
      };
      this.send(joinMsg);
    };

    socket.onmessage = (event) => {
      if (this.ws !== socket) return;
      if (typeof event.data !== 'string') return;
      try {
        const parsed = JSON.parse(event.data) as ServerToClientMessage;
        if (parsed && typeof parsed === 'object' && 'type' in parsed) {
          if (parsed.type === 'WELCOME' && this.session) {
            saveRoomPlayerToken(this.session.roomCode, parsed.issuedPlayerToken);
            writeRoomCodeToUrl(this.session.roomCode);
          }
          this.handlers.onMessage(parsed);
        }
      } catch {
        // Ignore malformed frame
      }
    };

    socket.onerror = () => {
      // Handled uniformly in onclose with backoff
    };

    socket.onclose = (ev) => {
      if (this.ws !== socket) return;
      this.ws = null;

      // 4004 / explicit non-existent room code from server should not loop infinitely
      if (ev.code === 4004) {
        this.shouldReconnect = false;
        this.handlers.onStatusChange('disconnected');
        this.handlers.onTransportError(ev.reason || '该私密包间不存在或已关闭');
        return;
      }

      if (this.shouldReconnect && this.session) {
        this.handlers.onStatusChange('connecting');
        this.scheduleReconnect();
      } else {
        this.handlers.onStatusChange('disconnected');
      }
    };
  }

  private scheduleReconnect(): void {
    if (!this.shouldReconnect || !this.session || typeof window === 'undefined') return;
    this.clearReconnectTimer();

    const baseDelay = Math.min(8000, 450 * Math.pow(2, this.reconnectAttempts));
    const jitter = Math.floor(Math.random() * 240);
    this.reconnectAttempts += 1;

    this.reconnectTimerId = window.setTimeout(() => {
      this.reconnectTimerId = null;
      this.openSocket();
    }, baseDelay + jitter);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimerId !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.reconnectTimerId);
      this.reconnectTimerId = null;
    }
  }
}
