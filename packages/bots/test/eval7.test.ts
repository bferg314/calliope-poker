import { describe, expect, it } from 'vitest';
import { bestHand, fullDeck, mulberry32, shuffle } from '@calliope/engine';
import { cardId, cardName, evaluate } from '../src/sharp/eval7.js';

const value = (cards: string[]): number => evaluate(cards.map(cardId));

describe('the fast evaluator', () => {
  it('names every card back as it read it', () => {
    for (const c of fullDeck(0)) expect(cardName(cardId(c))).toBe(c);
    expect(() => cardId('*1')).toThrow();
  });

  it('agrees with bestHand on a large random sample of five, six and seven cards', () => {
    const r = mulberry32(2026);
    for (let i = 0; i < 60_000; i++) {
      const cards = shuffle(fullDeck(0), r).slice(0, 5 + (i % 3));
      expect(value(cards), cards.join(' ')).toBe(bestHand(cards).value);
    }
  });

  it('agrees with bestHand on the awkward hands', () => {
    const cases = [
      'As 2d 3c 4h 5s 9d Kc', // the wheel
      'Ah 2h 3h 4h 5h 6h Kd', // a six-high straight flush over the steel wheel
      'Ah Kh Qh Jh Th 9h 8h', // royal flush among seven of a suit
      'Ks Kd 7c 7h 4s 4d 2c', // three pairs: the third is not the kicker when a higher card is out
      'Ks Kd 7c 7h 4s 4d Ac', // three pairs with an ace kicker
      'Ks Kd 7c 7h 9s 9d 2c', // three pairs, the middle one the kicker
      'Qs Qd Qc 9h 9s 9d 2c', // two sets make a full house
      'Qs Qd Qc Qh 9s 9d 9c', // quads over a set
      'Qs Qd Qc Qh 2s 3d Ac', // quads with an ace kicker
      '9h Th Jh Qh 2h Kd Ac', // a flush beats the straight beside it
      '5c 5d 5h 6s 7s 8s 9s', // a straight beats the set
      'Ac Ad Kh Kc 3s 3d 3h', // full house, threes full of aces
      '2c 5d 9h Js Kd', // five-card high card
    ];
    for (const c of cases) {
      const cards = c.split(' ');
      expect(value(cards), c).toBe(bestHand(cards).value);
    }
  });

  it('ranks hands in the right order', () => {
    expect(value('Ah Ad 2c 7s 9d Jh 3c'.split(' '))).toBeGreaterThan(value('Kh Kd 2c 7s 9d Jh 3c'.split(' ')));
    expect(value('As 2d 3c 4h 5s 9d Kc'.split(' '))).toBeLessThan(value('6s 2d 3c 4h 5s 9d Kc'.split(' ')));
  });
});
