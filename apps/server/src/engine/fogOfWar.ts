import type {
  MaskedCard,
  PendingApproval,
  ProjectedRoomState,
  ProjectedSeatState,
  PublicSpectator,
} from '@noir-holdem/shared';
import type { AuthoritativeRoomState, AuthoritativeSeatState } from './types.js';

function projectSeatForViewer(
  seat: AuthoritativeSeatState,
  viewerPlayerId: string,
  isShowdown: boolean
): ProjectedSeatState {
  let holeCards: [MaskedCard, MaskedCard] | null = null;

  if (seat.secretHoleCards) {
    const isSelf = seat.playerId === viewerPlayerId;
    const canSeeAll = isSelf || (isShowdown && seat.status !== 'FOLDED');
    holeCards = [
      canSeeAll || seat.voluntarilyRevealed[0] ? seat.secretHoleCards[0] : 'HIDDEN',
      canSeeAll || seat.voluntarilyRevealed[1] ? seat.secretHoleCards[1] : 'HIDDEN',
    ];
  }

  const projected: ProjectedSeatState = {
    seatIndex: seat.seatIndex,
    playerId: seat.playerId,
    nickname: seat.nickname,
    avatar: { ...seat.avatar },
    online: seat.online,
    sitOut: seat.sitOut,
    stack: seat.stack,
    pendingRebuy: seat.pendingRebuy,
    currentBet: seat.currentBet,
    totalCommittedThisHand: seat.totalCommittedThisHand,
    status: seat.status,
    holeCards,
    voluntarilyRevealed: [seat.voluntarilyRevealed[0], seat.voluntarilyRevealed[1]],
    isPeeking: seat.isPeeking,
  };

  if (seat.waitingForBigBlind !== undefined) {
    projected.waitingForBigBlind = seat.waitingForBigBlind;
  }
  if (seat.equityPct !== undefined) {
    projected.equityPct = seat.equityPct;
  }
  if (seat.lastAction !== undefined) {
    projected.lastAction = { ...seat.lastAction };
  }

  return projected;
}

function toPublicSpectator(spec: PublicSpectator): PublicSpectator {
  return {
    playerId: spec.playerId,
    nickname: spec.nickname,
    avatar: { ...spec.avatar },
    online: spec.online,
  };
}

function toPublicPendingApproval(item: PendingApproval): PendingApproval {
  const pub: PendingApproval = {
    requestId: item.requestId,
    playerId: item.playerId,
    nickname: item.nickname,
    requestType: item.requestType,
    amount: item.amount,
    createdAtMs: item.createdAtMs,
  };
  if (item.seatIndex !== undefined) {
    pub.seatIndex = item.seatIndex;
  }
  return pub;
}

/**
 * Zero-Trust Fog-of-War Projector:
 * - NEVER serializes `deckStub`
 * - NEVER leaks other players' unrevealed `secretHoleCards`
 * - Only `hostPlayerId` receives `pendingApprovals`
 */
export function projectRoomStateForViewer(
  auth: AuthoritativeRoomState,
  viewerPlayerId: string
): ProjectedRoomState {
  const isShowdown = auth.phase === 'SHOWDOWN' || auth.phase === 'ALLIN_RUNOUT';

  const projected: ProjectedRoomState = {
    roomCode: auth.roomCode,
    hostPlayerId: auth.hostPlayerId,
    paused: auth.paused,
    config: { ...auth.config },
    phase: auth.phase,
    handNumber: auth.handNumber,
    handId: auth.handId,
    actionSeq: auth.actionSeq,
    dealerSeat: auth.dealerSeat,
    smallBlindSeat: auth.smallBlindSeat,
    bigBlindSeat: auth.bigBlindSeat,
    actingSeat: auth.actingSeat,
    turnDeadlineMs: auth.turnDeadlineMs,
    currentBet: auth.currentBet,
    minRaiseTo: auth.minRaiseTo,
    toCallForActing: auth.toCallForActing,
    canActingRaise: auth.canActingRaise,
    communityCards: [...auth.communityCards],
    rabbitCards: [...auth.rabbitCards],
    pots: auth.pots.map((pot) => ({
      amount: pot.amount,
      eligibleSeatIndices: [...pot.eligibleSeatIndices],
    })),
    seats: auth.seats.map((seat) =>
      seat ? projectSeatForViewer(seat, viewerPlayerId, isShowdown) : null
    ),
    spectators: auth.spectators.map(toPublicSpectator),
    pendingApprovals:
      viewerPlayerId === auth.hostPlayerId
        ? auth.pendingApprovals.map(toPublicPendingApproval)
        : [],
  };

  if (auth.nextHandConfig !== undefined) {
    projected.nextHandConfig = { ...auth.nextHandConfig };
  }
  if (auth.riverSweatActive !== undefined) {
    projected.riverSweatActive = auth.riverSweatActive;
  }
  if (auth.winnerSeatOnFold !== undefined) {
    projected.winnerSeatOnFold = auth.winnerSeatOnFold;
  }
  if (auth.canRabbitHunt !== undefined) {
    projected.canRabbitHunt = auth.canRabbitHunt;
  }

  return projected;
}
