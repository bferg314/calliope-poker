import { describe, expect, it } from 'vitest';
import { createTable, fullDeck, getVariant, legalActions, reduce, type Action, type TableConfig, type TableState } from '@calliope/engine';
import {
  isAllIn, leaves, maxLabel, minLabel, nudge, potTo, presets, putsIn, spotFrom, stopAmount, stopCount, stopIndex, type BetSpot,
} from '../src/betSizing.js';

/** A table with players in seats 0.., one hand started, and a way to act. */
function table(stacks: number[], config: Partial<TableConfig> = {}) {
  let state: TableState = createTable(config);
  stacks.forEach((stack, i) => {
    state = reduce(state, { type: 'sit', seat: i, player: { id: `p${i}`, name: `P${i}`, kind: 'human' }, stack }).state;
  });
  state = reduce(state, { type: 'start-hand', deck: fullDeck() }).state;
  return {
    get state() { return state; },
    actor: () => state.hand!.round.actor!,
    act(action: Action) { state = reduce(state, { type: 'action', seat: state.hand!.round.actor!, action }).state; },
  };
}

/** The spot as the slip sees it, for whoever is to act. */
function spotOf(state: TableState): BetSpot {
  const seat = state.hand!.round.actor!;
  const h = state.hand!;
  const v = getVariant(h.variantId);
  return spotFrom(legalActions(state, seat)!, {
    currentBet: h.round.currentBet,
    streetBet: h.players[seat]!.streetBet,
    stack: state.seats[seat]!.stack,
    betting: h.betting,
    family: v.family,
    forcedBets: v.forcedBets,
    streetIndex: h.streetIndex,
  })!;
}

const spot = (over: Partial<BetSpot>): BetSpot => ({
  kind: 'raise', min: 200, max: 1000, step: 10, potTotal: 300, toCall: 100, currentBet: 100, streetBet: 0, stack: 1000,
  betting: 'no-limit', family: 'community', forcedBets: 'blinds', streetIndex: 1, ...over,
});

const amounts = (s: BetSpot): Record<string, number> => Object.fromEntries(presets(s).map((p) => [p.label, p.amount]));

describe('the bet slip\'s presets', () => {
  it('opens with multiples of the big blind before the flop', () => {
    const t = table([1000, 1000, 1000, 1000]);
    const s = spotOf(t.state);
    expect(s.min).toBe(20);
    expect(amounts(s)).toEqual({ '2½ BB': 25, '3 BB': 30, '4 BB': 40 });
    expect(maxLabel(s)).toBe('All in');
  });

  it('prices the pot from the real bet when facing a raise, for a player who has not posted', () => {
    const t = table([1000, 1000, 1000, 1000]);
    t.act({ type: 'raise', to: 30 });
    const s = spotOf(t.state);
    // Blinds 5/10, raised to 30: the pot is 45, the call 30, so the pot is 30 + 75.
    expect(s.streetBet).toBe(0);
    expect(s.min).toBe(50);
    expect(amounts(s)).toEqual({ '3×': 90, Pot: 105 });
  });

  it('counts what a blind has already posted', () => {
    const t = table([1000, 1000, 1000, 1000]);
    t.act({ type: 'raise', to: 30 });
    t.act({ type: 'fold' });
    const s = spotOf(t.state); // the small blind, 5 in, 25 to call
    expect(s.streetBet).toBe(5);
    expect(potTo(s, 1)).toBe(30 + 45 + 25);
    expect(putsIn(s, 100)).toBe(95);
    expect(leaves(s, 100)).toBe(s.stack - 95);
  });

  it('uses shares of the pot after the flop: a 100 bet into 200', () => {
    expect(amounts(spot({}))).toEqual({ '⅓ pot': 233, '½ pot': 300, '¾ pot': 400, Pot: 500 });
  });

  it('drops a size the range would clamp, and one that repeats Min', () => {
    // A bet into a pot of 30: a third and a half of it are under the minimum of 10... and Pot is over Max.
    const s = spot({ kind: 'bet', currentBet: 0, toCall: 0, potTotal: 30, min: 10, max: 25 });
    expect(amounts(s)).toEqual({ '½ pot': 15, '¾ pot': 23 });
  });

  it('calls a pot-limit cap Pot, not all in, and drops the Pot preset that equals it', () => {
    const t = table([1000, 1000, 1000], { variantMode: { kind: 'locked', variantId: 'omaha' } });
    const s = spotOf(t.state);
    expect(s.betting).toBe('pot-limit');
    expect(s.max).toBe(35);
    expect(potTo(s, 1)).toBe(35);
    expect(presets(s).some((p) => p.label === 'Pot')).toBe(false);
    expect(maxLabel(s)).toBe('Pot');
    expect(isAllIn(s, s.max)).toBe(false);
  });

  it('tells a pot-capped single size from a short stack\'s shove', () => {
    const capped = spot({ min: 40, max: 40, stack: 500, betting: 'pot-limit' });
    expect(isAllIn(capped, 40)).toBe(false);
    expect(maxLabel(capped)).toBe('Pot');
    // Give the small blind 15 chips: once the others call, it has 5 in and 10 behind.
    const sb = table([1000, 1000, 1000, 1000]).state.hand!.players.findIndex((p) => p?.streetBet === 5);
    const t = table([0, 1, 2, 3].map((i) => (i === sb ? 15 : 1000)));
    while (t.actor() !== sb) t.act({ type: 'call' });
    const s = spotOf(t.state);
    expect(s.min).toBe(s.max);
    expect(isAllIn(s, s.max)).toBe(true);
    expect(maxLabel(s)).toBe('All in');
  });

  it('calls the smallest raise over a stud bring-in Complete', () => {
    expect(minLabel(spot({ forcedBets: 'antes-bringin', family: 'stud', streetIndex: 0, currentBet: 5, step: 10 }))).toBe('Complete');
    expect(minLabel(spot({ forcedBets: 'antes-bringin', family: 'stud', streetIndex: 0, currentBet: 10, step: 10 }))).toBe('Min');
    expect(minLabel(spot({}))).toBe('Min');
  });

  it('uses shares of the pot in stud and draw games', () => {
    const s = spot({ family: 'draw', streetIndex: 0 });
    expect(Object.keys(amounts(s))).toEqual(['⅓ pot', '½ pot', '¾ pot', 'Pot']);
  });
});

describe('stepping the amount', () => {
  const s = spot({ min: 20, max: 995, step: 10 });

  it('moves a big blind at a time and stops at Min and Max, even off the grid', () => {
    expect(nudge(s, 20, 1)).toBe(30);
    expect(nudge(s, 990, 1)).toBe(995);
    expect(nudge(s, 995, -1)).toBe(985);
    expect(nudge(s, 25, -1)).toBe(20);
    expect(nudge(s, 20, -10)).toBe(20);
  });

  it('starts from the nearest legal amount when the draft is not one', () => {
    expect(nudge(s, Number.NaN, 1)).toBe(30);
    expect(nudge(s, 5000, -1)).toBe(985);
    expect(nudge(s, 3, 1)).toBe(30);
  });

  it('gives the slider a last stop at Max', () => {
    expect(stopCount(s)).toBe(99);
    expect(stopAmount(s, 0)).toBe(20);
    expect(stopAmount(s, 97)).toBe(990);
    expect(stopAmount(s, 98)).toBe(995);
    expect(stopIndex(s, 995)).toBe(98);
    expect(stopIndex(s, 37)).toBe(2);
    expect(stopIndex(s, Number.NaN)).toBe(0);
  });
});
