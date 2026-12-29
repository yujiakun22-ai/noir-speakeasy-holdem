import { randomBytes, randomInt } from 'node:crypto';
import {
  calculateAllInEquity,
  computeLegalActions,
  createOrderedDeck,
  distributeOddChipsClockwise,
  evaluate7Cards,
  slicePots,
  type AvatarConfig,
  type CardCode,
  type ClientToServerMessage,
  type GameActionKind,
  type HandSettlementSummary,
  type HandWinnerDetail,
  type PotSlice,
  type RoomConfig,
  type RtcSignalPayload,
  type ServerToClientMessage,
} from '@noir-holdem/shared';
import { hashPlayerToken, type LedgerStore } from '../store/ledgerStore.js';
import { projectRoomStateForViewer } from './fogOfWar.js';
import type {
  AuthoritativeRoomState,
  AuthoritativeSeatState,
  DepartedHandCommit,
} from './types.js';

export const MAX_SEATS = 8;

export interface RoomClientConnection {
  connId: string;
  playerId: string | null;
  send: (msg: ServerToClientMessage) => void;
  close: () => void;
}

/**
 * Cryptographically secure Fisher-Yates shuffle using `node:crypto` `randomInt`.
 */
export function createShuffledDeck(): CardCode[] {
  const deck = [...createOrderedDeck()];
  for (let i = deck.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1);
    const tmp = deck[i]!;
    deck[i] = deck[j]!;
    deck[j] = tmp;
  }
  return deck;
}

function clampInt8(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(-127, Math.min(127, Math.round(n)));
}

export interface TableRoomOptions {
  roomCode: string;
  hostPlayerId?: string;
  config: RoomConfig;
  createdAtMs?: number;
  ledgerStore: LedgerStore;
  timerScale?: number;
}

export class TableRoom {
  public readonly roomCode: string;
  public readonly createdAtMs: number;
  public readonly state: AuthoritativeRoomState;

  private readonly ledgerStore: LedgerStore;
  private readonly timerScale: number;
  private readonly connectionsByPlayerId = new Map<string, Set<RoomClientConnection>>();
  private readonly autoApprovedPlayers = new Set<string>();

  // Per-street betting state
  private lastFullRaiseDelta = 2;
  private fullRaiseCount = 0;
  private actedOnStreet: boolean[] = Array.from({ length: MAX_SEATS }, () => false);
  private actedAtFullRaiseCount: Array<number | null> = Array.from(
    { length: MAX_SEATS },
    () => null
  );

  // Per-hand tracking for Rabbit Hunt eligibility & mid-hand forced standups
  private handParticipantIds = new Set<string>();
  private departedHandCommits: DepartedHandCommit[] = [];

  // Active timers (all cleared on transitions & room destroy)
  private turnTimer: ReturnType<typeof setTimeout> | null = null;
  private autoStartTimer: ReturnType<typeof setTimeout> | null = null;
  private foldWindowTimer: ReturnType<typeof setTimeout> | null = null;
  private runoutTimer: ReturnType<typeof setTimeout> | null = null;
  private showdownTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  constructor(opts: TableRoomOptions) {
    this.roomCode = opts.roomCode;
    this.createdAtMs = opts.createdAtMs ?? Date.now();
    this.ledgerStore = opts.ledgerStore;
    this.timerScale = opts.timerScale ?? 1;

    this.state = {
      roomCode: opts.roomCode,
      hostPlayerId: opts.hostPlayerId ?? '',
      paused: false,
      config: { ...opts.config },
      phase: 'WAITING',
      handNumber: 0,
      handId: null,
      actionSeq: 0,
      dealerSeat: null,
      smallBlindSeat: null,
      bigBlindSeat: null,
      actingSeat: null,
      turnDeadlineMs: null,
      currentBet: 0,
      minRaiseTo: opts.config.bigBlind,
      toCallForActing: 0,
      canActingRaise: false,
      riverSweatActive: false,
      winnerSeatOnFold: null,
      deckStub: [],
      communityCards: [],
      rabbitCards: [],
      canRabbitHunt: false,
      pots: [],
      seats: Array.from({ length: MAX_SEATS }, () => null),
      spectators: [],
      pendingApprovals: [],
    };
  }

  public destroy(): void {
    this.destroyed = true;
    this.clearAllTimers();
    this.connectionsByPlayerId.clear();
  }

  private clearTurnTimer(): void {
    if (this.turnTimer) {
      clearTimeout(this.turnTimer);
      this.turnTimer = null;
    }
  }

  private clearAutoStartTimer(): void {
    if (this.autoStartTimer) {
      clearTimeout(this.autoStartTimer);
      this.autoStartTimer = null;
    }
  }

  private clearFoldWindowTimer(): void {
    if (this.foldWindowTimer) {
      clearTimeout(this.foldWindowTimer);
      this.foldWindowTimer = null;
    }
  }

  private clearRunoutTimer(): void {
    if (this.runoutTimer) {
      clearTimeout(this.runoutTimer);
      this.runoutTimer = null;
    }
  }

  private clearShowdownTimer(): void {
    if (this.showdownTimer) {
      clearTimeout(this.showdownTimer);
      this.showdownTimer = null;
    }
  }

  private clearAllTimers(): void {
    this.clearTurnTimer();
    this.clearAutoStartTimer();
    this.clearFoldWindowTimer();
    this.clearRunoutTimer();
    this.clearShowdownTimer();
  }

  private scaleMs(baseMs: number, minMs = 15): number {
    return Math.max(minMs, Math.round(baseMs * this.timerScale));
  }

  public isPlayerOnline(playerId: string): boolean {
    const conns = this.connectionsByPlayerId.get(playerId);
    return Boolean(conns && conns.size > 0);
  }

  public getSeatedCount(): number {
    return this.state.seats.filter((s) => s !== null).length;
  }

  private findSeatByPlayerId(playerId: string): AuthoritativeSeatState | null {
    for (const seat of this.state.seats) {
      if (seat && seat.playerId === playerId) {
        return seat;
      }
    }
    return null;
  }

  private isHandInFlight(): boolean {
    return (
      this.state.phase === 'PREFLOP' ||
      this.state.phase === 'FLOP' ||
      this.state.phase === 'TURN' ||
      this.state.phase === 'RIVER' ||
      this.state.phase === 'ALLIN_RUNOUT'
    );
  }

  private sendToPlayer(playerId: string, msg: ServerToClientMessage): void {
    const conns = this.connectionsByPlayerId.get(playerId);
    if (!conns) return;
    for (const conn of conns) {
      conn.send(msg);
    }
  }

  private reject(conn: RoomClientConnection, reason: string): void {
    conn.send({ type: 'ACTION_REJECTED', reason });
  }

  public broadcastRoomState(): void {
    if (this.destroyed) return;
    for (const [playerId, conns] of this.connectionsByPlayerId.entries()) {
      if (conns.size === 0) continue;
      const projected = projectRoomStateForViewer(this.state, playerId);
      const msg: ServerToClientMessage = { type: 'ROOM_STATE', state: projected };
      for (const conn of conns) {
        conn.send(msg);
      }
    }
  }

  public broadcastMessage(msg: ServerToClientMessage, excludePlayerId?: string): void {
    if (this.destroyed) return;
    for (const [playerId, conns] of this.connectionsByPlayerId.entries()) {
      if (excludePlayerId && playerId === excludePlayerId) continue;
      for (const conn of conns) {
        conn.send(msg);
      }
    }
  }

  public broadcastLedger(): void {
    if (this.destroyed) return;
    const ledger = this.ledgerStore.getLedgerSnapshot(this.roomCode, true);
    this.broadcastMessage({ type: 'LEDGER_UPDATED', ledger });
  }

  public handleJoin(
    conn: RoomClientConnection,
    payload: {
      playerToken?: string;
      nickname: string;
      avatar: AvatarConfig;
    }
  ): void {
    const cleanNickname = payload.nickname.trim().slice(0, 24) || 'Guest';
    const avatar = { ...payload.avatar };

    let playerId: string;
    let issuedPlayerToken: string;

    if (payload.playerToken && payload.playerToken.trim().length > 0) {
      const providedToken = payload.playerToken.trim();
      const tokenHash = hashPlayerToken(providedToken);
      const existing = this.ledgerStore.findPlayerByTokenHash(this.roomCode, tokenHash);
      if (existing) {
        playerId = existing.playerId;
        issuedPlayerToken = providedToken;
      } else {
        playerId = `p_${randomBytes(6).toString('hex')}`;
        issuedPlayerToken = randomBytes(24).toString('base64url');
      }
    } else {
      playerId = `p_${randomBytes(6).toString('hex')}`;
      issuedPlayerToken = randomBytes(24).toString('base64url');
    }

    const tokenHash = hashPlayerToken(issuedPlayerToken);
    this.ledgerStore.upsertPlayer({
      roomCode: this.roomCode,
      playerId,
      playerTokenHash: tokenHash,
      nickname: cleanNickname,
      avatar,
    });

    conn.playerId = playerId;
    let connSet = this.connectionsByPlayerId.get(playerId);
    if (!connSet) {
      connSet = new Set();
      this.connectionsByPlayerId.set(playerId, connSet);
    }
    connSet.add(conn);

    // Restore seat or spectator session
    const existingSeat = this.findSeatByPlayerId(playerId);
    if (existingSeat) {
      existingSeat.nickname = cleanNickname;
      existingSeat.avatar = avatar;
      existingSeat.online = true;
    } else {
      const spec = this.state.spectators.find((s) => s.playerId === playerId);
      if (spec) {
        spec.nickname = cleanNickname;
        spec.avatar = avatar;
        spec.online = true;
      } else {
        this.state.spectators.push({
          playerId,
          nickname: cleanNickname,
          avatar,
          online: true,
        });
      }
    }

    // Assign host if unassigned, or auto-transfer if current host is offline and another player connects
    if (!this.state.hostPlayerId) {
      this.state.hostPlayerId = playerId;
      this.ledgerStore.updateRoomHost(this.roomCode, playerId);
    } else if (
      this.state.hostPlayerId !== playerId &&
      !this.isPlayerOnline(this.state.hostPlayerId)
    ) {
      this.state.hostPlayerId = playerId;
      this.ledgerStore.updateRoomHost(this.roomCode, playerId);
    }

    const welcomeState = projectRoomStateForViewer(this.state, playerId);
    conn.send({
      type: 'WELCOME',
      selfPlayerId: playerId,
      issuedPlayerToken,
      state: welcomeState,
    });

    const ledger = this.ledgerStore.getLedgerSnapshot(this.roomCode, true);
    conn.send({
      type: 'LEDGER_UPDATED',
      ledger,
    });

    // Notify other room peers of updated online status / spectator list / host
    for (const [peerId, peerConns] of this.connectionsByPlayerId.entries()) {
      if (peerId === playerId || peerConns.size === 0) continue;
      const projected = projectRoomStateForViewer(this.state, peerId);
      for (const pc of peerConns) {
        pc.send({ type: 'ROOM_STATE', state: projected });
        pc.send({ type: 'LEDGER_UPDATED', ledger });
      }
    }
  }

  public handleDisconnect(conn: RoomClientConnection): void {
    const playerId = conn.playerId;
    if (!playerId) return;

    const connSet = this.connectionsByPlayerId.get(playerId);
    if (connSet) {
      connSet.delete(conn);
      if (connSet.size === 0) {
        this.connectionsByPlayerId.delete(playerId);
      }
    }

    if (this.isPlayerOnline(playerId)) {
      return;
    }

    const seat = this.findSeatByPlayerId(playerId);
    if (seat) {
      seat.online = false;
      seat.isPeeking = false;
    }
    const spec = this.state.spectators.find((s) => s.playerId === playerId);
    if (spec) {
      spec.online = false;
    }

    // Auto-transfer host if host disconnects and at least one other online peer exists
    if (this.state.hostPlayerId === playerId) {
      const nextHostId = this.pickNextOnlineHost(playerId);
      if (nextHostId) {
        this.state.hostPlayerId = nextHostId;
        this.ledgerStore.updateRoomHost(this.roomCode, nextHostId);
      }
    }

    this.broadcastRoomState();
  }

  private pickNextOnlineHost(excludePlayerId: string): string | null {
    for (const seat of this.state.seats) {
      if (seat && seat.playerId !== excludePlayerId && this.isPlayerOnline(seat.playerId)) {
        return seat.playerId;
      }
    }
    for (const spec of this.state.spectators) {
      if (spec.playerId !== excludePlayerId && this.isPlayerOnline(spec.playerId)) {
        return spec.playerId;
      }
    }
    return null;
  }

  public handleClientMessage(conn: RoomClientConnection, msg: ClientToServerMessage): void {
    const playerId = conn.playerId;
    if (!playerId) {
      this.reject(conn, 'Must JOIN_ROOM before sending room commands');
      return;
    }

    switch (msg.type) {
      case 'TAKE_SEAT':
        this.onTakeSeat(conn, playerId, msg.seatIndex, msg.buyInAmount, msg.postBigBlindNow);
        break;
      case 'LEAVE_SEAT':
        this.onLeaveSeat(conn, playerId);
        break;
      case 'REQUEST_REBUY':
        this.onRequestRebuy(conn, playerId, msg.amount);
        break;
      case 'SET_SIT_OUT':
        this.onSetSitOut(conn, playerId, msg.sitOut);
        break;
      case 'GAME_ACTION':
        this.onGameAction(conn, playerId, msg.handId, msg.actionSeq, msg.action, msg.amount);
        break;
      case 'SHOW_CARDS':
        this.onShowCards(conn, playerId, msg.handId, msg.cardIndices);
        break;
      case 'SKIP_FOLD_WINDOW':
        this.onSkipFoldWindow(conn, playerId);
        break;
      case 'RABBIT_HUNT':
        this.onRabbitHunt(conn, playerId, msg.handId);
        break;
      case 'LOOK':
        this.onLook(playerId, msg.y, msg.p);
        break;
      case 'PEEK_STATE':
        this.onPeekState(playerId, msg.active);
        break;
      case 'FIDGET':
        this.onFidget(playerId, msg.kind, msg.quickTextId);
        break;
      case 'HOST_START_OR_PAUSE':
        this.onHostStartOrPause(conn, playerId, msg.paused);
        break;
      case 'HOST_RESOLVE_BUYIN':
        this.onHostResolveBuyIn(conn, playerId, msg.requestId, msg.approved, msg.autoApprovePlayer);
        break;
      case 'HOST_UPDATE_CONFIG':
        this.onHostUpdateConfig(conn, playerId, msg);
        break;
      case 'HOST_FORCE_STANDUP':
        this.onHostForceStandup(conn, playerId, msg.targetPlayerId);
        break;
      case 'HOST_TRANSFER':
        this.onHostTransfer(conn, playerId, msg.targetPlayerId);
        break;
      case 'RTC_SIGNAL':
        this.onRtcSignal(playerId, msg.toPlayerId, msg.payload);
        break;
      default:
        this.reject(conn, 'Unsupported message type');
    }
  }

  private onTakeSeat(
    conn: RoomClientConnection,
    playerId: string,
    seatIndex: number,
    buyInAmount: number,
    postBigBlindNow?: boolean
  ): void {
    if (!Number.isInteger(seatIndex) || seatIndex < 0 || seatIndex >= MAX_SEATS) {
      this.reject(conn, 'Invalid seat index');
      return;
    }
    if (this.findSeatByPlayerId(playerId)) {
      this.reject(conn, 'Already seated');
      return;
    }
    if (this.state.seats[seatIndex] !== null) {
      this.reject(conn, 'Seat is already occupied');
      return;
    }
    const amount = Math.floor(buyInAmount);
    if (!Number.isFinite(amount) || amount < this.state.config.bigBlind) {
      this.reject(conn, `Buy-in must be at least ${this.state.config.bigBlind}`);
      return;
    }

    // Check if another player already has a pending buy-in on this seat
    const seatReservedByOther = this.state.pendingApprovals.some(
      (a) => a.requestType === 'BUY_IN' && a.seatIndex === seatIndex && a.playerId !== playerId
    );
    if (seatReservedByOther) {
      this.reject(conn, 'Seat has a pending buy-in approval');
      return;
    }

    // Remove any older pending BUY_IN request from this same player
    this.state.pendingApprovals = this.state.pendingApprovals.filter(
      (a) => !(a.requestType === 'BUY_IN' && a.playerId === playerId)
    );

    const spec = this.state.spectators.find((s) => s.playerId === playerId);
    const stored = this.ledgerStore.getPlayer(this.roomCode, playerId);
    const nickname = spec?.nickname ?? stored?.nickname ?? 'Guest';

    const instantApprove =
      !this.state.config.requireApproval ||
      playerId === this.state.hostPlayerId ||
      this.autoApprovedPlayers.has(playerId);

    if (instantApprove) {
      this.approveAndSeatPlayer({
        playerId,
        seatIndex,
        amount,
        approvedBy: this.state.hostPlayerId || playerId,
        postBigBlindNow,
      });
      return;
    }

    this.state.pendingApprovals.push({
      requestId: `req_${randomBytes(6).toString('hex')}`,
      playerId,
      nickname,
      requestType: 'BUY_IN',
      seatIndex,
      amount,
      createdAtMs: Date.now(),
      postBigBlindNow,
    });
    this.broadcastRoomState();
  }

  private approveAndSeatPlayer(params: {
    playerId: string;
    seatIndex: number;
    amount: number;
    approvedBy: string;
    postBigBlindNow?: boolean;
  }): void {
    const specIdx = this.state.spectators.findIndex((s) => s.playerId === params.playerId);
    const spec = specIdx >= 0 ? this.state.spectators[specIdx] : undefined;
    const stored = this.ledgerStore.getPlayer(this.roomCode, params.playerId);

    const nickname = spec?.nickname ?? stored?.nickname ?? 'Guest';
    const avatar: AvatarConfig = spec?.avatar ??
      stored?.avatar ?? {
        hat: 'fedora',
        glasses: 'aviator',
        mask: 'none',
        suitColor: 'charcoal',
      };

    const ledger = this.ledgerStore.recordBuyIn({
      roomCode: this.roomCode,
      playerId: params.playerId,
      amount: params.amount,
      approvedBy: params.approvedBy,
    });

    if (specIdx >= 0) {
      this.state.spectators.splice(specIdx, 1);
    }

    // Mid-game sit-down option: only wait for BB if joining mid-game and explicitly declining postBigBlindNow
    const waitingForBigBlind =
      this.state.phase !== 'WAITING' && params.postBigBlindNow === false ? true : false;

    this.state.seats[params.seatIndex] = {
      seatIndex: params.seatIndex,
      playerId: params.playerId,
      nickname,
      avatar,
      online: this.isPlayerOnline(params.playerId),
      sitOut: false,
      waitingForBigBlind,
      stack: params.amount,
      pendingRebuy: 0,
      currentBet: 0,
      totalCommittedThisHand: 0,
      status: 'IDLE',
      secretHoleCards: null,
      voluntarilyRevealed: [false, false],
      isPeeking: false,
    };

    this.broadcastRoomState();
    this.broadcastMessage({ type: 'LEDGER_UPDATED', ledger });
    this.maybeScheduleAutoStart();
  }

  private onLeaveSeat(conn: RoomClientConnection, playerId: string): void {
    const seat = this.findSeatByPlayerId(playerId);
    if (!seat) {
      this.reject(conn, 'Not currently seated');
      return;
    }

    // If dealt into an in-flight hand, queue stand-up & cash-out for right after hand settlement
    if (this.isHandInFlight() && seat.status !== 'IDLE') {
      seat.pendingStandUpAfterHand = true;
      this.broadcastRoomState();
      return;
    }

    this.executeImmediateStandUp(seat, playerId);
    this.broadcastRoomState();
    this.broadcastLedger();
  }

  private executeImmediateStandUp(seat: AuthoritativeSeatState, approvedBy: string): void {
    // Remove any pending rebuy approvals for this player
    this.state.pendingApprovals = this.state.pendingApprovals.filter(
      (a) => !(a.requestType === 'REBUY' && a.playerId === seat.playerId)
    );

    this.ledgerStore.recordCashOut({
      roomCode: this.roomCode,
      playerId: seat.playerId,
      unbetStackAmount: seat.stack,
      includePendingRebuy: true,
      approvedBy,
    });

    this.state.seats[seat.seatIndex] = null;

    if (!this.state.spectators.some((s) => s.playerId === seat.playerId)) {
      this.state.spectators.push({
        playerId: seat.playerId,
        nickname: seat.nickname,
        avatar: { ...seat.avatar },
        online: this.isPlayerOnline(seat.playerId),
      });
    }
  }

  private onRequestRebuy(conn: RoomClientConnection, playerId: string, rawAmount: number): void {
    const seat = this.findSeatByPlayerId(playerId);
    if (!seat) {
      this.reject(conn, 'Must be seated to request a rebuy');
      return;
    }
    const amount = Math.floor(rawAmount);
    if (!Number.isFinite(amount) || amount < this.state.config.bigBlind) {
      this.reject(conn, `Rebuy amount must be at least ${this.state.config.bigBlind}`);
      return;
    }

    const instantApprove =
      !this.state.config.requireApproval ||
      playerId === this.state.hostPlayerId ||
      this.autoApprovedPlayers.has(playerId);

    if (instantApprove) {
      this.approveRebuy(seat, amount, this.state.hostPlayerId || playerId);
      return;
    }

    this.state.pendingApprovals.push({
      requestId: `req_${randomBytes(6).toString('hex')}`,
      playerId,
      nickname: seat.nickname,
      requestType: 'REBUY',
      seatIndex: seat.seatIndex,
      amount,
      createdAtMs: Date.now(),
    });
    this.broadcastRoomState();
  }

  private approveRebuy(seat: AuthoritativeSeatState, amount: number, approvedBy: string): void {
    const applyImmediately = this.state.phase === 'WAITING';
    const ledger = this.ledgerStore.recordRebuy({
      roomCode: this.roomCode,
      playerId: seat.playerId,
      amount,
      approvedBy,
      applyImmediately,
    });

    if (applyImmediately) {
      seat.stack += amount;
    } else {
      seat.pendingRebuy += amount;
    }

    this.broadcastRoomState();
    this.broadcastMessage({ type: 'LEDGER_UPDATED', ledger });

    if (applyImmediately) {
      this.maybeScheduleAutoStart();
    }
  }

  private onSetSitOut(conn: RoomClientConnection, playerId: string, sitOut: boolean): void {
    const seat = this.findSeatByPlayerId(playerId);
    if (!seat) {
      this.reject(conn, 'Not seated');
      return;
    }
    seat.sitOut = Boolean(sitOut);
    this.broadcastRoomState();
    if (!seat.sitOut && this.state.phase === 'WAITING') {
      this.maybeScheduleAutoStart();
    }
  }

  private onHostStartOrPause(conn: RoomClientConnection, playerId: string, paused: boolean): void {
    if (playerId !== this.state.hostPlayerId) {
      this.reject(conn, 'Only the room host can start or pause the table');
      return;
    }
    this.state.paused = Boolean(paused);
    if (this.state.paused) {
      this.clearAutoStartTimer();
      this.broadcastRoomState();
      return;
    }

    if (this.state.phase === 'WAITING') {
      this.clearAutoStartTimer();
      const started = this.startNextHand();
      if (!started) {
        this.broadcastRoomState();
      }
    } else {
      this.broadcastRoomState();
    }
  }

  private onHostResolveBuyIn(
    conn: RoomClientConnection,
    playerId: string,
    requestId: string,
    approved: boolean,
    autoApprovePlayer?: boolean
  ): void {
    if (playerId !== this.state.hostPlayerId) {
      this.reject(conn, 'Only the room host can resolve buy-in requests');
      return;
    }

    const idx = this.state.pendingApprovals.findIndex((r) => r.requestId === requestId);
    if (idx === -1) {
      this.reject(conn, 'Buy-in approval request not found');
      return;
    }

    const [req] = this.state.pendingApprovals.splice(idx, 1);
    if (!req) return;

    if (autoApprovePlayer) {
      this.autoApprovedPlayers.add(req.playerId);
    }

    if (!approved) {
      this.sendToPlayer(req.playerId, {
        type: 'ACTION_REJECTED',
        reason: `Host declined ${req.requestType === 'BUY_IN' ? 'buy-in' : 'rebuy'} request`,
      });
      this.broadcastRoomState();
      return;
    }

    if (req.requestType === 'BUY_IN') {
      if (this.findSeatByPlayerId(req.playerId)) {
        this.broadcastRoomState();
        return;
      }
      let targetSeat =
        req.seatIndex !== undefined && this.state.seats[req.seatIndex] === null
          ? req.seatIndex
          : -1;
      if (targetSeat === -1) {
        targetSeat = this.state.seats.findIndex((s) => s === null);
      }
      if (targetSeat === -1) {
        this.reject(conn, 'Table is full');
        this.broadcastRoomState();
        return;
      }
      this.approveAndSeatPlayer({
        playerId: req.playerId,
        seatIndex: targetSeat,
        amount: req.amount,
        approvedBy: playerId,
        postBigBlindNow: req.postBigBlindNow,
      });
    } else {
      const seat = this.findSeatByPlayerId(req.playerId);
      if (!seat) {
        this.reject(conn, 'Player is no longer seated');
        this.broadcastRoomState();
        return;
      }
      this.approveRebuy(seat, req.amount, playerId);
    }
  }

  private onHostUpdateConfig(
    conn: RoomClientConnection,
    playerId: string,
    patch: Partial<RoomConfig>
  ): void {
    if (playerId !== this.state.hostPlayerId) {
      this.reject(conn, 'Only the room host can update table configuration');
      return;
    }

    const base = this.state.nextHandConfig ?? this.state.config;
    const smallBlind =
      patch.smallBlind !== undefined ? Math.floor(patch.smallBlind) : base.smallBlind;
    const bigBlind = patch.bigBlind !== undefined ? Math.floor(patch.bigBlind) : base.bigBlind;
    const defaultBuyIn =
      patch.defaultBuyIn !== undefined ? Math.floor(patch.defaultBuyIn) : base.defaultBuyIn;
    const turnSeconds =
      patch.turnSeconds !== undefined ? Math.floor(patch.turnSeconds) : base.turnSeconds;
    const allowRabbitHunt =
      patch.allowRabbitHunt !== undefined ? Boolean(patch.allowRabbitHunt) : base.allowRabbitHunt;
    const requireApproval =
      patch.requireApproval !== undefined ? Boolean(patch.requireApproval) : base.requireApproval;

    if (smallBlind < 1 || bigBlind < smallBlind) {
      this.reject(conn, 'Invalid blinds configuration');
      return;
    }
    if (defaultBuyIn < bigBlind) {
      this.reject(conn, 'Default buy-in must be at least 1 big blind');
      return;
    }
    if (turnSeconds < 5 || turnSeconds > 180) {
      this.reject(conn, 'Turn timer must be between 5 and 180 seconds');
      return;
    }

    const updated: RoomConfig = {
      smallBlind,
      bigBlind,
      defaultBuyIn,
      turnSeconds,
      allowRabbitHunt,
      requireApproval,
    };

    if (this.state.phase === 'WAITING') {
      this.state.config = updated;
      delete this.state.nextHandConfig;
      this.state.minRaiseTo = updated.bigBlind;
      this.ledgerStore.updateRoomConfig(this.roomCode, updated);
    } else {
      this.state.nextHandConfig = updated;
    }

    this.broadcastRoomState();
  }

  private onHostForceStandup(
    conn: RoomClientConnection,
    playerId: string,
    targetPlayerId: string
  ): void {
    if (playerId !== this.state.hostPlayerId) {
      this.reject(conn, 'Only the room host can force a player to stand up');
      return;
    }

    const seat = this.findSeatByPlayerId(targetPlayerId);
    if (!seat) {
      this.reject(conn, 'Target player is not seated');
      return;
    }

    // If not currently in an active in-flight hand, cash out immediately
    if (!this.isHandInFlight() || seat.status === 'IDLE') {
      this.executeImmediateStandUp(seat, playerId);
      this.broadcastRoomState();
      this.broadcastLedger();
      return;
    }

    // Mid-hand forced standup: fold seat, preserve dead-money commitment in pot, cash out unbet stack + pendingRebuy
    const wasActing = this.state.actingSeat === seat.seatIndex;
    const seatIndex = seat.seatIndex;

    this.state.pendingApprovals = this.state.pendingApprovals.filter(
      (a) => !(a.requestType === 'REBUY' && a.playerId === seat.playerId)
    );

    if (this.handParticipantIds.has(seat.playerId)) {
      this.departedHandCommits.push({
        playerId: seat.playerId,
        nickname: seat.nickname,
        seatIndex,
        committed: seat.totalCommittedThisHand,
      });
    }

    const { ledger } = this.ledgerStore.recordCashOut({
      roomCode: this.roomCode,
      playerId: seat.playerId,
      unbetStackAmount: seat.stack,
      includePendingRebuy: true,
      approvedBy: playerId,
    });

    this.state.seats[seatIndex] = null;
    if (!this.state.spectators.some((s) => s.playerId === seat.playerId)) {
      this.state.spectators.push({
        playerId: seat.playerId,
        nickname: seat.nickname,
        avatar: { ...seat.avatar },
        online: this.isPlayerOnline(seat.playerId),
      });
    }

    this.broadcastMessage({ type: 'LEDGER_UPDATED', ledger });

    // Check if folding/removing this seat ends the hand or advances action
    const remainingContenders = this.getNonFoldedSeats();
    if (remainingContenders.length === 1) {
      this.clearTurnTimer();
      this.clearRunoutTimer();
      this.handleFoldWin(remainingContenders[0]!);
      return;
    }

    if (
      this.state.phase === 'PREFLOP' ||
      this.state.phase === 'FLOP' ||
      this.state.phase === 'TURN' ||
      this.state.phase === 'RIVER'
    ) {
      this.updateLivePots();
      if (wasActing) {
        this.clearTurnTimer();
        this.advanceBettingAfterAction(seatIndex);
      } else if (this.isBettingStreetComplete()) {
        this.clearTurnTimer();
        this.closeBettingStreet();
      } else {
        this.broadcastRoomState();
      }
    } else {
      this.broadcastRoomState();
    }
  }

  private onHostTransfer(
    conn: RoomClientConnection,
    playerId: string,
    targetPlayerId: string
  ): void {
    if (playerId !== this.state.hostPlayerId) {
      this.reject(conn, 'Only the room host can transfer host privileges');
      return;
    }
    const targetExists =
      this.findSeatByPlayerId(targetPlayerId) !== null ||
      this.state.spectators.some((s) => s.playerId === targetPlayerId);
    if (!targetExists) {
      this.reject(conn, 'Target player is not in this room');
      return;
    }

    this.state.hostPlayerId = targetPlayerId;
    this.ledgerStore.updateRoomHost(this.roomCode, targetPlayerId);
    this.broadcastRoomState();
  }

  private onLook(playerId: string, y: number, p: number): void {
    const seat = this.findSeatByPlayerId(playerId);
    if (!seat) return;
    this.broadcastMessage(
      {
        type: 'PEER_LOOK',
        seatIndex: seat.seatIndex,
        y: clampInt8(y),
        p: clampInt8(p),
      },
      playerId
    );
  }

  private onPeekState(playerId: string, active: boolean): void {
    const seat = this.findSeatByPlayerId(playerId);
    if (!seat || !seat.secretHoleCards || seat.status === 'FOLDED') return;
    const next = Boolean(active);
    if (seat.isPeeking !== next) {
      seat.isPeeking = next;
      this.broadcastRoomState();
    }
  }

  private onFidget(
    playerId: string,
    kind: 'CHIP_SHUFFLE' | 'SIP_DRINK' | 'KNOCK_TABLE' | 'SHRUG',
    quickTextId?: string
  ): void {
    const seat = this.findSeatByPlayerId(playerId);
    if (!seat) return;
    const msg: ServerToClientMessage =
      quickTextId !== undefined
        ? { type: 'PEER_FIDGET', seatIndex: seat.seatIndex, kind, quickTextId }
        : { type: 'PEER_FIDGET', seatIndex: seat.seatIndex, kind };
    this.broadcastMessage(msg);
  }

  private onRtcSignal(fromPlayerId: string, toPlayerId: string, payload: RtcSignalPayload): void {
    if (!toPlayerId || toPlayerId === fromPlayerId) return;
    if (!this.connectionsByPlayerId.has(toPlayerId)) return;
    this.sendToPlayer(toPlayerId, {
      type: 'RTC_SIGNAL',
      fromPlayerId,
      payload,
    });
  }

  // =========================================================================
  // NLHE Hand Lifecycle & Betting Engine
  // =========================================================================

  private maybeScheduleAutoStart(): void {
    if (this.destroyed || this.state.paused || this.state.phase !== 'WAITING') {
      return;
    }
    if (this.autoStartTimer) {
      return;
    }
    const eligibleCount = this.state.seats.filter(
      (s) => s !== null && !s.sitOut && s.stack + s.pendingRebuy > 0
    ).length;
    if (eligibleCount < 2) {
      return;
    }

    const delay = this.scaleMs(250, 10);
    this.autoStartTimer = setTimeout(() => {
      this.autoStartTimer = null;
      if (!this.destroyed && !this.state.paused && this.state.phase === 'WAITING') {
        this.startNextHand();
      }
    }, delay);
  }

  private prepareBetweenHands(): boolean {
    let ledgerChanged = false;

    // 1. Process queued stand-ups from players who asked to leave during previous hand
    for (const seat of this.state.seats) {
      if (seat && seat.pendingStandUpAfterHand) {
        this.executeImmediateStandUp(seat, seat.playerId);
        ledgerChanged = true;
      }
    }

    // 2. Apply nextHandConfig if queued
    if (this.state.nextHandConfig) {
      this.state.config = { ...this.state.nextHandConfig };
      delete this.state.nextHandConfig;
      this.ledgerStore.updateRoomConfig(this.roomCode, this.state.config);
    }

    // 3. Apply pending rebuys to seated players
    const { appliedByPlayer } = this.ledgerStore.applyPendingRebuys(this.roomCode);
    for (const [pid, added] of Object.entries(appliedByPlayer)) {
      const seat = this.findSeatByPlayerId(pid);
      if (seat && added > 0) {
        seat.stack += added;
        seat.pendingRebuy = 0;
        ledgerChanged = true;
      }
    }

    return ledgerChanged;
  }

  private nextSeatClockwise(fromSeat: number, candidates: number[]): number {
    for (let offset = 1; offset <= MAX_SEATS; offset++) {
      const idx = (fromSeat + offset) % MAX_SEATS;
      if (candidates.includes(idx)) {
        return idx;
      }
    }
    return candidates[0]!;
  }

  public startNextHand(): boolean {
    if (this.destroyed) return false;
    this.clearAllTimers();

    const ledgerChanged = this.prepareBetweenHands();

    // Reset per-hand state on all seats
    for (const seat of this.state.seats) {
      if (!seat) continue;
      seat.currentBet = 0;
      seat.totalCommittedThisHand = 0;
      seat.secretHoleCards = null;
      seat.voluntarilyRevealed = [false, false];
      seat.isPeeking = false;
      delete seat.equityPct;
      delete seat.lastAction;
      seat.status = 'IDLE';
    }

    const fundedReadySeats = this.state.seats
      .filter((s): s is AuthoritativeSeatState => s !== null && !s.sitOut && s.stack > 0)
      .map((s) => s.seatIndex);

    if (fundedReadySeats.length < 2) {
      this.transitionToWaiting(ledgerChanged);
      return false;
    }

    // If <= 2 funded players or first hand ever, clear any waitingForBigBlind flags so game never stalls
    if (fundedReadySeats.length <= 2 || this.state.dealerSeat === null) {
      for (const idx of fundedReadySeats) {
        this.state.seats[idx]!.waitingForBigBlind = false;
      }
    }

    // Advance dealer button onto funded seats
    const prelimActive = fundedReadySeats.filter(
      (idx) => !this.state.seats[idx]!.waitingForBigBlind
    );
    const basePool = prelimActive.length >= 2 ? prelimActive : fundedReadySeats;
    if (prelimActive.length < 2) {
      for (const idx of fundedReadySeats) {
        this.state.seats[idx]!.waitingForBigBlind = false;
      }
    }

    const dealerSeat =
      this.state.dealerSeat === null
        ? basePool[0]!
        : this.nextSeatClockwise(this.state.dealerSeat, basePool);

    // Check if any waitingForBigBlind seat reaches BB naturally on this rotation
    let sbSeat: number;
    let bbSeat: number;
    if (fundedReadySeats.length === 2) {
      sbSeat = dealerSeat;
      bbSeat = this.nextSeatClockwise(dealerSeat, fundedReadySeats);
    } else {
      sbSeat = this.nextSeatClockwise(dealerSeat, basePool);
      const naturalBbInAll = this.nextSeatClockwise(sbSeat, fundedReadySeats);
      if (this.state.seats[naturalBbInAll]?.waitingForBigBlind) {
        this.state.seats[naturalBbInAll]!.waitingForBigBlind = false;
      }
      const activePool = fundedReadySeats.filter(
        (idx) => !this.state.seats[idx]!.waitingForBigBlind
      );
      sbSeat = this.nextSeatClockwise(dealerSeat, activePool);
      bbSeat = this.nextSeatClockwise(sbSeat, activePool);
    }

    const participatingSeats = fundedReadySeats.filter(
      (idx) => !this.state.seats[idx]!.waitingForBigBlind
    );
    if (participatingSeats.length < 2) {
      this.transitionToWaiting(ledgerChanged);
      return false;
    }

    if (participatingSeats.length === 2) {
      sbSeat = dealerSeat;
      bbSeat = this.nextSeatClockwise(dealerSeat, participatingSeats);
    }

    // Initialize new hand state
    this.state.handNumber += 1;
    this.state.handId = `${this.roomCode}-h${this.state.handNumber}-${randomBytes(3).toString('hex')}`;
    this.state.actionSeq = 1;
    this.state.phase = 'PREFLOP';
    this.state.dealerSeat = dealerSeat;
    this.state.smallBlindSeat = sbSeat;
    this.state.bigBlindSeat = bbSeat;
    this.state.communityCards = [];
    this.state.rabbitCards = [];
    this.state.canRabbitHunt = false;
    this.state.riverSweatActive = false;
    this.state.winnerSeatOnFold = null;
    this.state.deckStub = createShuffledDeck();

    this.handParticipantIds = new Set();
    this.departedHandCommits = [];

    for (const idx of participatingSeats) {
      const seat = this.state.seats[idx]!;
      seat.status = 'ACTIVE';
      this.handParticipantIds.add(seat.playerId);
    }

    // Deal 2 hole cards clockwise starting left of dealer
    const dealOrder: number[] = [];
    let cursor = dealerSeat;
    for (let k = 0; k < participatingSeats.length; k++) {
      cursor = this.nextSeatClockwise(cursor, participatingSeats);
      dealOrder.push(cursor);
    }
    const firstPass = new Map<number, CardCode>();
    for (const idx of dealOrder) {
      firstPass.set(idx, this.state.deckStub.shift()!);
    }
    for (const idx of dealOrder) {
      const second = this.state.deckStub.shift()!;
      this.state.seats[idx]!.secretHoleCards = [firstPass.get(idx)!, second];
    }

    // Reset street raise trackers
    this.resetStreetTrackers();

    // Post Small Blind & Big Blind
    const sbObj = this.state.seats[sbSeat]!;
    const bbObj = this.state.seats[bbSeat]!;
    const sbPosted = this.commitChips(sbObj, Math.min(sbObj.stack, this.state.config.smallBlind));
    const bbPosted = this.commitChips(bbObj, Math.min(bbObj.stack, this.state.config.bigBlind));

    this.state.currentBet = Math.max(sbPosted, bbPosted);
    this.lastFullRaiseDelta = this.state.config.bigBlind;
    this.updateLivePots();

    if (ledgerChanged) {
      this.broadcastLedger();
    }

    // Determine preflop first-to-act: Heads-Up -> BTN/SB; 3+ -> left of BB (UTG)
    const preflopStartAnchor = participatingSeats.length === 2 ? bbSeat : bbSeat;
    const firstActor = this.findNextActingSeatClockwise(preflopStartAnchor);

    // Check if blinds already caused an all-in closure (e.g. both players all-in on blinds, or 1 active already matching)
    if (firstActor === null || this.isBettingStreetComplete()) {
      this.closeBettingStreet();
      return true;
    }

    this.setActingSeat(firstActor);
    this.broadcastRoomState();
    return true;
  }

  private transitionToWaiting(broadcastLedgerToo = false): void {
    this.clearAllTimers();
    this.state.phase = 'WAITING';
    this.state.handId = null;
    this.state.actingSeat = null;
    this.state.turnDeadlineMs = null;
    this.state.currentBet = 0;
    this.state.minRaiseTo = this.state.config.bigBlind;
    this.state.toCallForActing = 0;
    this.state.canActingRaise = false;
    this.state.riverSweatActive = false;
    this.state.winnerSeatOnFold = null;
    this.state.communityCards = [];
    this.state.rabbitCards = [];
    this.state.canRabbitHunt = false;
    this.state.pots = [];
    this.state.deckStub = [];

    for (const seat of this.state.seats) {
      if (!seat) continue;
      seat.currentBet = 0;
      seat.totalCommittedThisHand = 0;
      seat.secretHoleCards = null;
      seat.voluntarilyRevealed = [false, false];
      seat.isPeeking = false;
      seat.status = 'IDLE';
      delete seat.equityPct;
      delete seat.lastAction;
    }

    if (broadcastLedgerToo) {
      this.broadcastLedger();
    }
    this.broadcastRoomState();
  }

  private resetStreetTrackers(): void {
    this.lastFullRaiseDelta = this.state.config.bigBlind;
    this.fullRaiseCount = 0;
    this.actedOnStreet = Array.from({ length: MAX_SEATS }, () => false);
    this.actedAtFullRaiseCount = Array.from({ length: MAX_SEATS }, () => null);
    this.state.currentBet = 0;
  }

  private commitChips(seat: AuthoritativeSeatState, amount: number): number {
    const actual = Math.max(0, Math.min(seat.stack, amount));
    seat.stack -= actual;
    seat.currentBet += actual;
    seat.totalCommittedThisHand += actual;
    if (seat.stack === 0 && seat.status === 'ACTIVE') {
      seat.status = 'ALL_IN';
    }
    return actual;
  }

  private getNonFoldedSeats(): AuthoritativeSeatState[] {
    return this.state.seats.filter(
      (s): s is AuthoritativeSeatState =>
        s !== null && (s.status === 'ACTIVE' || s.status === 'ALL_IN')
    );
  }

  private getActiveSeatsWithChips(): AuthoritativeSeatState[] {
    return this.state.seats.filter(
      (s): s is AuthoritativeSeatState => s !== null && s.status === 'ACTIVE' && s.stack > 0
    );
  }

  private buildPotCommitments() {
    const list: Array<{ seatIndex: number; amount: number; folded: boolean }> = [];
    for (const seat of this.state.seats) {
      if (!seat) continue;
      if (seat.totalCommittedThisHand > 0 || seat.status === 'ACTIVE' || seat.status === 'ALL_IN') {
        list.push({
          seatIndex: seat.seatIndex,
          amount: seat.totalCommittedThisHand,
          folded: seat.status !== 'ACTIVE' && seat.status !== 'ALL_IN',
        });
      }
    }
    // Include dead money from players forced to stand up mid-hand (use negative synthetic seatIndex so never eligible)
    this.departedHandCommits.forEach((dep, i) => {
      if (dep.committed > 0) {
        list.push({
          seatIndex: -(i + 1),
          amount: dep.committed,
          folded: true,
        });
      }
    });
    return list;
  }

  /**
   * Updates `state.pots` during an open betting street (including any currently live uncalled bet on the felt).
   */
  private updateLivePots(): void {
    const commitments = this.buildPotCommitments();
    const { pots, uncalledRefund } = slicePots(commitments);
    const displayPots: PotSlice[] = pots.map((p) => ({
      amount: p.amount,
      eligibleSeatIndices: [...p.eligibleSeatIndices],
    }));

    if (uncalledRefund && uncalledRefund.amount > 0) {
      if (displayPots.length > 0) {
        displayPots[displayPots.length - 1]!.amount += uncalledRefund.amount;
      } else {
        displayPots.push({
          amount: uncalledRefund.amount,
          eligibleSeatIndices: [uncalledRefund.seatIndex],
        });
      }
    }
    this.state.pots = displayPots;
  }

  /**
   * Refunds any uncalled top bet back to the bettor's stack when betting closes,
   * returning the finalized contested pots.
   */
  private finalizeContestedPotsAndRefundUncalled(): PotSlice[] {
    const commitments = this.buildPotCommitments();
    const { pots, uncalledRefund } = slicePots(commitments);
    if (uncalledRefund && uncalledRefund.amount > 0 && uncalledRefund.seatIndex >= 0) {
      const bettor = this.state.seats[uncalledRefund.seatIndex];
      if (bettor) {
        bettor.stack += uncalledRefund.amount;
        bettor.totalCommittedThisHand -= uncalledRefund.amount;
        if (bettor.status === 'ALL_IN' && bettor.stack > 0) {
          bettor.status = 'ACTIVE';
        }
      }
    }
    this.state.pots = pots.map((p) => ({
      amount: p.amount,
      eligibleSeatIndices: [...p.eligibleSeatIndices],
    }));
    return this.state.pots;
  }

  private seatNeedsToAct(seat: AuthoritativeSeatState): boolean {
    if (seat.status !== 'ACTIVE' || seat.stack <= 0) return false;
    if (seat.currentBet < this.state.currentBet) return true;
    if (!this.actedOnStreet[seat.seatIndex]) return true;
    return false;
  }

  private isBettingStreetComplete(): boolean {
    const nonFolded = this.getNonFoldedSeats();
    if (nonFolded.length <= 1) return true;

    const activeWithChips = this.getActiveSeatsWithChips();
    if (activeWithChips.length === 0) return true;

    // If only 1 non-folded player still has chips AND already matches/exceeds the street bet,
    // nobody else has chips left to bet against them -> street is complete!
    if (
      activeWithChips.length === 1 &&
      activeWithChips[0]!.currentBet >= this.state.currentBet
    ) {
      return true;
    }

    return !activeWithChips.some((s) => this.seatNeedsToAct(s));
  }

  private findNextActingSeatClockwise(fromSeat: number): number | null {
    for (let offset = 1; offset <= MAX_SEATS; offset++) {
      const idx = (fromSeat + offset) % MAX_SEATS;
      const seat = this.state.seats[idx];
      if (seat && this.seatNeedsToAct(seat)) {
        return idx;
      }
    }
    return null;
  }

  private setActingSeat(seatIndex: number): void {
    this.clearTurnTimer();
    const seat = this.state.seats[seatIndex]!;
    const canRaiseReopen = this.actedAtFullRaiseCount[seatIndex] !== this.fullRaiseCount;

    const legal = computeLegalActions({
      stack: seat.stack,
      currentSeatBet: seat.currentBet,
      currentStreetBet: this.state.currentBet,
      lastFullRaiseDelta: this.lastFullRaiseDelta,
      bigBlind: this.state.config.bigBlind,
      canRaiseReopen,
    });

    this.state.actingSeat = seatIndex;
    this.state.toCallForActing = legal.toCall;
    this.state.minRaiseTo = legal.minRaiseTo;
    this.state.canActingRaise = legal.canRaise;

    const turnMs = this.scaleMs(this.state.config.turnSeconds * 1000, 30);
    this.state.turnDeadlineMs = Date.now() + turnMs;

    const expectedHandId = this.state.handId;
    const expectedSeq = this.state.actionSeq;

    this.turnTimer = setTimeout(() => {
      this.turnTimer = null;
      this.handleTurnTimeout(expectedHandId, expectedSeq);
    }, turnMs);
  }

  private handleTurnTimeout(expectedHandId: string | null, expectedSeq: number): void {
    if (
      this.destroyed ||
      !expectedHandId ||
      this.state.handId !== expectedHandId ||
      this.state.actionSeq !== expectedSeq ||
      this.state.actingSeat === null
    ) {
      return;
    }
    const seat = this.state.seats[this.state.actingSeat];
    if (!seat || seat.status !== 'ACTIVE') return;

    const toCall = Math.max(0, this.state.currentBet - seat.currentBet);
    const autoAction: GameActionKind = toCall === 0 ? 'CHECK' : 'FOLD';
    this.applyValidatedAction(seat, autoAction, undefined);
  }

  private onGameAction(
    conn: RoomClientConnection,
    playerId: string,
    handId: string,
    actionSeq: number,
    action: GameActionKind,
    amount?: number
  ): void {
    if (
      this.state.phase !== 'PREFLOP' &&
      this.state.phase !== 'FLOP' &&
      this.state.phase !== 'TURN' &&
      this.state.phase !== 'RIVER'
    ) {
      this.reject(conn, 'Betting is not active in the current phase');
      return;
    }
    if (this.state.handId !== handId) {
      this.reject(conn, 'Hand ID mismatch');
      return;
    }
    if (this.state.actionSeq !== actionSeq) {
      this.reject(conn, 'Stale actionSeq');
      return;
    }
    if (this.state.actingSeat === null) {
      this.reject(conn, 'No player is currently acting');
      return;
    }

    const seat = this.state.seats[this.state.actingSeat];
    if (!seat || seat.playerId !== playerId || seat.status !== 'ACTIVE') {
      this.reject(conn, 'Not your turn to act');
      return;
    }

    const canRaiseReopen = this.actedAtFullRaiseCount[seat.seatIndex] !== this.fullRaiseCount;
    const legal = computeLegalActions({
      stack: seat.stack,
      currentSeatBet: seat.currentBet,
      currentStreetBet: this.state.currentBet,
      lastFullRaiseDelta: this.lastFullRaiseDelta,
      bigBlind: this.state.config.bigBlind,
      canRaiseReopen,
    });

    if (!legal.actions.includes(action)) {
      // Allow BET/RAISE interchangeability ONLY if client clicked generic raise button, wait:
      // validate strictly against legal.actions except if ALL_IN amount was passed via BET/RAISE
      const maxBetTo = seat.currentBet + seat.stack;
      const isExactAllInViaBetOrRaise =
        (action === 'BET' || action === 'RAISE') &&
        amount !== undefined &&
        Math.floor(amount) === maxBetTo &&
        legal.actions.includes('ALL_IN') &&
        canRaiseReopen;

      if (!isExactAllInViaBetOrRaise) {
        this.reject(conn, `Illegal action ${action} in current state`);
        return;
      }
    }

    if (action === 'BET' || action === 'RAISE') {
      if (amount === undefined || !Number.isFinite(amount)) {
        this.reject(conn, `${action} requires a valid target bet amount`);
        return;
      }
      const targetBet = Math.floor(amount);
      const maxBetTo = seat.currentBet + seat.stack;
      if (targetBet > maxBetTo) {
        this.reject(conn, `${action} target ${targetBet} exceeds max stack ${maxBetTo}`);
        return;
      }
      if (targetBet < legal.minRaiseTo && targetBet !== maxBetTo) {
        this.reject(conn, `${action} must be at least ${legal.minRaiseTo}`);
        return;
      }
      this.applyValidatedAction(seat, targetBet === maxBetTo ? 'ALL_IN' : action, targetBet);
      return;
    }

    this.applyValidatedAction(seat, action, amount);
  }

  private applyValidatedAction(
    seat: AuthoritativeSeatState,
    action: GameActionKind,
    targetBetAmount?: number
  ): void {
    this.clearTurnTimer();
    const prevStreetBet = this.state.currentBet;
    let recordedAmount: number | undefined;

    switch (action) {
      case 'FOLD': {
        seat.status = 'FOLDED';
        seat.isPeeking = false;
        break;
      }
      case 'CHECK': {
        break;
      }
      case 'CALL': {
        const diff = Math.max(0, prevStreetBet - seat.currentBet);
        const putIn = this.commitChips(seat, diff);
        recordedAmount = seat.currentBet;
        if (putIn === 0) {
          recordedAmount = undefined;
        }
        break;
      }
      case 'BET':
      case 'RAISE': {
        const targetTo = Math.floor(targetBetAmount!);
        const add = targetTo - seat.currentBet;
        this.commitChips(seat, add);
        recordedAmount = seat.currentBet;

        const raiseDelta = seat.currentBet - prevStreetBet;
        if (seat.currentBet > prevStreetBet) {
          this.state.currentBet = seat.currentBet;
          if (raiseDelta >= this.lastFullRaiseDelta) {
            this.lastFullRaiseDelta = raiseDelta;
            this.fullRaiseCount += 1;
          }
        }
        break;
      }
      case 'ALL_IN': {
        this.commitChips(seat, seat.stack);
        seat.status = 'ALL_IN';
        recordedAmount = seat.currentBet;

        if (seat.currentBet > prevStreetBet) {
          const raiseDelta = seat.currentBet - prevStreetBet;
          this.state.currentBet = seat.currentBet;
          // Incomplete all-in rule: only full raise updates lastFullRaiseDelta & reopens raising!
          if (raiseDelta >= this.lastFullRaiseDelta) {
            this.lastFullRaiseDelta = raiseDelta;
            this.fullRaiseCount += 1;
          }
        }
        break;
      }
    }

    seat.lastAction =
      recordedAmount !== undefined ? { action, amount: recordedAmount } : { action };
    this.actedOnStreet[seat.seatIndex] = true;
    this.actedAtFullRaiseCount[seat.seatIndex] = this.fullRaiseCount;
    this.state.actionSeq += 1;

    this.updateLivePots();
    this.advanceBettingAfterAction(seat.seatIndex);
  }

  private advanceBettingAfterAction(lastActorSeat: number): void {
    const contenders = this.getNonFoldedSeats();
    if (contenders.length === 1) {
      this.handleFoldWin(contenders[0]!);
      return;
    }

    if (this.isBettingStreetComplete()) {
      this.closeBettingStreet();
      return;
    }

    const nextSeat = this.findNextActingSeatClockwise(lastActorSeat);
    if (nextSeat === null) {
      this.closeBettingStreet();
      return;
    }

    this.setActingSeat(nextSeat);
    this.broadcastRoomState();
  }

  private clearStreetBetsOnSeats(): void {
    for (const seat of this.state.seats) {
      if (!seat) continue;
      seat.currentBet = 0;
      delete seat.lastAction;
    }
    this.state.currentBet = 0;
    this.state.actingSeat = null;
    this.state.turnDeadlineMs = null;
    this.state.toCallForActing = 0;
    this.state.canActingRaise = false;
  }

  private burnAndDealBoard(count: number): void {
    if (this.state.deckStub.length > 0) {
      this.state.deckStub.shift(); // burn 1 card
    }
    for (let i = 0; i < count; i++) {
      const card = this.state.deckStub.shift();
      if (card) {
        this.state.communityCards.push(card);
      }
    }
  }

  private closeBettingStreet(): void {
    this.clearTurnTimer();
    const contenders = this.getNonFoldedSeats();
    if (contenders.length === 1) {
      this.handleFoldWin(contenders[0]!);
      return;
    }

    const activeWithChips = this.getActiveSeatsWithChips();

    // If on River (5 community cards already dealt), go straight to Showdown
    if (this.state.phase === 'RIVER' || this.state.communityCards.length >= 5) {
      this.clearStreetBetsOnSeats();
      this.settleShowdown();
      return;
    }

    // Highlight B: ALLIN_RUNOUT when <= 1 non-folded player has remaining chips and < 5 board cards
    if (activeWithChips.length <= 1) {
      this.startAllInRunout();
      return;
    }

    // Normal transition to next betting street
    this.clearStreetBetsOnSeats();
    this.resetStreetTrackers();

    if (this.state.phase === 'PREFLOP') {
      this.state.phase = 'FLOP';
      this.burnAndDealBoard(3);
    } else if (this.state.phase === 'FLOP') {
      this.state.phase = 'TURN';
      this.burnAndDealBoard(1);
    } else if (this.state.phase === 'TURN') {
      this.state.phase = 'RIVER';
      this.burnAndDealBoard(1);
    }

    this.state.minRaiseTo = this.state.config.bigBlind;
    this.updateLivePots();

    // Postflop first-to-act: Heads-Up -> BB; 3+ -> first active seat clockwise after dealerSeat!
    // Note: in Heads-Up, dealerSeat === SB, so first active seat clockwise after dealerSeat IS BB!
    const anchor = this.state.dealerSeat ?? 0;
    const firstPostflopActor = this.findNextActingSeatClockwise(anchor);

    if (firstPostflopActor === null) {
      this.startAllInRunout();
      return;
    }

    this.setActingSeat(firstPostflopActor);
    this.broadcastRoomState();
  }

  // =========================================================================
  // Highlight A & C: FOLD_WIN_WINDOW, SHOW_CARDS & RABBIT_HUNT
  // =========================================================================

  private handleFoldWin(winner: AuthoritativeSeatState): void {
    this.clearAllTimers();
    this.clearStreetBetsOnSeats();

    // Refund any uncalled bet to winner and award contested pot immediately
    const contestedPots = this.finalizeContestedPotsAndRefundUncalled();
    const totalPot = contestedPots.reduce((sum, p) => sum + p.amount, 0);

    winner.stack += totalPot;

    const winners: HandWinnerDetail[] = [
      {
        seatIndex: winner.seatIndex,
        playerId: winner.playerId,
        nickname: winner.nickname,
        amountWon: totalPot,
        potIndex: 0,
      },
    ];

    const netDeltas = this.computeHandNetDeltas({ [winner.playerId]: totalPot });
    const handId = this.state.handId!;

    const ledger = this.ledgerStore.recordHandSettlement({
      handId,
      roomCode: this.roomCode,
      handNumber: this.state.handNumber,
      communityCards: [...this.state.communityCards],
      totalPot,
      endedByFold: true,
      voluntaryShows: [],
      netDeltas,
      winnerPlayerIds: [winner.playerId],
    });

    const summary: HandSettlementSummary = {
      handId,
      handNumber: this.state.handNumber,
      endedByFold: true,
      communityCards: [...this.state.communityCards],
      totalPot,
      winners,
      netDeltas,
    };

    const foldWindowMs = this.scaleMs(5000, 80);
    this.state.phase = 'FOLD_WIN_WINDOW';
    this.state.winnerSeatOnFold = winner.seatIndex;
    this.state.turnDeadlineMs = Date.now() + foldWindowMs;
    this.state.canRabbitHunt =
      this.state.config.allowRabbitHunt &&
      this.state.communityCards.length < 5 &&
      this.state.rabbitCards.length === 0;

    this.broadcastMessage({ type: 'HAND_RESULT', summary });
    this.broadcastMessage({ type: 'LEDGER_UPDATED', ledger });
    this.broadcastRoomState();

    this.foldWindowTimer = setTimeout(() => {
      this.foldWindowTimer = null;
      this.finishPostHandWindow();
    }, foldWindowMs);
  }

  private onShowCards(
    conn: RoomClientConnection,
    playerId: string,
    handId: string,
    cardIndices: Array<0 | 1>
  ): void {
    if (this.state.phase !== 'FOLD_WIN_WINDOW' || this.state.handId !== handId) {
      this.reject(conn, 'SHOW_CARDS is only available during the fold-win window');
      return;
    }
    if (this.state.winnerSeatOnFold === null || this.state.winnerSeatOnFold === undefined) {
      this.reject(conn, 'No fold-win seat eligible to show cards');
      return;
    }
    const winner = this.state.seats[this.state.winnerSeatOnFold];
    if (!winner || winner.playerId !== playerId || !winner.secretHoleCards) {
      this.reject(conn, 'Only the fold-win winner can reveal hole cards');
      return;
    }

    let changed = false;
    for (const idx of cardIndices) {
      if ((idx === 0 || idx === 1) && !winner.voluntarilyRevealed[idx]) {
        winner.voluntarilyRevealed[idx] = true;
        changed = true;
      }
    }

    if (changed) {
      const shownCards: CardCode[] = [];
      if (winner.voluntarilyRevealed[0]) shownCards.push(winner.secretHoleCards[0]);
      if (winner.voluntarilyRevealed[1]) shownCards.push(winner.secretHoleCards[1]);

      this.ledgerStore.updateHandVoluntaryShows(handId, [
        { playerId: winner.playerId, cards: shownCards },
      ]);
      this.broadcastRoomState();
    }
  }

  private onSkipFoldWindow(conn: RoomClientConnection, playerId: string): void {
    if (this.state.phase !== 'FOLD_WIN_WINDOW') {
      this.reject(conn, 'Not in fold-win window');
      return;
    }
    const winner =
      this.state.winnerSeatOnFold !== null && this.state.winnerSeatOnFold !== undefined
        ? this.state.seats[this.state.winnerSeatOnFold]
        : null;
    if (winner?.playerId !== playerId && playerId !== this.state.hostPlayerId) {
      this.reject(conn, 'Only the hand winner or host can skip the fold window');
      return;
    }

    this.clearFoldWindowTimer();
    this.finishPostHandWindow();
  }

  private onRabbitHunt(conn: RoomClientConnection, playerId: string, handId: string): void {
    if (this.state.phase !== 'FOLD_WIN_WINDOW' || this.state.handId !== handId) {
      this.reject(conn, 'Rabbit hunt is only available during the fold-win window');
      return;
    }
    if (!this.state.config.allowRabbitHunt) {
      this.reject(conn, 'Rabbit hunt is disabled in room settings');
      return;
    }
    if (!this.handParticipantIds.has(playerId)) {
      this.reject(conn, 'Only participants dealt into this hand can trigger rabbit hunt');
      return;
    }
    if (this.state.communityCards.length >= 5 || this.state.rabbitCards.length > 0) {
      this.reject(conn, 'Rabbit cards have already been revealed');
      return;
    }

    const existingCount = this.state.communityCards.length;
    const hunted: CardCode[] = [];

    const pullStreet = (cardsToDeal: number) => {
      if (this.state.deckStub.length > 0) {
        this.state.deckStub.shift(); // burn 1 card
      }
      for (let i = 0; i < cardsToDeal; i++) {
        const c = this.state.deckStub.shift();
        if (c) hunted.push(c);
      }
    };

    if (existingCount === 0) {
      pullStreet(3); // Flop
      pullStreet(1); // Turn
      pullStreet(1); // River
    } else if (existingCount === 3) {
      pullStreet(1); // Turn
      pullStreet(1); // River
    } else if (existingCount === 4) {
      pullStreet(1); // River
    }

    this.state.rabbitCards = hunted;
    this.state.canRabbitHunt = false;
    this.broadcastRoomState();
  }

  // =========================================================================
  // Highlight B: ALLIN_RUNOUT & Sweat River Peel
  // =========================================================================

  private recomputeContenderEquities(): void {
    const contenders = this.getNonFoldedSeats().filter(
      (s): s is AuthoritativeSeatState & { secretHoleCards: [CardCode, CardCode] } =>
        s.secretHoleCards !== null
    );
    if (contenders.length < 2) return;

    const equities = calculateAllInEquity(
      contenders.map((s) => ({
        seatIndex: s.seatIndex,
        holeCards: s.secretHoleCards,
      })),
      this.state.communityCards
    );

    for (const seat of this.state.seats) {
      if (!seat) continue;
      if (equities[seat.seatIndex] !== undefined) {
        seat.equityPct = equities[seat.seatIndex];
      } else {
        delete seat.equityPct;
      }
    }
  }

  private startAllInRunout(): void {
    this.clearAllTimers();
    this.clearStreetBetsOnSeats();
    this.finalizeContestedPotsAndRefundUncalled();

    if (this.state.communityCards.length >= 5) {
      this.settleShowdown();
      return;
    }

    this.state.phase = 'ALLIN_RUNOUT';
    this.state.riverSweatActive = false;
    this.recomputeContenderEquities();
    this.broadcastRoomState();

    this.scheduleNextRunoutStep();
  }

  private scheduleNextRunoutStep(): void {
    const streetDelayMs = this.scaleMs(1800, 25);
    this.runoutTimer = setTimeout(() => {
      this.runoutTimer = null;
      if (this.destroyed || this.state.phase !== 'ALLIN_RUNOUT') return;

      const boardLen = this.state.communityCards.length;
      if (boardLen === 0) {
        this.burnAndDealBoard(3); // Flop
        this.recomputeContenderEquities();
        this.broadcastRoomState();
        this.scheduleNextRunoutStep();
      } else if (boardLen === 3) {
        this.burnAndDealBoard(1); // Turn
        this.recomputeContenderEquities();
        this.broadcastRoomState();
        this.scheduleNextRunoutStep();
      } else if (boardLen === 4) {
        // Deal River card with 1.2s River Sweat slow-peel cue before final showdown settlement!
        this.burnAndDealBoard(1);
        this.state.riverSweatActive = true;
        this.recomputeContenderEquities();
        this.broadcastRoomState();

        const sweatMs = this.scaleMs(1200, 20);
        this.runoutTimer = setTimeout(() => {
          this.runoutTimer = null;
          if (this.destroyed || this.state.phase !== 'ALLIN_RUNOUT') return;
          this.state.riverSweatActive = false;
          this.settleShowdown();
        }, sweatMs);
      } else {
        this.settleShowdown();
      }
    }, streetDelayMs);
  }

  // =========================================================================
  // Showdown Evaluation, Side-Pot Distribution & Odd-Chip Settlement
  // =========================================================================

  private settleShowdown(): void {
    this.clearAllTimers();
    this.clearStreetBetsOnSeats();

    const contestedPots = this.finalizeContestedPotsAndRefundUncalled();
    const totalPot = contestedPots.reduce((sum, p) => sum + p.amount, 0);

    const contenders = this.getNonFoldedSeats().filter(
      (s): s is AuthoritativeSeatState & { secretHoleCards: [CardCode, CardCode] } =>
        s.secretHoleCards !== null
    );

    const evaluations = new Map<
      number,
      ReturnType<typeof evaluate7Cards>
    >();

    for (const seat of contenders) {
      const sevenCards: CardCode[] = [...seat.secretHoleCards, ...this.state.communityCards];
      evaluations.set(seat.seatIndex, evaluate7Cards(sevenCards));
    }

    const winners: HandWinnerDetail[] = [];
    const totalWonByPlayerId: Record<string, number> = {};
    const dealerSeat = this.state.dealerSeat ?? 0;

    contestedPots.forEach((pot, potIndex) => {
      if (pot.amount <= 0) return;

      const eligibleContenders = pot.eligibleSeatIndices.filter((idx) =>
        evaluations.has(idx)
      );
      if (eligibleContenders.length === 0) return;

      let bestScore = -1;
      for (const idx of eligibleContenders) {
        const score = evaluations.get(idx)!.rankScore;
        if (score > bestScore) {
          bestScore = score;
        }
      }

      const tiedWinnerSeats = eligibleContenders.filter(
        (idx) => evaluations.get(idx)!.rankScore === bestScore
      );

      const payouts = distributeOddChipsClockwise(
        pot.amount,
        tiedWinnerSeats,
        dealerSeat,
        MAX_SEATS
      );

      for (const seatIdx of tiedWinnerSeats) {
        const payout = payouts[seatIdx] ?? 0;
        if (payout <= 0) continue;
        const winnerSeat = this.state.seats[seatIdx]!;
        const evalInfo = evaluations.get(seatIdx)!;

        winnerSeat.stack += payout;
        totalWonByPlayerId[winnerSeat.playerId] =
          (totalWonByPlayerId[winnerSeat.playerId] ?? 0) + payout;

        winners.push({
          seatIndex: seatIdx,
          playerId: winnerSeat.playerId,
          nickname: winnerSeat.nickname,
          amountWon: payout,
          potIndex,
          handLabel: evalInfo.label,
          bestFive: [...evalInfo.bestFive],
        });
      }
    });

    const netDeltas = this.computeHandNetDeltas(totalWonByPlayerId);
    const uniqueWinnerIds = Array.from(new Set(winners.map((w) => w.playerId)));
    const handId = this.state.handId!;

    this.state.phase = 'SHOWDOWN';
    this.state.riverSweatActive = false;

    const ledger = this.ledgerStore.recordHandSettlement({
      handId,
      roomCode: this.roomCode,
      handNumber: this.state.handNumber,
      communityCards: [...this.state.communityCards],
      totalPot,
      endedByFold: false,
      voluntaryShows: [],
      netDeltas,
      winnerPlayerIds: uniqueWinnerIds,
    });

    const summary: HandSettlementSummary = {
      handId,
      handNumber: this.state.handNumber,
      endedByFold: false,
      communityCards: [...this.state.communityCards],
      totalPot,
      winners,
      netDeltas,
    };

    this.broadcastMessage({ type: 'HAND_RESULT', summary });
    this.broadcastMessage({ type: 'LEDGER_UPDATED', ledger });
    this.broadcastRoomState();

    const showdownDisplayMs = this.scaleMs(2500, 35);
    this.showdownTimer = setTimeout(() => {
      this.showdownTimer = null;
      this.finishPostHandWindow();
    }, showdownDisplayMs);
  }

  private computeHandNetDeltas(wonByPlayerId: Record<string, number>): Record<string, number> {
    const netDeltas: Record<string, number> = {};

    for (const seat of this.state.seats) {
      if (!seat || !this.handParticipantIds.has(seat.playerId)) continue;
      const won = wonByPlayerId[seat.playerId] ?? 0;
      netDeltas[seat.playerId] = (netDeltas[seat.playerId] ?? 0) - seat.totalCommittedThisHand + won;
    }

    for (const dep of this.departedHandCommits) {
      netDeltas[dep.playerId] = (netDeltas[dep.playerId] ?? 0) - dep.committed;
    }

    return netDeltas;
  }

  private finishPostHandWindow(): void {
    if (this.destroyed) return;
    const ledgerChanged = this.prepareBetweenHands();

    if (this.state.paused) {
      this.transitionToWaiting(ledgerChanged);
      return;
    }

    const started = this.startNextHand();
    if (!started && ledgerChanged) {
      this.broadcastLedger();
    }
  }
}
