export const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'] as const;
export const SUITS = ['c', 'd', 'h', 's'] as const;

export type RankChar = (typeof RANKS)[number];
export type SuitChar = (typeof SUITS)[number];
export type CardCode = `${RankChar}${SuitChar}`;
export type MaskedCard = CardCode | 'HIDDEN';

export interface ParsedCard {
  code: CardCode;
  rank: RankChar;
  rankIndex: number;
  /** Numeric rank 2..14 (Ace = 14) */
  rankValue: number;
  suit: SuitChar;
  /** Suit index 0..3 ('c'=0, 'd'=1, 'h'=2, 's'=3) */
  suitIndex: number;
  /** Canonical card index 0..51 (rankIndex * 4 + suitIndex) */
  index: number;
}

const RANK_TO_INDEX: Record<RankChar, number> = {
  '2': 0,
  '3': 1,
  '4': 2,
  '5': 3,
  '6': 4,
  '7': 5,
  '8': 6,
  '9': 7,
  T: 8,
  J: 9,
  Q: 10,
  K: 11,
  A: 12,
};

const SUIT_TO_INDEX: Record<SuitChar, number> = {
  c: 0,
  d: 1,
  h: 2,
  s: 3,
};

const ORDERED_DECK: readonly CardCode[] = (() => {
  const deck: CardCode[] = [];
  for (const r of RANKS) {
    for (const s of SUITS) {
      deck.push(`${r}${s}`);
    }
  }
  return Object.freeze(deck);
})();

const VALID_CARD_SET = new Set<string>(ORDERED_DECK);

export function isCardCode(value: unknown): value is CardCode {
  return typeof value === 'string' && VALID_CARD_SET.has(value);
}

export function cardToIndex(card: CardCode): number {
  if (!isCardCode(card)) {
    throw new RangeError(`Invalid CardCode: ${String(card)}`);
  }
  const rank = card[0] as RankChar;
  const suit = card[1] as SuitChar;
  return RANK_TO_INDEX[rank] * 4 + SUIT_TO_INDEX[suit];
}

export function indexToCard(index: number): CardCode {
  if (!Number.isInteger(index) || index < 0 || index >= 52) {
    throw new RangeError(`Card index out of range [0..51]: ${index}`);
  }
  return ORDERED_DECK[index];
}

export function parseCard(card: CardCode): ParsedCard {
  if (!isCardCode(card)) {
    throw new RangeError(`Invalid CardCode: ${String(card)}`);
  }
  const rank = card[0] as RankChar;
  const suit = card[1] as SuitChar;
  const rankIndex = RANK_TO_INDEX[rank];
  const suitIndex = SUIT_TO_INDEX[suit];
  return {
    code: card,
    rank,
    rankIndex,
    rankValue: rankIndex + 2,
    suit,
    suitIndex,
    index: rankIndex * 4 + suitIndex,
  };
}

export function createOrderedDeck(): CardCode[] {
  return [...ORDERED_DECK];
}
