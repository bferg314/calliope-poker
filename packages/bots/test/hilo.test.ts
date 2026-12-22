import { describe, expect, it } from 'vitest';
import {
  bestHandOmaha, betInput, createTable, getVariant, listVariants, reduce, seatView, seededDeck, type Card, type TableState, type Wild,
} from '@calliope/engine';
import { estimateStrength, HI_LO, listBots, lowOdds, oneWinnerStrength, readHiLo } from '../src/index.js';

/** A hand under way with `players` in it, set to a street, a board and seat 0's cards. */
function spot(variantId: string, o: { hole: Card[]; board?: Card[]; street: number; players: number; up?: Card[][]; wild?: Wild }): TableState {
  let s = createTable({ variantMode: { kind: 'locked', variantId }, wild: o.wild ?? { kind: 'none' } });
  for (let i = 0; i < o.players; i++) s = reduce(s, { type: 'sit', seat: i, player: { id: `b${i}`, name: `B${i}`, kind: 'bot' }, stack: 1000 }).state;
  s = reduce(s, { type: 'start-hand', deck: seededDeck(5) }).state;
  const h = s.hand!;
  h.streetIndex = o.street;
  h.board = o.board ?? [];
  const stud = getVariant(variantId).family === 'stud';
  h.players[0]!.holeDown = stud ? [...o.hole.slice(0, 2), ...o.hole.slice(6)] : o.hole;
  h.players[0]!.holeUp = stud ? o.hole.slice(2, 6) : [];
  for (let i = 1; i < o.players; i++) if (o.up) h.players[i]!.holeUp = o.up[i - 1]!;
  return s;
}
const rate = (s: TableState): number => estimateStrength(seatView(s, 0), 0);
const odds = (s: TableState): ReturnType<typeof lowOdds> => lowOdds(seatView(s, 0), 0);

const [FLOP, TURN, RIVER] = [1, 2, 3];

describe('hi-lo: how likely a low is', () => {
  it('knows when nobody can have one', () => {
    const s = spot('omaha8', { hole: ['Ah', '2d', 'Kc', 'Ks'], board: ['Kh', 'Qd', 'Jc', '9s'], street: TURN, players: 4 });
    expect(odds(s)).toEqual({ any: 0, make: 0, share: 0 });
  });

  it('counts the nut low as the best there is, and only ties against it', () => {
    const board = ['3h', '5d', '8c', 'Ks', 'Kd'];
    const nut = odds(spot('omaha8', { hole: ['Ah', '2d', 'Qc', 'Js'], board, street: RIVER, players: 2 }));
    expect(nut.make).toBeCloseTo(1);
    expect(nut.share).toBeGreaterThan(0.9);
    expect(nut.share).toBeLessThan(1);
    const third = odds(spot('omaha8', { hole: ['Ah', '6d', 'Qc', 'Js'], board, street: RIVER, players: 2 }));
    expect(third.share).toBeLessThan(nut.share);
  });

  it('expects less of the same low against more players, who may hold it too', () => {
    const at = (players: number): number => odds(spot('omaha8', { hole: ['Ah', '2d', 'Qc', 'Js'], board: ['3h', '5d', '8c', 'Ks', 'Kd'], street: RIVER, players })).share;
    expect(at(6)).toBeLessThan(at(3));
    expect(at(3)).toBeLessThan(at(2));
  });

  it('marks a low down when the board pairs one of its cards', () => {
    const good = odds(spot('omaha8', { hole: ['Ah', '2d', 'Qc', 'Js'], board: ['3h', '5d', '8c', '7s'], street: TURN, players: 3 }));
    const spoiled = odds(spot('omaha8', { hole: ['Ah', '2d', 'Qc', 'Js'], board: ['3h', '5d', '8c', '2s'], street: TURN, players: 3 }));
    expect(spoiled.share).toBeLessThan(good.share * 0.7);
  });

  it('rates two-card lows before the flop as a player would', () => {
    const at = (a: Card, b: Card): number => odds(spot('omaha8', { hole: [a, b, 'Kc', 'Qs'], street: 0, players: 4 })).share;
    expect(at('Ah', '2d')).toBeGreaterThan(at('Ah', '3d'));
    expect(at('Ah', '3d')).toBeGreaterThan(at('4h', '5d'));
    expect(at('4h', '5d')).toBeGreaterThan(at('7h', '8d'));
    expect(at('9h', 'Td')).toBe(0);
  });

  it("reads the others' up cards in stud", () => {
    const hole = ['Ah', '2d', '4c', '6s', 'Kd'];
    const high = odds(spot('stud8', { hole, street: 2, players: 2, up: [['Kh', 'Qd', 'Jc']] }));
    const low = odds(spot('stud8', { hole, street: 2, players: 2, up: [['3h', '5d', '7c']] }));
    expect(high.share).toBeGreaterThan(low.share);
    expect(high.any).toBeLessThan(low.any);
  });

  it('knows a wild card fills a low', () => {
    const wild: Wild = { kind: 'jokers' };
    const s = spot('omaha8', { hole: ['Ah', '*1', 'Qc', 'Js'], board: ['3h', '5d', '8c', 'Ks', 'Kd'], street: RIVER, players: 2, wild });
    expect(odds(s).make).toBeCloseTo(1);
    expect(odds(s).share).toBeGreaterThan(0.9);
  });
});

describe('hi-lo: how a hand is rated', () => {
  it('is careful with a bare ace-two in a crowd', () => {
    const board = ['3h', '5d', '8c', 'Ks', 'Kd'];
    const bare = rate(spot('omaha8', { hole: ['Ah', '2d', 'Qc', 'Js'], board, street: RIVER, players: 5 }));
    // Worth calling with, never worth raising.
    expect(bare).toBeLessThan(0.7);
    expect(bare).toBeGreaterThan(0.2);
  });

  it('rates an ace-two with a flush draw well above a bare one', () => {
    const board = ['3h', '7h', 'Kc'];
    const both = rate(spot('omaha8', { hole: ['Ah', '2d', '9h', 'Js'], board, street: FLOP, players: 4 }));
    const bare = rate(spot('omaha8', { hole: ['As', '2d', '9c', 'Js'], board, street: FLOP, players: 4 }));
    expect(both).toBeGreaterThan(bare + 0.08);
  });

  it('plays the same high harder when no low is possible', () => {
    const hole = ['Kh', 'Kd', 'Jc', 'Ts'];
    const dry = rate(spot('omaha8', { hole, board: ['Ks', '9d', '9c', '4h', 'Qs'], street: RIVER, players: 4 }));
    const low = rate(spot('omaha8', { hole, board: ['Ks', '6d', '6c', '4h', '2s'], street: RIVER, players: 4 }));
    expect(dry).toBeGreaterThan(low);
  });

  it('raises a hand that wins both ways, and gives up on one that wins neither', () => {
    const board = ['3h', '4h', '5d', 'Kc', '9s'];
    expect(rate(spot('omaha8', { hole: ['Ah', '2h', 'Kd', 'Qc'], board, street: RIVER, players: 3 }))).toBeGreaterThan(0.7);
    expect(rate(spot('omaha8', { hole: ['Jh', 'Td', '8c', '8s'], board, street: RIVER, players: 3 }))).toBeLessThan(0.3);
  });

  it('holds an Omaha hand with a wild to exactly two hole cards', () => {
    // Four hearts in the hand and a joker on the board are no flush.
    const wild: Wild = { kind: 'jokers' };
    const hole = ['Ah', 'Kh', '9h', '4h'];
    const board = ['*1', '7c', '2s'];
    const s = spot('omaha8', { hole, board, street: FLOP, players: 2, wild });
    const made = bestHandOmaha(hole, board, (c) => c === '*1');
    expect(made.label).toMatch(/pair/i);
    expect(oneWinnerStrength(seatView(s, 0), 0)).toBeLessThan(0.6);
  });

  it('stays between 0 and 1 on every street, wild or not', () => {
    for (const variantId of ['omaha8', 'stud8']) {
      for (const wild of [{ kind: 'none' }, { kind: 'jokers' }, { kind: 'deuces' }] as Wild[]) {
        for (let d = 0; d < 10; d++) {
          let s = createTable({ variantMode: { kind: 'locked', variantId }, wild });
          for (let i = 0; i < 5; i++) s = reduce(s, { type: 'sit', seat: i, player: { id: `b${i}`, name: `B${i}`, kind: 'bot' }, stack: 1000 }).state;
          s = reduce(s, { type: 'start-hand', deck: seededDeck(300 + d) }).state;
          while (s.hand!.stage === 'betting') {
            const seat = s.hand!.round.actor!;
            const input = betInput(s, seat)!;
            const r = estimateStrength(input.table, seat);
            expect(r).toBeGreaterThanOrEqual(0);
            expect(r).toBeLessThanOrEqual(1);
            s = reduce(s, { type: 'action', seat, action: input.legal.canCheck ? { type: 'check' } : { type: 'call' } }).state;
          }
        }
      }
    }
  });

  it('is named by every split-pot game, and by no other', () => {
    for (const v of listVariants()) {
      const stud = v.family === 'stud';
      const hole = stud ? ['Ah', '2d', '4c', '6s', '7d'] : undefined;
      if (v.split) {
        const s = hole ? spot(v.id, { hole, street: 2, players: 3 }) : spot(v.id, { hole: ['Ah', '2d', '4c', '6s'], board: ['3h', '5d', '8c'], street: FLOP, players: 3 });
        const t = seatView(s, 0);
        expect(rate(s), v.id).toBe(readHiLo(t, 0, oneWinnerStrength(t, 0), HI_LO[v.id as keyof typeof HI_LO]).strength);
        expect(rate(s), v.id).not.toBe(oneWinnerStrength(t, 0));
      }
    }
  });

  it('offers no high-only bot to a table', () => {
    expect(listBots().map((b) => b.id).filter((id) => id.startsWith('high-only'))).toEqual([]);
  });
});
