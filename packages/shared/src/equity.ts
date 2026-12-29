import { type CardCode, cardToIndex } from './cards.ts';
import { evaluate7CardIndicesFast } from './evaluator.ts';

export interface AllInContender {
  seatIndex: number;
  holeCards: [CardCode, CardCode];
}

const DEFAULT_MONTE_CARLO_TRIALS = 10_000;

/**
 * Computes each contender's showdown equity percentage (0..100, rounded to 2 decimal places).
 * - When `communityCards.length >= 3` (Flop / Turn / River): performs 100% exact combinatoric enumeration
 *   over all remaining board cards (0.00% sampling error, < 2ms).
 * - When `communityCards.length < 3` (Preflop): performs fast 10,000-trial deterministic Monte Carlo (< 5ms).
 */
export function calculateAllInEquity(
  contenders: AllInContender[],
  communityCards: CardCode[],
  burnedOrFoldedKnown: CardCode[] = []
): Record<number, number> {
  if (contenders.length === 0) {
    return {};
  }
  if (communityCards.length > 5) {
    throw new RangeError(`communityCards cannot exceed 5 cards (got ${communityCards.length})`);
  }

  const used = new Uint8Array(52);
  const n = contenders.length;
  const hole0 = new Int32Array(n);
  const hole1 = new Int32Array(n);

  for (let i = 0; i < n; i++) {
    const c0 = cardToIndex(contenders[i].holeCards[0]);
    const c1 = cardToIndex(contenders[i].holeCards[1]);
    if (c0 === c1 || used[c0] || used[c1]) {
      throw new Error(`Duplicate card in contenders' holeCards: ${contenders[i].holeCards.join(',')}`);
    }
    used[c0] = 1;
    used[c1] = 1;
    hole0[i] = c0;
    hole1[i] = c1;
  }

  const board = new Int32Array(5);
  for (let i = 0; i < communityCards.length; i++) {
    const b = cardToIndex(communityCards[i]);
    if (used[b]) {
      throw new Error(`Duplicate card in communityCards: ${communityCards[i]}`);
    }
    used[b] = 1;
    board[i] = b;
  }

  for (let i = 0; i < burnedOrFoldedKnown.length; i++) {
    const dead = cardToIndex(burnedOrFoldedKnown[i]);
    used[dead] = 1;
  }

  if (n === 1) {
    return { [contenders[0].seatIndex]: 100 };
  }

  const remaining: number[] = [];
  for (let c = 0; c < 52; c++) {
    if (!used[c]) {
      remaining.push(c);
    }
  }
  const deck = Int32Array.from(remaining);
  const m = deck.length;
  const k = communityCards.length;
  const needed = 5 - k;

  if (m < needed) {
    throw new Error(`Not enough remaining cards (${m}) to deal ${needed} community cards`);
  }

  const shares = new Float64Array(n);
  const scores = new Int32Array(n);
  let totalTrials = 0;

  const tallyBoard = (b0: number, b1: number, b2: number, b3: number, b4: number): void => {
    let bestScore = -1;
    let tieCount = 0;
    let soleWinner = 0;

    for (let i = 0; i < n; i++) {
      const s = evaluate7CardIndicesFast(hole0[i], hole1[i], b0, b1, b2, b3, b4);
      scores[i] = s;
      if (s > bestScore) {
        bestScore = s;
        tieCount = 1;
        soleWinner = i;
      } else if (s === bestScore) {
        tieCount++;
      }
    }

    if (tieCount === 1) {
      shares[soleWinner] += 1;
    } else {
      const split = 1 / tieCount;
      for (let i = 0; i < n; i++) {
        if (scores[i] === bestScore) {
          shares[i] += split;
        }
      }
    }
    totalTrials++;
  };

  if (k === 5) {
    tallyBoard(board[0], board[1], board[2], board[3], board[4]);
  } else if (k === 4) {
    const b0 = board[0];
    const b1 = board[1];
    const b2 = board[2];
    const b3 = board[3];
    for (let a = 0; a < m; a++) {
      tallyBoard(b0, b1, b2, b3, deck[a]);
    }
  } else if (k === 3) {
    const b0 = board[0];
    const b1 = board[1];
    const b2 = board[2];
    for (let a = 0; a < m - 1; a++) {
      const c3 = deck[a];
      for (let b = a + 1; b < m; b++) {
        tallyBoard(b0, b1, b2, c3, deck[b]);
      }
    }
  } else {
    // Deterministic xorshift32 seeded from the exact card state for fast, reproducible 10,000-trial Monte Carlo
    let seed = 0x9e3779b9;
    for (let i = 0; i < n; i++) {
      seed = Math.imul(seed ^ (hole0[i] + 1), 0x85ebca6b) ^ (hole1[i] << 7);
    }
    for (let i = 0; i < k; i++) {
      seed = Math.imul(seed ^ (board[i] + 53), 0xc2b2ae35);
    }
    if (seed === 0) seed = 0x6d2b79f5;

    for (let t = 0; t < DEFAULT_MONTE_CARLO_TRIALS; t++) {
      for (let j = 0; j < needed; j++) {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        const r = j + ((seed >>> 0) % (m - j));
        const tmp = deck[j];
        deck[j] = deck[r];
        deck[r] = tmp;
        board[k + j] = deck[j];
      }
      tallyBoard(board[0], board[1], board[2], board[3], board[4]);
    }
  }

  const result: Record<number, number> = {};
  for (let i = 0; i < n; i++) {
    result[contenders[i].seatIndex] = Number(((shares[i] / totalTrials) * 100).toFixed(2));
  }
  return result;
}
