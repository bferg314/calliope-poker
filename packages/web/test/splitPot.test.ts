import { describe, expect, it } from 'vitest';
import { bestHandOmaha, bestLowEightOmaha, liveResults, type Card, type HandRank, type HandResult, type PotAward, type SideAward } from '@calliope/engine';
import { shortLow, winningRows, winWords } from '../src/splitPot.js';

const BOARD: Card[] = ['3h', '4h', '8d', 'Kc', '9s'];
const HOLES: Card[][] = [['Kh', 'Kd', 'Jc', 'Ts'], ['Ah', '2s', 'Qd', 'Jd'], ['Ac', '2d', 'Qh', 'Js']];
const highs = Object.fromEntries(HOLES.map((h, i) => [i, bestHandOmaha(h, BOARD)]));
const lows = Object.fromEntries(HOLES.flatMap((h, i) => { const l = bestLowEightOmaha(h, BOARD); return l ? [[i, l]] : []; })) as Record<number, HandRank>;

const side = (s: SideAward['side'], payouts: Record<number, number>): SideAward => ({ side: s, amount: Object.values(payouts).reduce((a, b) => a + b, 0), winners: Object.keys(payouts).map(Number), payouts });
function result(...pots: SideAward[][]): HandResult {
  return {
    showdown: true, winners: [], hands: highs, seconds: lows,
    pots: pots.map((sides): PotAward => {
      const payouts: Record<number, number> = {};
      for (const s of sides) for (const [seat, n] of Object.entries(s.payouts)) payouts[Number(seat)] = (payouts[Number(seat)] ?? 0) + n;
      return { amount: Object.values(payouts).reduce((a, b) => a + b, 0), eligible: [0, 1, 2], winners: Object.keys(payouts).map(Number), payouts, sides };
    }),
  } as unknown as HandResult;
}
const pots = (r: HandResult) => liveResults(r, (s) => ['Ann', 'Bob', 'Cid'][s]!);

describe('a split pot at the table', () => {
  it('says which half each seat won', () => {
    expect(winWords(pots(result([side('high', { 0: 30 }), side('low', { 1: 30 })])))).toEqual({ 0: 'high', 1: 'low' });
    expect(winWords(pots(result([side('both', { 1: 60 })])))).toEqual({ 1: 'scoop' });
    // No low: the high takes the lot.
    expect(winWords(pots(result([side('high', { 0: 60 })])))).toEqual({ 0: 'scoop' });
  });

  it('leaves the word off a mix', () => {
    expect(winWords(pots(result([side('high', { 1: 30 }), side('low', { 1: 15, 2: 15 })])))).toEqual({ 1: '', 2: 'low' });
    expect(winWords(pots(result([side('both', { 1: 30, 2: 30 })])))).toEqual({ 1: '', 2: '' });
    expect(winWords(pots(result([side('high', { 0: 30 }), side('low', { 1: 30 })], [side('high', { 0: 20 })])))).toEqual({ 0: '', 1: 'low' });
  });

  it('lays out a row for each half, with who won it', () => {
    const r = result([side('high', { 0: 30 }), side('low', { 1: 15, 2: 15 })]);
    expect(winningRows(r, pots(r)[0])).toEqual([
      { side: 'high', names: 'Ann', cards: expect.arrayContaining(['Kh', 'Kd', 'Kc']) },
      { side: 'low', names: 'Bob and Cid', cards: ['8d', '4h', '3h', '2s', 'Ah'] },
    ]);
  });

  it('gives one player two rows for two hands, and one when there is no low', () => {
    const scoop = result([side('both', { 1: 60 })]);
    expect(winningRows(scoop, pots(scoop)[0]).map((x) => [x.side, x.names])).toEqual([['high', 'Bob'], ['low', 'Bob']]);
    const none = result([side('high', { 0: 60 })]);
    expect(winningRows(none, pots(none)[0]).map((x) => x.side)).toEqual([null]);
  });

  it('gives one row when the same five cards won both', () => {
    const r = result([side('both', { 1: 60 })]);
    r.hands = { ...r.hands, 1: { ...r.hands[1]!, cards: [...lows[1]!.cards].reverse() } };
    expect(winningRows(r, pots(r)[0])).toHaveLength(1);
  });

  it('names a low by its top two cards', () => {
    expect(shortLow(lows[1]!)).toBe('8-4 low');
    expect(shortLow(bestLowEightOmaha(['Ac', '2d', 'Kh', 'Ks'], ['3h', '4h', '5d'])!)).toBe('wheel');
  });
});
