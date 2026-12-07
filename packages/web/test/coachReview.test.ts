import { describe, expect, it } from 'vitest';
import type { HandLogEntry } from '@calliope/engine';
import type { Advice } from '@calliope/bots/coach';
import { reviewHand, type Snapshot } from '../src/coach/review.js';

const advice = (kind: Advice['kind'], label: string): Advice => ({
  key: 'k',
  action: kind === 'raise' ? { type: 'raise', to: 60 } : { type: kind },
  kind,
  label,
  equity: 0.4,
  ranges: [],
  price: kind === 'check' ? null : { toCall: 20, pot: 60, needs: 0.25 },
  reason: 'Because.',
});

const act = (seat: number, action: HandLogEntry['action']): HandLogEntry => ({ kind: 'action', seat, text: '', action });
const street = (): HandLogEntry => ({ kind: 'street', seat: null, text: '' });

describe('the review after a hand', () => {
  const log: HandLogEntry[] = [
    street(),
    act(1, { type: 'raise', to: 30 }),
    act(0, { type: 'call' }), // at 2: sharp would fold
    street(),
    act(1, { type: 'bet', to: 40 }),
    act(0, { type: 'raise', to: 200 }), // at 5: sharp would raise to 120, the same move
    street(),
    act(0, { type: 'check' }), // at 7: sharp would bet
  ];
  const snaps: Snapshot[] = [
    { hand: 4, street: 0, logAt: 2, advice: advice('fold', 'fold') },
    { hand: 4, street: 1, logAt: 5, advice: advice('raise', 'raise to 120') },
    { hand: 4, street: 2, logAt: 7, advice: advice('raise', 'bet 50') },
    { hand: 3, street: 0, logAt: 0, advice: advice('fold', 'fold') },
  ];

  it('lists the spots where you and sharp made different moves, in order', () => {
    const r = reviewHand(4, snaps, log, 0);
    expect(r.advised).toBe(3);
    expect(r.spots.map((s) => [s.street, s.mine, s.sharp])).toEqual([
      ['Before the flop', 'you called', 'sharp would fold'],
      ['On the turn', 'you checked', 'sharp would bet 50'],
    ]);
  });

  it('counts a raise of another size as the same move', () => {
    const r = reviewHand(4, snaps, log, 0);
    expect(r.spots.some((s) => s.street === 'On the flop')).toBe(false);
  });

  it('reads only your own actions, after the decision came round', () => {
    // Seat 1 raised before seat 0's first decision; that is not seat 0's action.
    const r = reviewHand(4, [{ hand: 4, street: 0, logAt: 1, advice: advice('raise', 'raise to 90') }], log, 0);
    expect(r.spots[0]!.mine).toBe('you called');
  });

  it('says nothing about a decision the coach did not see', () => {
    expect(reviewHand(5, snaps, log, 0)).toEqual({ hand: 5, advised: 0, spots: [] });
  });
});
