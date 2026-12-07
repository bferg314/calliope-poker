import { describe, expect, it } from 'vitest';
import {
  betInput, createTable, legalActions, mulberry32, reduce, seededDeck, type BetInput, type TableConfig, type TableState,
} from '@calliope/engine';
import { actionKind, coach, COACH_STYLE, decideBet, getBot, sharpDecide } from '../src/index.js';
import { equity } from '../src/sharp/equity.js';
import { readInput } from '../src/sharp/read.js';
import { at, floatRng, rangeFor, SHARP_TRIALS } from '../src/sharp/sharp.js';

const rngOf = (seed: number) => {
  const r = mulberry32(seed);
  return () => r(1_000_000) / 1_000_000;
};

function table(players: number, deckSeed: number, config: Partial<TableConfig> = {}, stack = 1000): TableState {
  let s = createTable({ maxSeats: Math.max(players, 2), variantMode: { kind: 'locked', variantId: 'holdem' }, betting: 'no-limit', blinds: { small: 5, big: 10 }, ...config });
  for (let i = 0; i < players; i++) s = reduce(s, { type: 'sit', seat: i, player: { id: `b${i}`, name: `B${i}`, kind: 'bot' }, stack }).state;
  return reduce(s, { type: 'start-hand', deck: seededDeck(deckSeed) }).state;
}

/**
 * Many decisions from real hands: bots of mixed styles play them out, and
 * every betting decision seat 0 faces is collected on the way.
 */
function spots(count: number, config: Partial<TableConfig> = {}): BetInput[] {
  const out: BetInput[] = [];
  const styles = ['classic:loose', 'classic:aggressive', 'classic:station', 'sharp:loose', 'sharp:aggressive', 'classic:tight'];
  for (let deal = 1; out.length < count && deal < 2000; deal++) {
    const players = 2 + (deal % 5);
    const stack = deal % 7 === 0 ? 100 : 1000;
    let s = table(players, deal, config, stack);
    const rng = rngOf(deal);
    for (let steps = 0; steps < 200 && s.hand && s.hand.stage === 'betting'; steps++) {
      const seat = s.hand.round.actor!;
      const input = betInput(s, seat)!;
      if (seat === 0) out.push(structuredClone(input));
      const bot = getBot(seat === 0 ? 'classic:loose' : styles[seat % styles.length]!);
      s = reduce(s, { type: 'action', seat, action: decideBet(bot, input, rng).value }).state;
    }
  }
  return out;
}

const SPOTS = spots(160);

describe('the coach', () => {
  it('says what sharp would do, exactly', () => {
    SPOTS.forEach((input, i) => {
      const advice = coach(input, `k${i}`, 1000 + i);
      expect(advice.action).toEqual(sharpDecide(input, COACH_STYLE, () => (1000 + i) / 4294967296));
      expect(advice.key).toBe(`k${i}`);
      // And it is a legal action for the decision.
      const legal = legalActions(input.table, input.seat)!;
      if (advice.kind === 'check') expect(legal.canCheck).toBe(true);
      if (advice.kind === 'fold') expect(legal.canCheck).toBe(false);
      if (advice.kind === 'raise') expect(legal.raise).not.toBeNull();
    });
  });

  it('shows the very equity sharp weighed, when sharp weighed one', () => {
    let weighed = 0;
    SPOTS.forEach((input, i) => {
      const r = readInput(input);
      if (r.street === 0) return;
      weighed++;
      const seed = 77 + i;
      const own = equity({ hole: r.hole, board: r.board, ranges: r.opponents.map((o) => rangeFor(o, r.street)), trials: at(SHARP_TRIALS, r.opponents.length) }, floatRng(seed));
      expect(coach(input, 'k', seed).equity).toBe(own);
    });
    expect(weighed).toBeGreaterThan(20);
  });

  it('gives a reason that agrees with the action', () => {
    const kinds = new Set<string>();
    SPOTS.forEach((input, i) => {
      const a = coach(input, 'k', 5000 + i);
      kinds.add(a.kind);
      expect(a.reason.length).toBeGreaterThan(10);
      if (a.kind === 'call') expect(a.reason).toMatch(/covers|price of the blind/);
      if (a.kind === 'fold') expect(a.reason).toMatch(/short of|only in the top|in the bottom/);
      if (a.price === null) expect(input.legal.canCheck).toBe(true);
      else expect(a.price.needs).toBeCloseTo(input.legal.callAmount / (input.legal.potTotal + input.legal.callAmount));
      // Every opponent still in is named with a range, preflop raisers' callers aside.
      expect(a.ranges.length).toBeGreaterThan(0);
      for (const r of a.ranges) expect(r.text).toMatch(/top \d+%|any two cards/);
      // A hand from the lower half is placed from the bottom, never "the top 99%".
      expect(a.reason).not.toMatch(/[Yy]ours is (only )?in the top (5[1-9]|[6-9]\d|100)%/);
    });
    expect([...kinds].sort()).toEqual(['call', 'check', 'fold', 'raise']);
  });

  it('makes no claim about chips won or lost', () => {
    SPOTS.forEach((input, i) => {
      const a = coach(input, 'k', 9000 + i);
      const words = `${a.label} ${a.reason} ${a.ranges.map((r) => r.text).join(' ')}`;
      expect(words).not.toMatch(/\b(lose|lost|losing|EV|expected value|value lost|chips? (won|lost))\b/i);
    });
  });

  it('gives the same advice for the same decision and seed', () => {
    const input = SPOTS[10]!;
    expect(coach(input, 'a', 42)).toEqual(coach(structuredClone(input), 'a', 42));
  });

  it('reads fixed limit too', () => {
    for (const [i, input] of spots(30, { betting: 'fixed-limit' }).entries()) {
      expect(coach(input, 'k', i).action).toEqual(sharpDecide(input, COACH_STYLE, () => i / 4294967296));
    }
  });

  it('declines a game it does not know', () => {
    const s = table(3, 1, { variantMode: { kind: 'locked', variantId: 'omaha' } });
    expect(() => coach(betInput(s, s.hand!.round.actor!)!, 'k', 1)).toThrow(/hold'em/);
    const w = table(3, 1, { wild: { kind: 'deuces' } });
    expect(() => coach(betInput(w, w.hand!.round.actor!)!, 'k', 1)).toThrow(/hold'em/);
  });

  it('treats a bet and a raise as the same move, whatever the size', () => {
    expect(actionKind({ type: 'bet', to: 20 })).toBe(actionKind({ type: 'raise', to: 400 }));
    expect(actionKind({ type: 'check' })).not.toBe(actionKind({ type: 'call' }));
  });
});
