import { type CardCode, cardToIndex, indexToCard } from './cards.ts';

export type HandCategory =
  | 'HIGH_CARD'
  | 'ONE_PAIR'
  | 'TWO_PAIR'
  | 'THREE_OF_A_KIND'
  | 'STRAIGHT'
  | 'FLUSH'
  | 'FULL_HOUSE'
  | 'FOUR_OF_A_KIND'
  | 'STRAIGHT_FLUSH'
  | 'ROYAL_FLUSH';

export const HAND_CATEGORY_RANK: Record<HandCategory, number> = {
  HIGH_CARD: 0,
  ONE_PAIR: 1,
  TWO_PAIR: 2,
  THREE_OF_A_KIND: 3,
  STRAIGHT: 4,
  FLUSH: 5,
  FULL_HOUSE: 6,
  FOUR_OF_A_KIND: 7,
  STRAIGHT_FLUSH: 8,
  ROYAL_FLUSH: 9,
};

export interface EvaluatedHand {
  /** Strictly monotonic 32-bit positive integer hand strength score */
  rankScore: number;
  category: HandCategory;
  /** The exact 5 cards constituting the best poker hand, ordered by significance */
  bestFive: CardCode[];
  /** Human-readable showdown description, e.g. 'Full House, Aces full of Kings' */
  label: string;
}

const RANK_NAME: Record<number, string> = {
  2: 'Two',
  3: 'Three',
  4: 'Four',
  5: 'Five',
  6: 'Six',
  7: 'Seven',
  8: 'Eight',
  9: 'Nine',
  10: 'Ten',
  11: 'Jack',
  12: 'Queen',
  13: 'King',
  14: 'Ace',
};

const RANK_PLURAL: Record<number, string> = {
  2: 'Twos',
  3: 'Threes',
  4: 'Fours',
  5: 'Fives',
  6: 'Sixes',
  7: 'Sevens',
  8: 'Eights',
  9: 'Nines',
  10: 'Tens',
  11: 'Jacks',
  12: 'Queens',
  13: 'Kings',
  14: 'Aces',
};

const SCRATCH_COUNTS = new Uint8Array(15);

function packScore(cat: number, k0 = 0, k1 = 0, k2 = 0, k3 = 0, k4 = 0): number {
  return (cat << 20) | (k0 << 16) | (k1 << 12) | (k2 << 8) | (k3 << 4) | k4;
}

function findStraightHigh(mask14: number): number {
  const withWheel = mask14 | ((mask14 & (1 << 14)) !== 0 ? 1 << 1 : 0);
  for (let high = 14; high >= 5; high--) {
    if (((withWheel >>> (high - 4)) & 0x1f) === 0x1f) {
      return high;
    }
  }
  return 0;
}

/**
 * Zero-allocation fast 7-card score evaluator operating on card indices (0..51).
 * Returns the exact same strictly monotonic 32-bit `rankScore` as `evaluate7Cards`.
 */
export function evaluate7CardIndicesFast(
  c0: number,
  c1: number,
  c2: number,
  c3: number,
  c4: number,
  c5: number,
  c6: number
): number {
  SCRATCH_COUNTS.fill(0);

  let suitCount0 = 0;
  let suitCount1 = 0;
  let suitCount2 = 0;
  let suitCount3 = 0;

  let suitMask0 = 0;
  let suitMask1 = 0;
  let suitMask2 = 0;
  let suitMask3 = 0;
  let rankMask = 0;

  const cards0 = c0;
  const r0 = (cards0 >> 2) + 2;
  const s0 = cards0 & 3;
  SCRATCH_COUNTS[r0]++;
  rankMask |= 1 << r0;
  if (s0 === 0) { suitCount0++; suitMask0 |= 1 << r0; }
  else if (s0 === 1) { suitCount1++; suitMask1 |= 1 << r0; }
  else if (s0 === 2) { suitCount2++; suitMask2 |= 1 << r0; }
  else { suitCount3++; suitMask3 |= 1 << r0; }

  const r1 = (c1 >> 2) + 2;
  const s1 = c1 & 3;
  SCRATCH_COUNTS[r1]++;
  rankMask |= 1 << r1;
  if (s1 === 0) { suitCount0++; suitMask0 |= 1 << r1; }
  else if (s1 === 1) { suitCount1++; suitMask1 |= 1 << r1; }
  else if (s1 === 2) { suitCount2++; suitMask2 |= 1 << r1; }
  else { suitCount3++; suitMask3 |= 1 << r1; }

  const r2 = (c2 >> 2) + 2;
  const s2 = c2 & 3;
  SCRATCH_COUNTS[r2]++;
  rankMask |= 1 << r2;
  if (s2 === 0) { suitCount0++; suitMask0 |= 1 << r2; }
  else if (s2 === 1) { suitCount1++; suitMask1 |= 1 << r2; }
  else if (s2 === 2) { suitCount2++; suitMask2 |= 1 << r2; }
  else { suitCount3++; suitMask3 |= 1 << r2; }

  const r3 = (c3 >> 2) + 2;
  const s3 = c3 & 3;
  SCRATCH_COUNTS[r3]++;
  rankMask |= 1 << r3;
  if (s3 === 0) { suitCount0++; suitMask0 |= 1 << r3; }
  else if (s3 === 1) { suitCount1++; suitMask1 |= 1 << r3; }
  else if (s3 === 2) { suitCount2++; suitMask2 |= 1 << r3; }
  else { suitCount3++; suitMask3 |= 1 << r3; }

  const r4 = (c4 >> 2) + 2;
  const s4 = c4 & 3;
  SCRATCH_COUNTS[r4]++;
  rankMask |= 1 << r4;
  if (s4 === 0) { suitCount0++; suitMask0 |= 1 << r4; }
  else if (s4 === 1) { suitCount1++; suitMask1 |= 1 << r4; }
  else if (s4 === 2) { suitCount2++; suitMask2 |= 1 << r4; }
  else { suitCount3++; suitMask3 |= 1 << r4; }

  const r5 = (c5 >> 2) + 2;
  const s5 = c5 & 3;
  SCRATCH_COUNTS[r5]++;
  rankMask |= 1 << r5;
  if (s5 === 0) { suitCount0++; suitMask0 |= 1 << r5; }
  else if (s5 === 1) { suitCount1++; suitMask1 |= 1 << r5; }
  else if (s5 === 2) { suitCount2++; suitMask2 |= 1 << r5; }
  else { suitCount3++; suitMask3 |= 1 << r5; }

  const r6 = (c6 >> 2) + 2;
  const s6 = c6 & 3;
  SCRATCH_COUNTS[r6]++;
  rankMask |= 1 << r6;
  if (s6 === 0) { suitCount0++; suitMask0 |= 1 << r6; }
  else if (s6 === 1) { suitCount1++; suitMask1 |= 1 << r6; }
  else if (s6 === 2) { suitCount2++; suitMask2 |= 1 << r6; }
  else { suitCount3++; suitMask3 |= 1 << r6; }

  let flushMask = 0;
  if (suitCount0 >= 5) flushMask = suitMask0;
  else if (suitCount1 >= 5) flushMask = suitMask1;
  else if (suitCount2 >= 5) flushMask = suitMask2;
  else if (suitCount3 >= 5) flushMask = suitMask3;

  if (flushMask !== 0) {
    const sfHigh = findStraightHigh(flushMask);
    if (sfHigh > 0) {
      return packScore(sfHigh === 14 ? 9 : 8, sfHigh);
    }
  }

  let quadRank = 0;
  let trips1 = 0;
  let trips2 = 0;
  let pair1 = 0;
  let pair2 = 0;

  for (let r = 14; r >= 2; r--) {
    const cnt = SCRATCH_COUNTS[r];
    if (cnt === 4) {
      quadRank = r;
    } else if (cnt === 3) {
      if (trips1 === 0) trips1 = r;
      else trips2 = r;
    } else if (cnt === 2) {
      if (pair1 === 0) pair1 = r;
      else if (pair2 === 0) pair2 = r;
    }
  }

  if (quadRank > 0) {
    let kicker = 0;
    for (let r = 14; r >= 2; r--) {
      if (r !== quadRank && SCRATCH_COUNTS[r] >= 1) {
        kicker = r;
        break;
      }
    }
    return packScore(7, quadRank, kicker);
  }

  if (trips1 > 0) {
    const fullPair = trips2 > pair1 ? trips2 : pair1;
    if (fullPair > 0) {
      return packScore(6, trips1, fullPair);
    }
  }

  if (flushMask !== 0) {
    let score = 5 << 20;
    let shift = 16;
    for (let r = 14; r >= 2 && shift >= 0; r--) {
      if ((flushMask & (1 << r)) !== 0) {
        score |= r << shift;
        shift -= 4;
      }
    }
    return score;
  }

  const straightHigh = findStraightHigh(rankMask);
  if (straightHigh > 0) {
    return packScore(4, straightHigh);
  }

  if (trips1 > 0) {
    let k1 = 0;
    let k2 = 0;
    for (let r = 14; r >= 2; r--) {
      if (r !== trips1 && SCRATCH_COUNTS[r] >= 1) {
        if (k1 === 0) k1 = r;
        else {
          k2 = r;
          break;
        }
      }
    }
    return packScore(3, trips1, k1, k2);
  }

  if (pair1 > 0 && pair2 > 0) {
    let kicker = 0;
    for (let r = 14; r >= 2; r--) {
      if (r !== pair1 && r !== pair2 && SCRATCH_COUNTS[r] >= 1) {
        kicker = r;
        break;
      }
    }
    return packScore(2, pair1, pair2, kicker);
  }

  if (pair1 > 0) {
    let k1 = 0;
    let k2 = 0;
    let k3 = 0;
    for (let r = 14; r >= 2; r--) {
      if (r !== pair1 && SCRATCH_COUNTS[r] >= 1) {
        if (k1 === 0) k1 = r;
        else if (k2 === 0) k2 = r;
        else {
          k3 = r;
          break;
        }
      }
    }
    return packScore(1, pair1, k1, k2, k3);
  }

  let hcScore = 0;
  let shift = 16;
  for (let r = 14; r >= 2 && shift >= 0; r--) {
    if ((rankMask & (1 << r)) !== 0) {
      hcScore |= r << shift;
      shift -= 4;
    }
  }
  return hcScore;
}

function evaluateNCardIndicesDetailed(indices: number[]): EvaluatedHand {
  const cardsByRank: number[][] = Array.from({ length: 15 }, () => []);
  const cardsBySuit: number[][] = [[], [], [], []];
  const suitMasks = [0, 0, 0, 0];
  let rankMask = 0;

  for (const idx of indices) {
    const r = (idx >> 2) + 2;
    const s = idx & 3;
    cardsByRank[r].push(idx);
    cardsBySuit[s].push(idx);
    suitMasks[s] |= 1 << r;
    rankMask |= 1 << r;
  }

  let flushSuit = -1;
  for (let s = 0; s < 4; s++) {
    if (cardsBySuit[s].length >= 5) {
      flushSuit = s;
      break;
    }
  }

  // 1. Royal Flush & Straight Flush
  if (flushSuit !== -1) {
    const sfHigh = findStraightHigh(suitMasks[flushSuit]);
    if (sfHigh > 0) {
      const ranks =
        sfHigh === 5
          ? [5, 4, 3, 2, 14]
          : [sfHigh, sfHigh - 1, sfHigh - 2, sfHigh - 3, sfHigh - 4];
      const bestFive = ranks.map((r) => indexToCard((r - 2) * 4 + flushSuit));
      if (sfHigh === 14) {
        return {
          rankScore: packScore(9, 14),
          category: 'ROYAL_FLUSH',
          bestFive,
          label: 'Royal Flush',
        };
      }
      return {
        rankScore: packScore(8, sfHigh),
        category: 'STRAIGHT_FLUSH',
        bestFive,
        label: `Straight Flush, ${RANK_NAME[sfHigh]} High`,
      };
    }
  }

  let quadRank = 0;
  let trips1 = 0;
  let trips2 = 0;
  let pair1 = 0;
  let pair2 = 0;

  for (let r = 14; r >= 2; r--) {
    const cnt = cardsByRank[r].length;
    if (cnt === 4) {
      quadRank = r;
    } else if (cnt === 3) {
      if (trips1 === 0) trips1 = r;
      else trips2 = r;
    } else if (cnt === 2) {
      if (pair1 === 0) pair1 = r;
      else if (pair2 === 0) pair2 = r;
    }
  }

  // 2. Four of a Kind
  if (quadRank > 0) {
    let kickerRank = 0;
    for (let r = 14; r >= 2; r--) {
      if (r !== quadRank && cardsByRank[r].length >= 1) {
        kickerRank = r;
        break;
      }
    }
    const bestFive = [
      ...cardsByRank[quadRank],
      cardsByRank[kickerRank][0],
    ].map(indexToCard);
    return {
      rankScore: packScore(7, quadRank, kickerRank),
      category: 'FOUR_OF_A_KIND',
      bestFive,
      label: `Four of a Kind, ${RANK_PLURAL[quadRank]}`,
    };
  }

  // 3. Full House
  if (trips1 > 0) {
    const fullPair = trips2 > pair1 ? trips2 : pair1;
    if (fullPair > 0) {
      const bestFive = [
        ...cardsByRank[trips1].slice(0, 3),
        ...cardsByRank[fullPair].slice(0, 2),
      ].map(indexToCard);
      return {
        rankScore: packScore(6, trips1, fullPair),
        category: 'FULL_HOUSE',
        bestFive,
        label: `Full House, ${RANK_PLURAL[trips1]} full of ${RANK_PLURAL[fullPair]}`,
      };
    }
  }

  // 4. Flush
  if (flushSuit !== -1) {
    const topRanks: number[] = [];
    for (let r = 14; r >= 2 && topRanks.length < 5; r--) {
      if ((suitMasks[flushSuit] & (1 << r)) !== 0) {
        topRanks.push(r);
      }
    }
    const bestFive = topRanks.map((r) => indexToCard((r - 2) * 4 + flushSuit));
    return {
      rankScore: packScore(5, topRanks[0], topRanks[1], topRanks[2], topRanks[3], topRanks[4]),
      category: 'FLUSH',
      bestFive,
      label: `Flush, ${RANK_NAME[topRanks[0]]} High`,
    };
  }

  // 5. Straight
  const straightHigh = findStraightHigh(rankMask);
  if (straightHigh > 0) {
    const ranks =
      straightHigh === 5
        ? [5, 4, 3, 2, 14]
        : [
            straightHigh,
            straightHigh - 1,
            straightHigh - 2,
            straightHigh - 3,
            straightHigh - 4,
          ];
    const bestFive = ranks.map((r) => indexToCard(cardsByRank[r][0]));
    return {
      rankScore: packScore(4, straightHigh),
      category: 'STRAIGHT',
      bestFive,
      label: `Straight, ${RANK_NAME[straightHigh]} High`,
    };
  }

  // 6. Three of a Kind
  if (trips1 > 0) {
    const kickers: number[] = [];
    for (let r = 14; r >= 2 && kickers.length < 2; r--) {
      if (r !== trips1 && cardsByRank[r].length >= 1) {
        kickers.push(r);
      }
    }
    const bestFive = [
      ...cardsByRank[trips1],
      cardsByRank[kickers[0]][0],
      cardsByRank[kickers[1]][0],
    ].map(indexToCard);
    return {
      rankScore: packScore(3, trips1, kickers[0], kickers[1]),
      category: 'THREE_OF_A_KIND',
      bestFive,
      label: `Three of a Kind, ${RANK_PLURAL[trips1]}`,
    };
  }

  // 7. Two Pair
  if (pair1 > 0 && pair2 > 0) {
    let kickerRank = 0;
    for (let r = 14; r >= 2; r--) {
      if (r !== pair1 && r !== pair2 && cardsByRank[r].length >= 1) {
        kickerRank = r;
        break;
      }
    }
    const bestFive = [
      ...cardsByRank[pair1],
      ...cardsByRank[pair2],
      cardsByRank[kickerRank][0],
    ].map(indexToCard);
    return {
      rankScore: packScore(2, pair1, pair2, kickerRank),
      category: 'TWO_PAIR',
      bestFive,
      label: `Two Pair, ${RANK_PLURAL[pair1]} and ${RANK_PLURAL[pair2]}`,
    };
  }

  // 8. One Pair
  if (pair1 > 0) {
    const kickers: number[] = [];
    for (let r = 14; r >= 2 && kickers.length < 3; r--) {
      if (r !== pair1 && cardsByRank[r].length >= 1) {
        kickers.push(r);
      }
    }
    const bestFive = [
      ...cardsByRank[pair1],
      cardsByRank[kickers[0]][0],
      cardsByRank[kickers[1]][0],
      cardsByRank[kickers[2]][0],
    ].map(indexToCard);
    return {
      rankScore: packScore(1, pair1, kickers[0], kickers[1], kickers[2]),
      category: 'ONE_PAIR',
      bestFive,
      label: `One Pair of ${RANK_PLURAL[pair1]}`,
    };
  }

  // 9. High Card
  const topRanks: number[] = [];
  for (let r = 14; r >= 2 && topRanks.length < 5; r--) {
    if (cardsByRank[r].length >= 1) {
      topRanks.push(r);
    }
  }
  const bestFive = topRanks.map((r) => indexToCard(cardsByRank[r][0]));
  return {
    rankScore: packScore(0, topRanks[0], topRanks[1], topRanks[2], topRanks[3], topRanks[4]),
    category: 'HIGH_CARD',
    bestFive,
    label: `High Card, ${RANK_NAME[topRanks[0]]}`,
  };
}

function validateAndParseCards(cards: CardCode[], expectedLength: number): number[] {
  if (cards.length !== expectedLength) {
    throw new RangeError(`Expected exactly ${expectedLength} cards, received ${cards.length}`);
  }
  const indices: number[] = [];
  let seenLow = 0;
  let seenHigh = 0;
  for (let i = 0; i < cards.length; i++) {
    const idx = cardToIndex(cards[i]);
    if (idx < 32) {
      const bit = 1 << idx;
      if ((seenLow & bit) !== 0) {
        throw new Error(`Duplicate card detected: ${cards[i]}`);
      }
      seenLow |= bit;
    } else {
      const bit = 1 << (idx - 32);
      if ((seenHigh & bit) !== 0) {
        throw new Error(`Duplicate card detected: ${cards[i]}`);
      }
      seenHigh |= bit;
    }
    indices.push(idx);
  }
  return indices;
}

export function evaluate7Cards(cards: CardCode[]): EvaluatedHand {
  const indices = validateAndParseCards(cards, 7);
  return evaluateNCardIndicesDetailed(indices);
}

export function evaluate5Cards(cards: CardCode[]): EvaluatedHand {
  const indices = validateAndParseCards(cards, 5);
  return evaluateNCardIndicesDetailed(indices);
}
