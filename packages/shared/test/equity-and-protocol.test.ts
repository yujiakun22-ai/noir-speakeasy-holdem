import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ClientToServerMessageSchema,
  DEFAULT_AVATAR_CONFIG,
  DEFAULT_ROOM_CONFIG,
  ServerToClientMessageSchema,
  calculateAllInEquity,
} from '../src/index.ts';

describe('calculateAllInEquity exact enumeration and Monte Carlo', () => {
  it('computes 0.00%-error exact combinatoric equity on the Flop (communityCards.length === 3)', () => {
    // As Ah vs Ks Kh on Ad 7c 2s:
    // Remaining unknown cards = 52 - 4 - 3 = 45 -> C(45, 2) = 990 boards.
    // Ks Kh can ONLY win if Turn & River are exactly Kd and Kc (1 combination out of 990 = 0.1010...% -> 0.1%).
    const equity = calculateAllInEquity(
      [
        { seatIndex: 0, holeCards: ['As', 'Ah'] },
        { seatIndex: 4, holeCards: ['Ks', 'Kh'] },
      ],
      ['Ad', '7c', '2s']
    );

    assert.equal(equity[0], 99.9);
    assert.equal(equity[4], 0.1);
  });

  it('computes exact Turn outs (communityCards.length === 4) and River split (length === 5)', () => {
    // Turn: Qd Qc (top set) vs As Ks (nut flush draw) on Qh 7s 2s 4d.
    // Remaining cards = 44. Of the 9 remaining spades, Qs makes quads for QQ and 4s makes Queens full of Fours!
    // So As Ks has exactly 7 clean winning spade outs (3s,5s,6s,8s,9s,Ts,Js): 7 / 44 = 15.91%, 37 / 44 = 84.09%.
    const turnEq = calculateAllInEquity(
      [
        { seatIndex: 1, holeCards: ['Qd', 'Qc'] },
        { seatIndex: 2, holeCards: ['As', 'Ks'] },
      ],
      ['Qh', '7s', '2s', '4d']
    );
    assert.equal(turnEq[1], 84.09);
    assert.equal(turnEq[2], 15.91);

    // River board royal flush chop: both players play the board!
    const riverChop = calculateAllInEquity(
      [
        { seatIndex: 0, holeCards: ['2c', '3d'] },
        { seatIndex: 3, holeCards: ['4h', '5c'] },
      ],
      ['As', 'Ks', 'Qs', 'Js', 'Ts']
    );
    assert.equal(riverChop[0], 50);
    assert.equal(riverChop[3], 50);
  });

  it('runs 10,000-trial preflop Monte Carlo quickly and accurately', () => {
    const t0 = performance.now();
    const preflopEq = calculateAllInEquity(
      [
        { seatIndex: 0, holeCards: ['As', 'Ah'] },
        { seatIndex: 1, holeCards: ['Kc', 'Kd'] },
      ],
      []
    );
    const elapsedMs = performance.now() - t0;

    // AA vs KK off-suit preflop is ~81.9% vs ~18.1%
    assert.ok(preflopEq[0] > 79 && preflopEq[0] < 85, `Unexpected AA equity: ${preflopEq[0]}`);
    assert.ok(preflopEq[1] > 15 && preflopEq[1] < 21, `Unexpected KK equity: ${preflopEq[1]}`);
    assert.ok(Math.abs(preflopEq[0] + preflopEq[1] - 100) < 0.05);
    assert.ok(elapsedMs < 100, `Expected preflop Monte Carlo < 100ms, took ${elapsedMs.toFixed(1)}ms`);
  });
});

describe('WebSocket & WebRTC Zod protocol schemas', () => {
  it('validates all ClientToServerMessage types and rejects malformed payloads', () => {
    const validClientMessages = [
      {
        type: 'JOIN_ROOM',
        roomCode: 'NOIR88',
        playerToken: 'tok_secret_123',
        nickname: 'Don Corleone',
        avatar: DEFAULT_AVATAR_CONFIG,
      },
      { type: 'TAKE_SEAT', seatIndex: 3, buyInAmount: 200, postBigBlindNow: true },
      { type: 'LEAVE_SEAT' },
      { type: 'REQUEST_REBUY', amount: 200 },
      { type: 'SET_SIT_OUT', sitOut: true },
      { type: 'GAME_ACTION', handId: 'hand_1', actionSeq: 4, action: 'RAISE', amount: 24 },
      { type: 'SHOW_CARDS', handId: 'hand_1', cardIndices: [0] },
      { type: 'RABBIT_HUNT', handId: 'hand_1' },
      { type: 'SKIP_FOLD_WINDOW' },
      { type: 'LOOK', y: -45, p: 12 },
      { type: 'PEEK_STATE', active: true },
      { type: 'FIDGET', kind: 'SIP_DRINK', quickTextId: 'nice_hand' },
      { type: 'HOST_START_OR_PAUSE', paused: false },
      { type: 'HOST_RESOLVE_BUYIN', requestId: 'req_1', approved: true, autoApprovePlayer: true },
      {
        type: 'HOST_UPDATE_CONFIG',
        smallBlind: 2,
        bigBlind: 5,
        defaultBuyIn: 500,
        turnSeconds: 25,
        allowRabbitHunt: true,
        requireApproval: false,
      },
      { type: 'HOST_FORCE_STANDUP', targetPlayerId: 'p_2' },
      { type: 'HOST_TRANSFER', targetPlayerId: 'p_2' },
      {
        type: 'RTC_SIGNAL',
        toPlayerId: 'p_2',
        payload: { sdp: { type: 'offer', sdp: 'v=0...' } },
      },
    ];

    for (const msg of validClientMessages) {
      const parsed = ClientToServerMessageSchema.safeParse(msg);
      assert.equal(parsed.success, true, `Failed to parse valid message: ${JSON.stringify(msg)}`);
    }

    // Invalid seat index (8 > 7)
    assert.equal(
      ClientToServerMessageSchema.safeParse({
        type: 'TAKE_SEAT',
        seatIndex: 8,
        buyInAmount: 200,
      }).success,
      false
    );

    // Invalid SHOW_CARDS card index (2 is out of 0|1)
    assert.equal(
      ClientToServerMessageSchema.safeParse({
        type: 'SHOW_CARDS',
        handId: 'hand_1',
        cardIndices: [2],
      }).success,
      false
    );
  });

  it('validates ServerToClientMessage including zero-trust HIDDEN cards and Zero-Sum Ledger', () => {
    const sampleState = {
      roomCode: 'NOIR88',
      hostPlayerId: 'p_1',
      paused: false,
      config: DEFAULT_ROOM_CONFIG,
      phase: 'FLOP' as const,
      handNumber: 1,
      handId: 'hand_1',
      actionSeq: 2,
      dealerSeat: 0,
      smallBlindSeat: 0,
      bigBlindSeat: 4,
      actingSeat: 4,
      turnDeadlineMs: Date.now() + 20_000,
      currentBet: 2,
      minRaiseTo: 4,
      toCallForActing: 0,
      canActingRaise: true,
      communityCards: ['As', 'Kd', '7c'],
      rabbitCards: [],
      pots: [{ amount: 4, eligibleSeatIndices: [0, 4] }],
      seats: [
        {
          seatIndex: 0,
          playerId: 'p_1',
          nickname: 'Host',
          avatar: DEFAULT_AVATAR_CONFIG,
          online: true,
          sitOut: false,
          stack: 198,
          pendingRebuy: 0,
          currentBet: 2,
          totalCommittedThisHand: 2,
          status: 'ACTIVE' as const,
          holeCards: ['HIDDEN', 'HIDDEN'],
          voluntarilyRevealed: [false, false],
          isPeeking: true,
        },
        null,
      ],
      spectators: [],
      pendingApprovals: [],
    };

    const welcomeParsed = ServerToClientMessageSchema.safeParse({
      type: 'WELCOME',
      selfPlayerId: 'p_2',
      issuedPlayerToken: 'tok_abc',
      state: sampleState,
    });
    assert.equal(welcomeParsed.success, true);

    const ledgerParsed = ServerToClientMessageSchema.safeParse({
      type: 'LEDGER_UPDATED',
      ledger: {
        roomCode: 'NOIR88',
        isZeroSumValid: true,
        totalBuyInSum: 400,
        totalAccountedSum: 400,
        players: [
          {
            playerId: 'p_1',
            nickname: 'Host',
            totalBuyIn: 200,
            currentStack: 240,
            pendingRebuy: 0,
            cashedOut: 0,
            netProfit: 40,
            handsPlayed: 3,
            handsWon: 2,
          },
          {
            playerId: 'p_2',
            nickname: 'Guest',
            totalBuyIn: 200,
            currentStack: 160,
            pendingRebuy: 0,
            cashedOut: 0,
            netProfit: -40,
            handsPlayed: 3,
            handsWon: 1,
          },
        ],
      },
    });
    assert.equal(ledgerParsed.success, true);

    // Invalid card code in communityCards must fail
    const leakedOrInvalidCard = ServerToClientMessageSchema.safeParse({
      type: 'ROOM_STATE',
      state: {
        ...sampleState,
        communityCards: ['As', '10d', '7c'],
      },
    });
    assert.equal(leakedOrInvalidCard.success, false);
  });
});
