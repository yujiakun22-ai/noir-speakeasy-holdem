import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  type CardCode,
  RANKS,
  SUITS,
  cardToIndex,
  createOrderedDeck,
  evaluate5Cards,
  evaluate7CardIndicesFast,
  evaluate7Cards,
  indexToCard,
  isCardCode,
  parseCard,
} from '../src/index.ts';

describe('cards encoding and deck helpers', () => {
  it('creates an ordered 52-card deck with invertible index mappings', () => {
    const deck = createOrderedDeck();
    assert.equal(deck.length, 52);
    assert.equal(new Set(deck).size, 52);
    assert.equal(RANKS.length, 13);
    assert.equal(SUITS.length, 4);

    for (let i = 0; i < 52; i++) {
      const code = deck[i];
      assert.equal(isCardCode(code), true);
      assert.equal(cardToIndex(code), i);
      assert.equal(indexToCard(i), code);
      const parsed = parseCard(code);
      assert.equal(parsed.index, i);
      assert.equal(parsed.code, code);
    }

    assert.equal(parseCard('2c').rankValue, 2);
    assert.equal(parseCard('As').rankValue, 14);
    assert.equal(isCardCode('HIDDEN'), false);
    assert.equal(isCardCode('10s'), false);
    assert.throws(() => indexToCard(-1));
    assert.throws(() => indexToCard(52));
    assert.throws(() => cardToIndex('Xz' as CardCode));
  });
});

describe('7-card Holdem evaluator', () => {
  it('orders all 10 hand categories strictly monotonically', () => {
    const highCard = evaluate7Cards(['As', 'Kd', 'Jc', '9h', '7s', '4d', '2c']);
    const onePair = evaluate7Cards(['2s', '2d', 'Ac', 'Kh', 'Qs', '9d', '4c']);
    const twoPair = evaluate7Cards(['3s', '3d', '2c', '2h', 'As', 'Kd', 'Qc']);
    const trips = evaluate7Cards(['4s', '4d', '4c', 'Ah', 'Ks', '9d', '2c']);
    const wheelStraight = evaluate7Cards(['As', '2d', '3c', '4h', '5s', 'Kd', 'Jc']);
    const sixHighStraight = evaluate7Cards(['2s', '3d', '4c', '5h', '6s', 'Ad', 'Kc']);
    const flush = evaluate7Cards(['As', 'Js', '9s', '6s', '3s', 'Kd', 'Qc']);
    const fullHouse = evaluate7Cards(['5s', '5d', '5c', '2h', '2s', 'Ad', 'Kc']);
    const quads = evaluate7Cards(['2s', '2d', '2c', '2h', 'As', 'Kd', 'Qc']);
    const steelWheel = evaluate7Cards(['As', '2s', '3s', '4s', '5s', 'Kd', 'Qc']);
    const straightFlush = evaluate7Cards(['9h', '8h', '7h', '6h', '5h', 'As', 'Ad']);
    const royalFlush = evaluate7Cards(['As', 'Ks', 'Qs', 'Js', 'Ts', '2d', '3c']);

    assert.equal(highCard.category, 'HIGH_CARD');
    assert.equal(onePair.category, 'ONE_PAIR');
    assert.equal(twoPair.category, 'TWO_PAIR');
    assert.equal(trips.category, 'THREE_OF_A_KIND');
    assert.equal(wheelStraight.category, 'STRAIGHT');
    assert.equal(flush.category, 'FLUSH');
    assert.equal(fullHouse.category, 'FULL_HOUSE');
    assert.equal(quads.category, 'FOUR_OF_A_KIND');
    assert.equal(steelWheel.category, 'STRAIGHT_FLUSH');
    assert.equal(royalFlush.category, 'ROYAL_FLUSH');

    const chain = [
      highCard,
      onePair,
      twoPair,
      trips,
      wheelStraight,
      sixHighStraight,
      flush,
      fullHouse,
      quads,
      steelWheel,
      straightFlush,
      royalFlush,
    ];

    for (let i = 1; i < chain.length; i++) {
      assert.ok(
        chain[i].rankScore > chain[i - 1].rankScore,
        `Expected ${chain[i].label} (${chain[i].rankScore}) > ${chain[i - 1].label} (${chain[i - 1].rankScore})`
      );
    }
  });

  it('handles 3-pair kicker, double-trips full house, and 7-card flush top-5 kickers accurately', () => {
    // 3 pairs: AA KK QQ 2 -> kicker must be Q (12), beating AA KK J 9 8
    const threePairsWithQueen = evaluate7Cards(['As', 'Ad', 'Kc', 'Kh', 'Qs', 'Qd', '2c']);
    const twoPairsWithJack = evaluate7Cards(['Ah', 'Ac', 'Ks', 'Kd', 'Jc', '9h', '8s']);
    assert.equal(threePairsWithQueen.category, 'TWO_PAIR');
    assert.ok(threePairsWithQueen.rankScore > twoPairsWithJack.rankScore);

    // Double trips: AAA KKK 2 -> Aces full of Kings, beating AAA QQQ K
    const acesFullOfKings = evaluate7Cards(['As', 'Ad', 'Ac', 'Kh', 'Ks', 'Kd', '2c']);
    const acesFullOfQueens = evaluate7Cards(['Ah', 'Ad', 'Ac', 'Qh', 'Qs', 'Qd', 'Kc']);
    assert.equal(acesFullOfKings.category, 'FULL_HOUSE');
    assert.equal(acesFullOfKings.label, 'Full House, Aces full of Kings');
    assert.ok(acesFullOfKings.rankScore > acesFullOfQueens.rankScore);

    // 6/7 suited cards: 6th suited card must NOT break a 5-card flush tie
    const flushWithSixSpadesA = evaluate7Cards(['As', 'Ks', 'Qs', 'Js', '9s', '4s', '2d']);
    const flushWithSixSpadesB = evaluate7Cards(['As', 'Ks', 'Qs', 'Js', '9s', '3s', '2c']);
    assert.equal(flushWithSixSpadesA.rankScore, flushWithSixSpadesB.rankScore);
  });

  it('matches evaluate7CardIndicesFast and evaluate5Cards(bestFive) across 2,000 random deals', () => {
    const deck = createOrderedDeck();
    let seed = 0x12345678;
    const nextRand = () => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return seed >>> 0;
    };

    for (let trial = 0; trial < 2000; trial++) {
      for (let i = 0; i < 7; i++) {
        const j = i + (nextRand() % (52 - i));
        const tmp = deck[i];
        deck[i] = deck[j];
        deck[j] = tmp;
      }
      const hand = deck.slice(0, 7);
      const detailed = evaluate7Cards(hand);
      const fastScore = evaluate7CardIndicesFast(
        cardToIndex(hand[0]),
        cardToIndex(hand[1]),
        cardToIndex(hand[2]),
        cardToIndex(hand[3]),
        cardToIndex(hand[4]),
        cardToIndex(hand[5]),
        cardToIndex(hand[6])
      );
      assert.equal(fastScore, detailed.rankScore);
      assert.equal(detailed.bestFive.length, 5);
      const bestFiveEval = evaluate5Cards(detailed.bestFive);
      assert.equal(bestFiveEval.rankScore, detailed.rankScore);
    }

    assert.throws(() => evaluate7Cards(['As', 'As', 'Kd', 'Qc', 'Jh', 'Ts', '9d']));
    assert.throws(() => evaluate7Cards(['As', 'Kd', 'Qc', 'Jh', 'Ts', '9d']));
  });
});
