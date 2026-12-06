import { describe, expect, it } from 'vitest';
import {
  betInput, chooseInput, drawInput, fullDeck, getVariant, legalActions, listVariants, mulberry32, reduce, shuffle,
  type Card, type DecisionInput, type TableState,
} from '../src/index.js';
import { tableWith } from './helpers.js';

/** Every string anywhere in a value. */
function strings(x: unknown, out: Set<string> = new Set()): Set<string> {
  if (typeof x === 'string') out.add(x);
  else if (Array.isArray(x)) for (const v of x) strings(v, out);
  else if (x && typeof x === 'object') for (const v of Object.values(x)) strings(v, out);
  return out;
}

/**
 * The cards `seat` cannot see: the deck, the muck, other players' down cards
 * not yet shown, other players' thrown cards and, in Blind Man's Bluff, its own
 * card. Less any of those it can also see in its own hand or face up.
 */
function hiddenFrom(s: TableState, seat: number): Set<Card> {
  const h = s.hand!;
  const ownUpHidden = !!getVariant(h.variantId || 'holdem').ownUpCardsHidden;
  const hidden = new Set<Card>([...h.deck, ...h.muck]);
  const seen = new Set<Card>(h.board);
  for (const p of h.players) {
    if (!p) continue;
    if (p.seat === seat) {
      for (const c of [...p.holeDown, ...p.discarded]) seen.add(c);
      for (const c of p.holeUp) (ownUpHidden && !p.revealed ? hidden : seen).add(c);
    } else {
      for (const c of p.holeUp) seen.add(c);
      for (const c of p.holeDown) (p.revealed ? seen : hidden).add(c);
      for (const c of p.discarded) hidden.add(c);
    }
  }
  for (const c of seen) hidden.delete(c);
  return hidden;
}

/** Checks an input holds nothing its seat could not see. */
function expectSanitized(s: TableState, input: DecisionInput): void {
  const h = input.table.hand!;
  expect(h).not.toHaveProperty('deck');
  expect(h).not.toHaveProperty('muck');
  for (const p of h.players) {
    if (!p || p.seat === input.seat) continue;
    expect(p.discarded).toBeNull();
    if (!p.revealed) expect(p.holeDown.every((c) => c === null)).toBe(true);
  }
  const leaked = [...strings(input)].filter((x) => hiddenFrom(s, input.seat).has(x));
  expect(leaked).toEqual([]);
}

describe('decision inputs', () => {
  it('give the seat its own cards and the same legal actions as the full table', () => {
    const t = tableWith(['A', 'B', 'C']).apply({ type: 'start-hand', deck: shuffle(fullDeck(), mulberry32(4)) });
    const seat = t.actor()!;
    const input = betInput(t.state, seat)!;
    expect(input.legal).toEqual(legalActions(t.state, seat));
    expect(input.table.hand!.players[seat]!.holeDown).toEqual(t.state.hand!.players[seat]!.holeDown);
    expect(betInput(t.state, (seat + 1) % 3)).toBeNull();
    expect(drawInput(t.state, seat)).toBeNull();
  });

  it('give the draw its bounds and how many draws follow', () => {
    const t = tableWith(['A', 'B'], 1000, { variantMode: { kind: 'locked', variantId: 'draw27' } })
      .apply({ type: 'start-hand', deck: shuffle(fullDeck(), mulberry32(2)) });
    while (t.state.hand!.stage === 'betting') t.act(t.actor()!, legalActions(t.state, t.actor()!)!.canCheck ? { type: 'check' } : { type: 'call' });
    const input = drawInput(t.state, t.actor()!)!;
    expect(input.draw).toEqual({ min: 0, max: 5, replace: true });
    expect(input.drawsAfter).toBe(2);
  });

  it('list the games a dealer may choose', () => {
    const t = tableWith(['A', 'B'], 1000, { variantMode: { kind: 'dealers-choice', allowed: ['holdem', 'razz'] } })
      .apply({ type: 'start-hand', deck: fullDeck() });
    const seat = t.state.hand!.chooser!;
    expect(chooseInput(t.state, seat)!.allowed).toEqual(['holdem', 'razz']);
    expect(chooseInput(t.state, seat, ['omaha'])!.allowed).toEqual(['omaha']);
  });

  // Every game, long enough to draw, reshuffle the muck and reach showdowns, checking every input on the way.
  for (const v of listVariants()) {
    it(`never show a seat what it cannot see in ${v.id}`, () => {
      const rng = mulberry32(11);
      const t = tableWith(['A', 'B', 'C', 'D', 'E', 'F'].slice(0, Math.min(6, v.players.max)), 400, {
        variantMode: { kind: 'locked', variantId: v.id }, ante: 1, wild: { kind: 'jokers' },
      });
      let checked = 0;
      for (let hand = 0; hand < 12; hand++) {
        for (let i = 0; i < t.state.seats.length; i++) if (t.state.seats[i]?.stack === 0) t.apply({ type: 'add-chips', seat: i, amount: 400 });
        t.apply({ type: 'start-hand', deck: shuffle(fullDeck(2), rng) });
        while (t.state.hand!.stage === 'betting' || t.state.hand!.stage === 'discarding') {
          const seat = t.actor()!;
          if (t.state.hand!.stage === 'discarding') {
            const input = drawInput(t.state, seat)!;
            expectSanitized(t.state, input);
            const own = t.state.hand!.players[seat]!.holeDown;
            const n = input.draw.min + rng(input.draw.max - input.draw.min + 1);
            t.apply({ type: 'discard', seat, cards: own.slice(0, n) });
          } else {
            const input = betInput(t.state, seat)!;
            expectSanitized(t.state, input);
            // Mostly calls, so hands reach the later streets and the draws run deep.
            const r = rng(10);
            const raise = input.legal.raise;
            t.act(seat, r === 0 ? { type: 'fold' } : r === 1 && raise ? { type: raise.kind, to: raise.min } : input.legal.canCheck ? { type: 'check' } : { type: 'call' });
          }
          checked++;
        }
        t.apply({ type: 'finish-hand' });
      }
      expect(checked).toBeGreaterThan(20);
    });
  }

  it('never show a seat what it cannot see when dealer picks', () => {
    const t = tableWith(['A', 'B', 'C'], 400, { variantMode: { kind: 'dealers-choice', allowed: ['holdem', 'draw5'] } });
    t.apply({ type: 'start-hand', deck: shuffle(fullDeck(2), mulberry32(3)) });
    const input = chooseInput(t.state, t.state.hand!.chooser!)!;
    expect(input.table.hand).not.toHaveProperty('deck');
    expect([...strings(input)].filter((x) => hiddenFrom(t.state, input.seat).has(x))).toEqual([]);
    expect(reduce(t.state, { type: 'choose-variant', seat: input.seat, variantId: 'draw5' }).state.hand!.stage).toBe('betting');
  });
});
