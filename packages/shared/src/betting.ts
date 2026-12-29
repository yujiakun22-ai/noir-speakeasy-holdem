import type { GameActionKind } from './protocol.ts';

export interface LegalActionContext {
  /** Remaining chips in player's stack (not yet committed on this street) */
  stack: number;
  /** Chips already committed by this seat on the current street */
  currentSeatBet: number;
  /** Highest bet committed by any seat on the current street */
  currentStreetBet: number;
  /** Last legal full raise increment on this street (starts at bigBlind on each street) */
  lastFullRaiseDelta: number;
  /** Table big blind */
  bigBlind: number;
  /** False when player already acted and only an incomplete short-stack all-in occurred since */
  canRaiseReopen: boolean;
}

export interface LegalActionsResult {
  /** Primary list of legal GameActionKind values in the current state */
  actions: GameActionKind[];
  /** Alias for `actions` */
  allowedActions: GameActionKind[];
  toCall: number;
  callAmount: number;
  canCheck: boolean;
  canCall: boolean;
  canBet: boolean;
  /** True whenever player can legally increase the street bet (via BET, RAISE, or short-stack raise ALL_IN) */
  canRaise: boolean;
  canAllIn: boolean;
  /** Numeric minimum legal bet/raise target (`newSeatBet`) */
  minRaiseTo: number;
  /** Numeric maximum legal bet/raise target (`currentSeatBet + stack`) */
  maxRaiseTo: number;
  /** Minimum legal total street commitment (`newSeatBet`) for BET/RAISE (or short-stack all-in raise); null if raising is closed or impossible */
  minBetOrRaiseTo: number | null;
  /** Maximum legal total street commitment (`currentSeatBet + stack`, or `currentStreetBet` if raising is closed) */
  maxBetOrRaiseTo: number;
}

export interface RaiseEvaluationInput {
  previousStreetBet: number;
  newSeatBet: number;
  lastFullRaiseDelta: number;
  bigBlind: number;
  isAllIn: boolean;
}

export interface RaiseEvaluationResult {
  isValid: boolean;
  isRaise: boolean;
  isFullRaise: boolean;
  reopensAction: boolean;
  raiseDelta: number;
  nextStreetBet: number;
  nextLastFullRaiseDelta: number;
  reason?: string;
}

export interface BlindPositions {
  isHeadsUp: boolean;
  dealerSeat: number;
  smallBlindSeat: number;
  bigBlindSeat: number;
  preflopFirstToAct: number;
  postflopFirstToAct: number;
}

/**
 * Computes legal NLHE actions, exact min-raise targets, and incomplete short-stack all-in non-reopen locks.
 */
export function computeLegalActions(ctx: LegalActionContext): LegalActionsResult {
  const stack = Math.max(0, Math.trunc(ctx.stack));
  const currentSeatBet = Math.max(0, Math.trunc(ctx.currentSeatBet));
  const currentStreetBet = Math.max(0, Math.trunc(ctx.currentStreetBet));
  const bigBlind = Math.max(1, Math.trunc(ctx.bigBlind));
  const effectiveRaiseDelta = Math.max(bigBlind, Math.trunc(ctx.lastFullRaiseDelta));
  const toCall = Math.max(0, currentStreetBet - currentSeatBet);
  const maxTotalCommitment = currentSeatBet + stack;

  if (stack === 0) {
    return {
      actions: [],
      allowedActions: [],
      toCall: 0,
      callAmount: 0,
      canCheck: false,
      canCall: false,
      canBet: false,
      canRaise: false,
      canAllIn: false,
      minRaiseTo: currentStreetBet + effectiveRaiseDelta,
      maxRaiseTo: currentSeatBet,
      minBetOrRaiseTo: null,
      maxBetOrRaiseTo: currentSeatBet,
    };
  }

  const allowedActions: GameActionKind[] = ['FOLD'];
  let canCheck = false;
  let canCall = false;
  let canBet = false;
  let canRaise = false;
  let canAllIn = false;
  let callAmount = 0;
  let minBetOrRaiseTo: number | null = null;
  let minRaiseTo = currentStreetBet + effectiveRaiseDelta;
  let maxBetOrRaiseTo = maxTotalCommitment;

  if (toCall === 0) {
    canCheck = true;
    allowedActions.push('CHECK');
  } else {
    canCall = true;
    callAmount = Math.min(stack, toCall);
    allowedActions.push('CALL');
  }

  if (!ctx.canRaiseReopen) {
    // Raising is locked for this player (incomplete all-in non-reopen rule).
    // They can only go all-in if calling itself consumes their entire remaining stack.
    if (toCall > 0 && stack <= toCall) {
      canAllIn = true;
      allowedActions.push('ALL_IN');
      maxBetOrRaiseTo = maxTotalCommitment;
    } else {
      maxBetOrRaiseTo = currentSeatBet + callAmount;
    }

    return {
      actions: [...allowedActions],
      allowedActions,
      toCall,
      callAmount,
      canCheck,
      canCall,
      canBet: false,
      canRaise: false,
      canAllIn,
      minRaiseTo,
      maxRaiseTo: maxBetOrRaiseTo,
      minBetOrRaiseTo: null,
      maxBetOrRaiseTo,
    };
  }

  // Player has full action rights (canRaiseReopen === true)
  if (currentStreetBet === 0) {
    // Unopened postflop street
    const fullMinBet = bigBlind;
    if (maxTotalCommitment >= fullMinBet) {
      canBet = true;
      canRaise = true;
      canAllIn = true;
      minBetOrRaiseTo = fullMinBet;
      minRaiseTo = fullMinBet;
      allowedActions.push('BET', 'ALL_IN');
    } else {
      // Short stack with < 1 BB can still push all-in
      canRaise = true;
      canAllIn = true;
      minBetOrRaiseTo = maxTotalCommitment;
      minRaiseTo = maxTotalCommitment;
      allowedActions.push('ALL_IN');
    }
  } else {
    // Facing an existing blind or bet
    const fullMinRaiseTo = currentStreetBet + effectiveRaiseDelta;
    if (maxTotalCommitment >= fullMinRaiseTo) {
      canRaise = true;
      canAllIn = true;
      minBetOrRaiseTo = fullMinRaiseTo;
      minRaiseTo = fullMinRaiseTo;
      allowedActions.push('RAISE', 'ALL_IN');
    } else if (maxTotalCommitment > currentStreetBet) {
      // Stack exceeds current bet, but falls short of a full min-raise: only ALL_IN is allowed (incomplete raise)
      canRaise = true;
      canAllIn = true;
      minBetOrRaiseTo = maxTotalCommitment;
      minRaiseTo = maxTotalCommitment;
      allowedActions.push('ALL_IN');
    } else {
      // Stack <= toCall: ALL_IN is equivalent to calling all-in
      canRaise = false;
      canAllIn = true;
      minBetOrRaiseTo = null;
      minRaiseTo = fullMinRaiseTo;
      allowedActions.push('ALL_IN');
    }
  }

  return {
    actions: [...allowedActions],
    allowedActions,
    toCall,
    callAmount,
    canCheck,
    canCall,
    canBet,
    canRaise,
    canAllIn,
    minRaiseTo,
    maxRaiseTo: maxBetOrRaiseTo,
    minBetOrRaiseTo,
    maxBetOrRaiseTo,
  };
}

/**
 * Evaluates a candidate bet/raise target against NLHE min-raise and incomplete short-stack all-in rules.
 * If `0 < newSeatBet - previousStreetBet < max(lastFullRaiseDelta, bigBlind)` and `isAllIn === true`,
 * the all-in is valid and raises `nextStreetBet`, but does NOT update `nextLastFullRaiseDelta`
 * and sets `reopensAction: false`.
 */
export function evaluateRaiseIncrement(input: RaiseEvaluationInput): RaiseEvaluationResult {
  const previousStreetBet = Math.max(0, Math.trunc(input.previousStreetBet));
  const newSeatBet = Math.max(0, Math.trunc(input.newSeatBet));
  const bigBlind = Math.max(1, Math.trunc(input.bigBlind));
  const effectiveMinDelta = Math.max(bigBlind, Math.trunc(input.lastFullRaiseDelta));
  const raiseDelta = newSeatBet - previousStreetBet;

  if (raiseDelta <= 0) {
    return {
      isValid: false,
      isRaise: false,
      isFullRaise: false,
      reopensAction: false,
      raiseDelta,
      nextStreetBet: previousStreetBet,
      nextLastFullRaiseDelta: effectiveMinDelta,
      reason: 'New bet must strictly exceed current street bet',
    };
  }

  if (raiseDelta >= effectiveMinDelta) {
    return {
      isValid: true,
      isRaise: true,
      isFullRaise: true,
      reopensAction: true,
      raiseDelta,
      nextStreetBet: newSeatBet,
      nextLastFullRaiseDelta: raiseDelta,
    };
  }

  if (input.isAllIn) {
    return {
      isValid: true,
      isRaise: true,
      isFullRaise: false,
      reopensAction: false,
      raiseDelta,
      nextStreetBet: newSeatBet,
      nextLastFullRaiseDelta: effectiveMinDelta,
    };
  }

  return {
    isValid: false,
    isRaise: false,
    isFullRaise: false,
    reopensAction: false,
    raiseDelta,
    nextStreetBet: previousStreetBet,
    nextLastFullRaiseDelta: effectiveMinDelta,
    reason: `Minimum full raise is ${previousStreetBet + effectiveMinDelta} (delta ${effectiveMinDelta})`,
  };
}

/**
 * Finds the next active seat clockwise strictly after `fromSeat` (wrapping `0..maxSeats-1`).
 */
export function nextClockwiseSeat(
  fromSeat: number,
  occupiedSeats: number[],
  maxSeats = 8
): number | null {
  if (occupiedSeats.length === 0) return null;
  const seatSet = new Set(occupiedSeats);
  const start = ((Math.trunc(fromSeat) % maxSeats) + maxSeats) % maxSeats;
  for (let offset = 1; offset <= maxSeats; offset++) {
    const candidate = (start + offset) % maxSeats;
    if (seatSet.has(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Assigns BTN, SB, BB, and first-to-act seats for both Heads-Up (2 players) and Ring (3-8 players) games.
 * - Heads-Up: `dealerSeat === smallBlindSeat`; BTN/SB acts first preflop, BB acts first postflop.
 * - 3-8 Seats: BTN -> SB -> BB clockwise; UTG (left of BB) acts first preflop, left of BTN acts first postflop.
 */
export function assignBlindPositions(
  activeSeatIndices: number[],
  previousDealerSeat: number | null,
  maxSeats = 8
): BlindPositions {
  const uniqueSorted = [...new Set(activeSeatIndices)]
    .filter((s) => Number.isInteger(s) && s >= 0 && s < maxSeats)
    .sort((a, b) => a - b);

  if (uniqueSorted.length < 2) {
    throw new Error(`At least 2 active seats are required to deal a hand (got ${uniqueSorted.length})`);
  }

  const dealerSeat =
    previousDealerSeat === null
      ? uniqueSorted[0]
      : (nextClockwiseSeat(previousDealerSeat, uniqueSorted, maxSeats) ?? uniqueSorted[0]);

  if (uniqueSorted.length === 2) {
    const smallBlindSeat = dealerSeat;
    const bigBlindSeat = nextClockwiseSeat(dealerSeat, uniqueSorted, maxSeats)!;
    return {
      isHeadsUp: true,
      dealerSeat,
      smallBlindSeat,
      bigBlindSeat,
      preflopFirstToAct: smallBlindSeat,
      postflopFirstToAct: bigBlindSeat,
    };
  }

  const smallBlindSeat = nextClockwiseSeat(dealerSeat, uniqueSorted, maxSeats)!;
  const bigBlindSeat = nextClockwiseSeat(smallBlindSeat, uniqueSorted, maxSeats)!;
  const preflopFirstToAct = nextClockwiseSeat(bigBlindSeat, uniqueSorted, maxSeats)!;
  const postflopFirstToAct = smallBlindSeat;

  return {
    isHeadsUp: false,
    dealerSeat,
    smallBlindSeat,
    bigBlindSeat,
    preflopFirstToAct,
    postflopFirstToAct,
  };
}

/**
 * Determines the first seat to act on a given street among currently actionable (non-folded, non-all-in) seats.
 */
export function getFirstToActOnStreet(
  street: 'PREFLOP' | 'FLOP' | 'TURN' | 'RIVER',
  dealerSeat: number,
  bigBlindSeat: number,
  actionableSeats: number[],
  isHeadsUp = false,
  maxSeats = 8
): number | null {
  if (actionableSeats.length === 0) return null;
  if (street === 'PREFLOP') {
    if (isHeadsUp && actionableSeats.includes(dealerSeat)) {
      return dealerSeat;
    }
    return nextClockwiseSeat(bigBlindSeat, actionableSeats, maxSeats);
  }
  return nextClockwiseSeat(dealerSeat, actionableSeats, maxSeats);
}
