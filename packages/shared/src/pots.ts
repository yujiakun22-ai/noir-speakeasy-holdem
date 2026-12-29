import type { PotSlice } from './protocol.ts';

export interface PotCommitmentInput {
  seatIndex: number;
  amount: number;
  folded: boolean;
}

export interface UncalledBetRefund {
  seatIndex: number;
  amount: number;
}

export interface SlicedPotsResult {
  pots: PotSlice[];
  uncalledRefund: UncalledBetRefund | null;
}

function sameSeats(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Slices total hand commitments into main pot + side pots, returning any uncalled top bet refund.
 * Preserves strict zero-sum accounting across folded dead money, multi-level all-in side pots,
 * and uncalled top bets: `sum(pots) + (uncalledRefund?.amount ?? 0) === sum(commitments)`.
 */
export function slicePots(commitments: PotCommitmentInput[]): SlicedPotsResult {
  const entries = commitments
    .filter((c) => c.amount > 0 || !c.folded)
    .map((c) => ({
      seatIndex: c.seatIndex,
      amount: Math.max(0, Math.trunc(c.amount)),
      folded: Boolean(c.folded),
    }));

  const totalInput = entries.reduce((sum, e) => sum + e.amount, 0);
  if (totalInput === 0) {
    return { pots: [], uncalledRefund: null };
  }

  // Sort copy descending by amount to detect unique uncalled top bet by a non-folded player
  const byAmountDesc = [...entries].sort((a, b) => b.amount - a.amount);
  let uncalledRefund: UncalledBetRefund | null = null;

  if (byAmountDesc.length >= 1) {
    const highest = byAmountDesc[0];
    const secondHighestAmount = byAmountDesc.length >= 2 ? byAmountDesc[1].amount : 0;
    if (!highest.folded && highest.amount > secondHighestAmount) {
      const refundAmount = highest.amount - secondHighestAmount;
      uncalledRefund = {
        seatIndex: highest.seatIndex,
        amount: refundAmount,
      };
      const target = entries.find((e) => e.seatIndex === highest.seatIndex);
      if (target) {
        target.amount -= refundAmount;
      }
    }
  }

  const activeEntries = entries.filter((e) => !e.folded && e.amount > 0);
  if (activeEntries.length === 0) {
    // Fallback if all committed players somehow marked folded: keep all chips in a single pot
    const fallbackSeats = entries
      .filter((e) => !e.folded)
      .map((e) => e.seatIndex)
      .sort((a, b) => a - b);
    const remainingSum = entries.reduce((s, e) => s + e.amount, 0);
    return {
      pots: remainingSum > 0 ? [{ amount: remainingSum, eligibleSeatIndices: fallbackSeats }] : [],
      uncalledRefund,
    };
  }

  const levelSet = new Set<number>();
  for (const e of activeEntries) {
    levelSet.add(e.amount);
  }
  const levels = [...levelSet].sort((a, b) => a - b);

  const rawPots: PotSlice[] = [];
  let prevLevel = 0;

  for (const level of levels) {
    const band = level - prevLevel;
    let sliceAmount = 0;
    for (const e of entries) {
      if (e.amount > prevLevel) {
        sliceAmount += Math.min(e.amount - prevLevel, band);
      }
    }

    const eligibleSeatIndices = activeEntries
      .filter((e) => e.amount >= level)
      .map((e) => e.seatIndex)
      .sort((a, b) => a - b);

    if (sliceAmount > 0) {
      rawPots.push({ amount: sliceAmount, eligibleSeatIndices });
    }
    prevLevel = level;
  }

  // If any folded player committed more than the highest active player (e.g. forced stand-up mid-bet),
  // sweep that excess dead money into the top active pot so zero-sum is never violated.
  const maxActiveLevel = levels[levels.length - 1];
  let excessDeadMoney = 0;
  for (const e of entries) {
    if (e.amount > maxActiveLevel) {
      excessDeadMoney += e.amount - maxActiveLevel;
    }
  }
  if (excessDeadMoney > 0 && rawPots.length > 0) {
    rawPots[rawPots.length - 1].amount += excessDeadMoney;
  }

  // Merge adjacent pots that have the exact same eligible contenders
  const mergedPots: PotSlice[] = [];
  for (const pot of rawPots) {
    const prev = mergedPots[mergedPots.length - 1];
    if (prev && sameSeats(prev.eligibleSeatIndices, pot.eligibleSeatIndices)) {
      prev.amount += pot.amount;
    } else {
      mergedPots.push({
        amount: pot.amount,
        eligibleSeatIndices: [...pot.eligibleSeatIndices],
      });
    }
  }

  return {
    pots: mergedPots,
    uncalledRefund,
  };
}

/**
 * Splits `amount` evenly among `winnerSeats`, distributing indivisible odd chips
 * 1-by-1 clockwise starting from the first seat to the left of `dealerSeat` (`BTN + 1`).
 */
export function distributeOddChipsClockwise(
  amount: number,
  winnerSeats: number[],
  dealerSeat: number,
  maxSeats = 8
): Record<number, number> {
  const cleanAmount = Math.trunc(amount);
  if (cleanAmount < 0) {
    throw new RangeError(`Pot amount cannot be negative: ${amount}`);
  }
  const uniqueWinners = [...new Set(winnerSeats)];
  if (uniqueWinners.length === 0) {
    if (cleanAmount === 0) return {};
    throw new Error('Cannot distribute non-zero pot with zero winner seats');
  }

  const normalizedDealer = ((Math.trunc(dealerSeat) % maxSeats) + maxSeats) % maxSeats;

  // Clockwise distance starting from left of button: (dealerSeat + 1) % maxSeats has priority 0,
  // wrapping around so dealerSeat itself has priority maxSeats - 1.
  uniqueWinners.sort((a, b) => {
    const distA = (((a - normalizedDealer - 1) % maxSeats) + maxSeats) % maxSeats;
    const distB = (((b - normalizedDealer - 1) % maxSeats) + maxSeats) % maxSeats;
    return distA - distB;
  });

  const baseShare = Math.floor(cleanAmount / uniqueWinners.length);
  const oddChips = cleanAmount % uniqueWinners.length;

  const payouts: Record<number, number> = {};
  for (let i = 0; i < uniqueWinners.length; i++) {
    payouts[uniqueWinners[i]] = baseShare + (i < oddChips ? 1 : 0);
  }
  return payouts;
}
