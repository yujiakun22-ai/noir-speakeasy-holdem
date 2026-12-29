import type {
  AvatarConfig,
  CardCode,
  GameActionKind,
  PendingApproval,
  PotSlice,
  PublicSpectator,
  RoomConfig,
  RoomPhase,
} from '@noir-holdem/shared';

export interface AuthoritativeSeatState {
  seatIndex: number;
  playerId: string;
  nickname: string;
  avatar: AvatarConfig;
  online: boolean;
  sitOut: boolean;
  waitingForBigBlind?: boolean;
  stack: number;
  pendingRebuy: number;
  currentBet: number;
  totalCommittedThisHand: number;
  status: 'IDLE' | 'ACTIVE' | 'FOLDED' | 'ALL_IN';
  /** Server-only secret hole cards; NEVER serialized directly to clients */
  secretHoleCards: [CardCode, CardCode] | null;
  voluntarilyRevealed: [boolean, boolean];
  isPeeking: boolean;
  equityPct?: number;
  lastAction?: { action: GameActionKind; amount?: number };
  /** Internal flag: player requested LEAVE_SEAT while active in a hand */
  pendingStandUpAfterHand?: boolean;
}

export interface InternalPendingApproval extends PendingApproval {
  postBigBlindNow?: boolean;
}

export interface DepartedHandCommit {
  playerId: string;
  nickname: string;
  seatIndex: number;
  committed: number;
}

export interface AuthoritativeRoomState {
  roomCode: string;
  hostPlayerId: string;
  paused: boolean;
  config: RoomConfig;
  nextHandConfig?: RoomConfig;
  phase: RoomPhase;
  handNumber: number;
  handId: string | null;
  actionSeq: number;
  dealerSeat: number | null;
  smallBlindSeat: number | null;
  bigBlindSeat: number | null;
  actingSeat: number | null;
  turnDeadlineMs: number | null;
  currentBet: number;
  minRaiseTo: number;
  toCallForActing: number;
  canActingRaise: boolean;
  riverSweatActive?: boolean;
  winnerSeatOnFold?: number | null;
  /** Server-only remaining encrypted deck stub; NEVER serialized to clients */
  deckStub: CardCode[];
  communityCards: CardCode[];
  rabbitCards: CardCode[];
  canRabbitHunt?: boolean;
  pots: PotSlice[];
  seats: Array<AuthoritativeSeatState | null>;
  spectators: PublicSpectator[];
  pendingApprovals: InternalPendingApproval[];
}
