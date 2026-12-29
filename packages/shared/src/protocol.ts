import { z } from 'zod';
import { type CardCode, type MaskedCard, isCardCode } from './cards.ts';

export const CardCodeSchema = z.custom<CardCode>((val): val is CardCode => isCardCode(val), {
  message: 'Invalid CardCode (expected 2c..As)',
});

export const MaskedCardSchema: z.ZodType<MaskedCard> = z.union([
  CardCodeSchema,
  z.literal('HIDDEN'),
]);

export const AvatarHatSchema = z.enum(['fedora', 'bowler', 'flatcap', 'none']);
export const AvatarGlassesSchema = z.enum(['aviator', 'round', 'clubmaster']);
export const AvatarMaskSchema = z.enum(['half', 'domino', 'none']);
export const AvatarSuitColorSchema = z.enum(['charcoal', 'burgundy', 'navy', 'pinstripe']);

export const AvatarConfigSchema = z.object({
  hat: AvatarHatSchema,
  glasses: AvatarGlassesSchema,
  mask: AvatarMaskSchema,
  suitColor: AvatarSuitColorSchema,
});

export type AvatarConfig = z.infer<typeof AvatarConfigSchema>;

export const DEFAULT_AVATAR_CONFIG: AvatarConfig = {
  hat: 'fedora',
  glasses: 'aviator',
  mask: 'none',
  suitColor: 'charcoal',
};

export const GameActionKindSchema = z.enum(['FOLD', 'CHECK', 'CALL', 'BET', 'RAISE', 'ALL_IN']);
export type GameActionKind = z.infer<typeof GameActionKindSchema>;

export const FidgetKindSchema = z.enum(['CHIP_SHUFFLE', 'SIP_DRINK', 'KNOCK_TABLE', 'SHRUG']);
export type FidgetKind = z.infer<typeof FidgetKindSchema>;

export const RoomPhaseSchema = z.enum([
  'WAITING',
  'PREFLOP',
  'FLOP',
  'TURN',
  'RIVER',
  'ALLIN_RUNOUT',
  'SHOWDOWN',
  'FOLD_WIN_WINDOW',
]);
export type RoomPhase = z.infer<typeof RoomPhaseSchema>;

export const SeatStatusSchema = z.enum(['IDLE', 'ACTIVE', 'FOLDED', 'ALL_IN']);
export type SeatStatus = z.infer<typeof SeatStatusSchema>;

export const RoomConfigSchema = z.object({
  smallBlind: z.number().int().positive(),
  bigBlind: z.number().int().positive(),
  defaultBuyIn: z.number().int().positive(),
  turnSeconds: z.number().int().min(1).max(600),
  allowRabbitHunt: z.boolean(),
  requireApproval: z.boolean(),
});

export type RoomConfig = z.infer<typeof RoomConfigSchema>;

export const DEFAULT_ROOM_CONFIG: RoomConfig = {
  smallBlind: 1,
  bigBlind: 2,
  defaultBuyIn: 200,
  turnSeconds: 25,
  allowRabbitHunt: true,
  requireApproval: true,
};

export const PotSliceSchema = z.object({
  amount: z.number().int().nonnegative(),
  eligibleSeatIndices: z.array(z.number().int().min(0).max(7)),
});

export type PotSlice = z.infer<typeof PotSliceSchema>;

export const SeatLastActionSchema = z.object({
  action: GameActionKindSchema,
  amount: z.number().int().nonnegative().optional(),
});

export const ProjectedSeatStateSchema = z.object({
  seatIndex: z.number().int().min(0).max(7),
  playerId: z.string().min(1),
  nickname: z.string().min(1),
  avatar: AvatarConfigSchema,
  online: z.boolean(),
  sitOut: z.boolean(),
  waitingForBigBlind: z.boolean().optional(),
  stack: z.number().int().nonnegative(),
  pendingRebuy: z.number().int().nonnegative(),
  currentBet: z.number().int().nonnegative(),
  totalCommittedThisHand: z.number().int().nonnegative(),
  status: SeatStatusSchema,
  holeCards: z.tuple([MaskedCardSchema, MaskedCardSchema]).nullable(),
  voluntarilyRevealed: z.tuple([z.boolean(), z.boolean()]),
  isPeeking: z.boolean(),
  equityPct: z.number().min(0).max(100).optional(),
  lastAction: SeatLastActionSchema.optional(),
});

export type ProjectedSeatState = z.infer<typeof ProjectedSeatStateSchema>;

export const PublicSpectatorSchema = z.object({
  playerId: z.string().min(1),
  nickname: z.string().min(1),
  avatar: AvatarConfigSchema,
  online: z.boolean(),
});

export type PublicSpectator = z.infer<typeof PublicSpectatorSchema>;

export const PendingApprovalSchema = z.object({
  requestId: z.string().min(1),
  playerId: z.string().min(1),
  nickname: z.string().min(1),
  requestType: z.enum(['BUY_IN', 'REBUY']),
  seatIndex: z.number().int().min(0).max(7).optional(),
  amount: z.number().int().positive(),
  createdAtMs: z.number().int().nonnegative(),
});

export type PendingApproval = z.infer<typeof PendingApprovalSchema>;

export const ProjectedRoomStateSchema = z.object({
  roomCode: z.string().min(1),
  hostPlayerId: z.string().min(1),
  paused: z.boolean(),
  config: RoomConfigSchema,
  nextHandConfig: RoomConfigSchema.optional(),
  phase: RoomPhaseSchema,
  handNumber: z.number().int().nonnegative(),
  handId: z.string().nullable(),
  actionSeq: z.number().int().nonnegative(),
  dealerSeat: z.number().int().min(0).max(7).nullable(),
  smallBlindSeat: z.number().int().min(0).max(7).nullable(),
  bigBlindSeat: z.number().int().min(0).max(7).nullable(),
  actingSeat: z.number().int().min(0).max(7).nullable(),
  turnDeadlineMs: z.number().nullable(),
  currentBet: z.number().int().nonnegative(),
  minRaiseTo: z.number().int().nonnegative(),
  toCallForActing: z.number().int().nonnegative(),
  canActingRaise: z.boolean(),
  riverSweatActive: z.boolean().optional(),
  winnerSeatOnFold: z.number().int().min(0).max(7).nullable().optional(),
  communityCards: z.array(CardCodeSchema),
  rabbitCards: z.array(CardCodeSchema),
  canRabbitHunt: z.boolean().optional(),
  pots: z.array(PotSliceSchema),
  seats: z.array(ProjectedSeatStateSchema.nullable()),
  spectators: z.array(PublicSpectatorSchema),
  pendingApprovals: z.array(PendingApprovalSchema),
});

export type ProjectedRoomState = z.infer<typeof ProjectedRoomStateSchema>;

export const HandWinnerDetailSchema = z.object({
  seatIndex: z.number().int().min(0).max(7),
  playerId: z.string().min(1),
  nickname: z.string().min(1),
  amountWon: z.number().int().nonnegative(),
  potIndex: z.number().int().nonnegative(),
  handLabel: z.string().optional(),
  bestFive: z.array(CardCodeSchema).optional(),
});

export type HandWinnerDetail = z.infer<typeof HandWinnerDetailSchema>;

export const HandSettlementSummarySchema = z.object({
  handId: z.string().min(1),
  handNumber: z.number().int().nonnegative(),
  endedByFold: z.boolean(),
  communityCards: z.array(CardCodeSchema),
  totalPot: z.number().int().nonnegative(),
  winners: z.array(HandWinnerDetailSchema),
  netDeltas: z.record(z.string(), z.number().int()),
});

export type HandSettlementSummary = z.infer<typeof HandSettlementSummarySchema>;

export const LedgerPlayerRowSchema = z.object({
  playerId: z.string().min(1),
  nickname: z.string().min(1),
  totalBuyIn: z.number().int().nonnegative(),
  currentStack: z.number().int().nonnegative(),
  pendingRebuy: z.number().int().nonnegative(),
  cashedOut: z.number().int().nonnegative(),
  netProfit: z.number().int(),
  handsPlayed: z.number().int().nonnegative(),
  handsWon: z.number().int().nonnegative(),
});

export type LedgerPlayerRow = z.infer<typeof LedgerPlayerRowSchema>;

export const ZeroSumLedgerSnapshotSchema = z.object({
  roomCode: z.string().min(1),
  isZeroSumValid: z.boolean(),
  totalBuyInSum: z.number().int().nonnegative(),
  totalAccountedSum: z.number().int().nonnegative(),
  players: z.array(LedgerPlayerRowSchema),
});

export type ZeroSumLedgerSnapshot = z.infer<typeof ZeroSumLedgerSnapshotSchema>;

export const RtcSdpInitSchema = z.object({
  type: z.enum(['offer', 'pranswer', 'answer', 'rollback']),
  sdp: z.string().optional(),
});

export const RtcIceCandidateInitSchema = z.object({
  candidate: z.string().optional(),
  sdpMLineIndex: z.number().nullable().optional(),
  sdpMid: z.string().nullable().optional(),
  usernameFragment: z.string().nullable().optional(),
});

export const RtcSignalPayloadSchema = z
  .object({
    sdp: RtcSdpInitSchema.optional(),
    candidate: RtcIceCandidateInitSchema.nullable().optional(),
  })
  .passthrough();

export type RtcSignalPayload = z.infer<typeof RtcSignalPayloadSchema>;

export const CardShowIndexSchema = z.union([z.literal(0), z.literal(1)]);

export const ClientToServerMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('JOIN_ROOM'),
    roomCode: z.string().trim().min(1).max(16),
    playerToken: z.string().min(1).optional(),
    nickname: z.string().trim().min(1).max(32),
    avatar: AvatarConfigSchema,
  }),
  z.object({
    type: z.literal('TAKE_SEAT'),
    seatIndex: z.number().int().min(0).max(7),
    buyInAmount: z.number().int().positive(),
    postBigBlindNow: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('LEAVE_SEAT'),
  }),
  z.object({
    type: z.literal('REQUEST_REBUY'),
    amount: z.number().int().positive(),
  }),
  z.object({
    type: z.literal('SET_SIT_OUT'),
    sitOut: z.boolean(),
  }),
  z.object({
    type: z.literal('GAME_ACTION'),
    handId: z.string().min(1),
    actionSeq: z.number().int().nonnegative(),
    action: GameActionKindSchema,
    amount: z.number().int().nonnegative().optional(),
  }),
  z.object({
    type: z.literal('SHOW_CARDS'),
    handId: z.string().min(1),
    cardIndices: z.array(CardShowIndexSchema).min(1).max(2),
  }),
  z.object({
    type: z.literal('RABBIT_HUNT'),
    handId: z.string().min(1),
  }),
  z.object({
    type: z.literal('SKIP_FOLD_WINDOW'),
    handId: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal('LOOK'),
    y: z.number().min(-180).max(180),
    p: z.number().min(-180).max(180),
  }),
  z.object({
    type: z.literal('PEEK_STATE'),
    active: z.boolean(),
  }),
  z.object({
    type: z.literal('FIDGET'),
    kind: FidgetKindSchema,
    quickTextId: z.string().max(64).optional(),
  }),
  z.object({
    type: z.literal('HOST_START_OR_PAUSE'),
    paused: z.boolean(),
  }),
  z.object({
    type: z.literal('HOST_RESOLVE_BUYIN'),
    requestId: z.string().min(1),
    approved: z.boolean(),
    autoApprovePlayer: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('HOST_UPDATE_CONFIG'),
    smallBlind: z.number().int().positive().optional(),
    bigBlind: z.number().int().positive().optional(),
    defaultBuyIn: z.number().int().positive().optional(),
    turnSeconds: z.number().int().min(1).max(600).optional(),
    allowRabbitHunt: z.boolean().optional(),
    requireApproval: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('HOST_FORCE_STANDUP'),
    targetPlayerId: z.string().min(1),
  }),
  z.object({
    type: z.literal('HOST_TRANSFER'),
    targetPlayerId: z.string().min(1),
  }),
  z.object({
    type: z.literal('RTC_SIGNAL'),
    toPlayerId: z.string().min(1),
    payload: RtcSignalPayloadSchema,
  }),
]);

export type ClientToServerMessage = z.infer<typeof ClientToServerMessageSchema>;

export const ServerToClientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('WELCOME'),
    selfPlayerId: z.string().min(1),
    issuedPlayerToken: z.string().min(1),
    state: ProjectedRoomStateSchema,
  }),
  z.object({
    type: z.literal('ROOM_STATE'),
    state: ProjectedRoomStateSchema,
  }),
  z.object({
    type: z.literal('PEER_LOOK'),
    seatIndex: z.number().int().min(0).max(7),
    y: z.number(),
    p: z.number(),
  }),
  z.object({
    type: z.literal('PEER_FIDGET'),
    seatIndex: z.number().int().min(0).max(7),
    kind: FidgetKindSchema,
    quickTextId: z.string().optional(),
  }),
  z.object({
    type: z.literal('HAND_RESULT'),
    summary: HandSettlementSummarySchema,
  }),
  z.object({
    type: z.literal('LEDGER_UPDATED'),
    ledger: ZeroSumLedgerSnapshotSchema,
  }),
  z.object({
    type: z.literal('RTC_SIGNAL'),
    fromPlayerId: z.string().min(1),
    payload: RtcSignalPayloadSchema,
  }),
  z.object({
    type: z.literal('ACTION_REJECTED'),
    reason: z.string(),
    code: z.string().optional(),
  }),
]);

export type ServerToClientMessage = z.infer<typeof ServerToClientMessageSchema>;
