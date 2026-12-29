import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  assignBlindPositions,
  computeLegalActions,
  distributeOddChipsClockwise,
  evaluateRaiseIncrement,
  getFirstToActOnStreet,
  slicePots,
} from '../src/index.ts';

describe('pot slicing and odd chip clockwise distribution', () => {
  it('slices 4-way all-in side pots with folded dead money and uncalled top bet refund', () => {
    // 5 players committed:
    // Seat 0: all-in 50
    // Seat 1: all-in 120
    // Seat 2: folded 80 (dead money spanning main pot + side pot 1)
    // Seat 3: all-in 250
    // Seat 4: active 300 (50 uncalled over Seat 3)
    const commitments = [
      { seatIndex: 0, amount: 50, folded: false },
      { seatIndex: 1, amount: 120, folded: false },
      { seatIndex: 2, amount: 80, folded: true },
      { seatIndex: 3, amount: 250, folded: false },
      { seatIndex: 4, amount: 300, folded: false },
    ];

    const { pots, uncalledRefund } = slicePots(commitments);

    assert.deepEqual(uncalledRefund, { seatIndex: 4, amount: 50 });
    assert.equal(pots.length, 3);
    // Main pot (0..50): 50 * 5 = 250
    assert.deepEqual(pots[0], { amount: 250, eligibleSeatIndices: [0, 1, 3, 4] });
    // Side pot 1 (50..120): Seat 1 (70) + Seat 2 dead (30) + Seat 3 (70) + Seat 4 (70) = 240
    assert.deepEqual(pots[1], { amount: 240, eligibleSeatIndices: [1, 3, 4] });
    // Side pot 2 (120..250): Seat 3 (130) + Seat 4 (130) = 260
    assert.deepEqual(pots[2], { amount: 260, eligibleSeatIndices: [3, 4] });

    const totalAccounted =
      pots.reduce((s, p) => s + p.amount, 0) + (uncalledRefund?.amount ?? 0);
    assert.equal(totalAccounted, 800);
  });

  it('handles uncalled bet refund cleanly on fold-win and preserves prior street called dead money', () => {
    const foldWin = slicePots([
      { seatIndex: 1, amount: 60, folded: false },
      { seatIndex: 3, amount: 20, folded: true },
      { seatIndex: 5, amount: 10, folded: true },
    ]);
    assert.deepEqual(foldWin.uncalledRefund, { seatIndex: 1, amount: 40 });
    assert.deepEqual(foldWin.pots, [{ amount: 50, eligibleSeatIndices: [1] }]);

    // Seat 0 bet 150 on Turn, Seat 2 called 100 on Flop then folded Turn, Seat 1 was all-in for 60
    const turnFoldAfterSidePot = slicePots([
      { seatIndex: 0, amount: 150, folded: false },
      { seatIndex: 1, amount: 60, folded: false },
      { seatIndex: 2, amount: 100, folded: true },
    ]);
    assert.deepEqual(turnFoldAfterSidePot.uncalledRefund, { seatIndex: 0, amount: 50 });
    assert.deepEqual(turnFoldAfterSidePot.pots, [
      { amount: 180, eligibleSeatIndices: [0, 1] },
      { amount: 80, eligibleSeatIndices: [0] },
    ]);
  });

  it('distributes odd chips clockwise starting strictly left of dealer button', () => {
    // Dealer is seat 5. Clockwise priority: 6, 7, 0, 1, 2, 3, 4, 5 (button last!).
    const split25ThreeWays = distributeOddChipsClockwise(25, [5, 1, 7], 5, 8);
    // 25 / 3 = 8 remainder 1 -> seat 7 is first clockwise after 5, so seat 7 gets 9!
    assert.deepEqual(split25ThreeWays, { 7: 9, 1: 8, 5: 8 });

    // 26 / 3 = 8 remainder 2 -> seat 7 and seat 1 each get 9; button (seat 5) gets 8!
    const split26ThreeWays = distributeOddChipsClockwise(26, [5, 1, 7], 5, 8);
    assert.deepEqual(split26ThreeWays, { 7: 9, 1: 9, 5: 8 });
  });
});

describe('NLHE min-raise, incomplete short-stack all-in non-reopen, and blind order', () => {
  it('enforces incomplete short-stack all-in non-reopen rules', () => {
    // Blinds 1/2. Player A opens to 10 (full raise delta = 8).
    const openEval = evaluateRaiseIncrement({
      previousStreetBet: 2,
      newSeatBet: 10,
      lastFullRaiseDelta: 2,
      bigBlind: 2,
      isAllIn: false,
    });
    assert.equal(openEval.isValid, true);
    assert.equal(openEval.isFullRaise, true);
    assert.equal(openEval.reopensAction, true);
    assert.equal(openEval.nextLastFullRaiseDelta, 8);

    // Non-all-in under-raise to 15 (< 18) is rejected
    const illegalUnderRaise = evaluateRaiseIncrement({
      previousStreetBet: 10,
      newSeatBet: 15,
      lastFullRaiseDelta: 8,
      bigBlind: 2,
      isAllIn: false,
    });
    assert.equal(illegalUnderRaise.isValid, false);

    // Short-stack Player B pushes all-in to 15 (+5 < 8): valid, updates bet to 15, does NOT reopen or update delta!
    const shortAllIn = evaluateRaiseIncrement({
      previousStreetBet: 10,
      newSeatBet: 15,
      lastFullRaiseDelta: 8,
      bigBlind: 2,
      isAllIn: true,
    });
    assert.equal(shortAllIn.isValid, true);
    assert.equal(shortAllIn.isFullRaise, false);
    assert.equal(shortAllIn.reopensAction, false);
    assert.equal(shortAllIn.nextStreetBet, 15);
    assert.equal(shortAllIn.nextLastFullRaiseDelta, 8);

    // Action returns to Player A (already acted at 10 -> canRaiseReopen: false, stack left = 190):
    // Player A can ONLY FOLD or CALL 5, cannot RAISE or ALL_IN!
    const playerALegal = computeLegalActions({
      stack: 190,
      currentSeatBet: 10,
      currentStreetBet: 15,
      lastFullRaiseDelta: 8,
      bigBlind: 2,
      canRaiseReopen: false,
    });
    assert.deepEqual(playerALegal.allowedActions, ['FOLD', 'CALL']);
    assert.equal(playerALegal.canRaise, false);
    assert.equal(playerALegal.canAllIn, false);
    assert.equal(playerALegal.callAmount, 5);
    assert.equal(playerALegal.minBetOrRaiseTo, null);

    // Player C in BB (currentSeatBet = 2, has NOT acted since open -> canRaiseReopen: true, stack = 198):
    // Min full raise for Player C is 15 + 8 = 23!
    const playerCLegal = computeLegalActions({
      stack: 198,
      currentSeatBet: 2,
      currentStreetBet: 15,
      lastFullRaiseDelta: 8,
      bigBlind: 2,
      canRaiseReopen: true,
    });
    assert.equal(playerCLegal.canRaise, true);
    assert.equal(playerCLegal.toCall, 13);
    assert.equal(playerCLegal.minBetOrRaiseTo, 23);
    assert.equal(playerCLegal.maxBetOrRaiseTo, 200);
  });

  it('assigns Heads-Up vs 3-8 player blind positions and street first-to-act order', () => {
    // Heads-up between seats 2 and 6 (previous dealer null -> seat 2 is BTN/SB, seat 6 is BB)
    const hu1 = assignBlindPositions([2, 6], null, 8);
    assert.equal(hu1.isHeadsUp, true);
    assert.equal(hu1.dealerSeat, 2);
    assert.equal(hu1.smallBlindSeat, 2);
    assert.equal(hu1.bigBlindSeat, 6);
    assert.equal(hu1.preflopFirstToAct, 2);
    assert.equal(hu1.postflopFirstToAct, 6);
    assert.equal(getFirstToActOnStreet('PREFLOP', 2, 6, [2, 6], true), 2);
    assert.equal(getFirstToActOnStreet('FLOP', 2, 6, [2, 6], true), 6);

    // Next hand HU rotates button to seat 6
    const hu2 = assignBlindPositions([2, 6], 2, 8);
    assert.equal(hu2.dealerSeat, 6);
    assert.equal(hu2.smallBlindSeat, 6);
    assert.equal(hu2.bigBlindSeat, 2);

    // 4-handed ring game at seats [1, 3, 5, 7], previous dealer 1 -> new dealer 3, SB 5, BB 7, UTG 1
    const ring = assignBlindPositions([1, 3, 5, 7], 1, 8);
    assert.equal(ring.isHeadsUp, false);
    assert.equal(ring.dealerSeat, 3);
    assert.equal(ring.smallBlindSeat, 5);
    assert.equal(ring.bigBlindSeat, 7);
    assert.equal(ring.preflopFirstToAct, 1);
    assert.equal(ring.postflopFirstToAct, 5);
    // If SB (seat 5) folded preflop, BB (seat 7) acts first on Flop!
    assert.equal(getFirstToActOnStreet('FLOP', 3, 7, [1, 3, 7], false), 7);
  });
});
