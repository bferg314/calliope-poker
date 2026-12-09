/**
 * Bet sizing for the bet slip: the presets, the amount's steps, and what an
 * amount does to the player's stack. Pure, so it is tested on its own
 * (test/betSizing.test.ts) and the slip only draws it.
 *
 * Amounts are "to" totals for the street, as the engine's LegalActions has them.
 */
import type { LegalActions } from '@calliope/engine';

export interface BetSpot {
  kind: 'bet' | 'raise';
  min: number;
  max: number;
  /** One step of the amount: the big blind, or the small bet in ante games. */
  step: number;
  /** Everything in the pot, this street's bets included. */
  potTotal: number;
  toCall: number;
  /** The highest bet on this street, which a raise is made over. */
  currentBet: number;
  /** The player's own bet on this street so far. */
  streetBet: number;
  /** The player's chips behind, not counting their street bet. */
  stack: number;
  betting: 'no-limit' | 'pot-limit' | 'fixed-limit';
  family: 'community' | 'stud' | 'draw' | 'other';
  forcedBets: 'blinds' | 'antes-bringin';
  streetIndex: number;
}

/** What the table says about the player's spot, beyond what LegalActions holds. */
export interface SpotContext {
  currentBet: number;
  streetBet: number;
  stack: number;
  betting: BetSpot['betting'];
  family: BetSpot['family'];
  forcedBets: BetSpot['forcedBets'];
  streetIndex: number;
}

export function spotFrom(legal: LegalActions, ctx: SpotContext): BetSpot | null {
  const r = legal.raise;
  if (!r || r.fixed) return null;
  return { kind: r.kind, min: r.min, max: r.max, step: Math.max(1, legal.step), potTotal: legal.potTotal, toCall: legal.toCall, ...ctx };
}

export interface Preset {
  id: string;
  label: string;
  amount: number;
}

export const isLegal = (s: BetSpot, n: number): boolean => Number.isInteger(n) && n >= s.min && n <= s.max;
export const clampTo = (s: BetSpot, n: number): number => Math.max(s.min, Math.min(s.max, Math.round(n)));

/** The whole stack goes in: only then is it "all in". A pot-limit cap can leave chips behind. */
export const isAllIn = (s: BetSpot, to: number): boolean => to === s.streetBet + s.stack;
export const putsIn = (s: BetSpot, to: number): number => to - s.streetBet;
export const leaves = (s: BetSpot, to: number): number => s.stack - putsIn(s, to);

/** Facing a stud bring-in, the smallest raise completes it to the small bet. */
export function minLabel(s: BetSpot): string {
  return s.forcedBets === 'antes-bringin' && s.streetIndex === 0 && s.currentBet > 0 && s.currentBet < s.step ? 'Complete' : 'Min';
}

export function maxLabel(s: BetSpot): string {
  if (isAllIn(s, s.max)) return 'All in';
  return s.betting === 'pot-limit' ? 'Pot' : 'Max';
}

/** A raise to `fraction` of the pot: call first, then that share of the pot after the call. */
export function potTo(s: BetSpot, fraction: number): number {
  return s.currentBet + Math.round(fraction * (s.potTotal + s.toCall));
}

/**
 * The sizes between Min and Max worth a button, by the game and street:
 * before the flop in a blind game, multiples of the big blind while nobody has
 * raised, and three times the raise once someone has; everywhere else, shares
 * of the pot. A size the legal range would clamp is dropped rather than shown
 * under a name it no longer means, as is one that repeats Min, Max or another.
 */
export function presets(s: BetSpot): Preset[] {
  let out: Preset[];
  if (s.family === 'community' && s.forcedBets === 'blinds' && s.streetIndex === 0) {
    out = s.currentBet <= s.step
      ? [
        { id: 'bb2.5', label: '2½ BB', amount: Math.round(2.5 * s.step) },
        { id: 'bb3', label: '3 BB', amount: 3 * s.step },
        { id: 'bb4', label: '4 BB', amount: 4 * s.step },
      ]
      : [
        { id: 'x3', label: '3×', amount: 3 * s.currentBet },
        { id: 'pot', label: 'Pot', amount: potTo(s, 1) },
      ];
  } else {
    out = [
      { id: 'third', label: '⅓ pot', amount: potTo(s, 1 / 3) },
      { id: 'half', label: '½ pot', amount: potTo(s, 1 / 2) },
      { id: 'threeq', label: '¾ pot', amount: potTo(s, 3 / 4) },
      { id: 'pot', label: 'Pot', amount: potTo(s, 1) },
    ];
  }
  const seen = new Set([s.min, s.max]);
  return out.filter((p) => {
    if (p.amount <= s.min || p.amount >= s.max || seen.has(p.amount)) return false;
    seen.add(p.amount);
    return true;
  });
}

/**
 * One step up or down (a big blind), or several. From an amount that is not
 * legal, it starts from the nearest legal one; it never passes Min or Max,
 * so Max is always reachable even off the step grid.
 */
export function nudge(s: BetSpot, from: number, steps: number): number {
  const base = Number.isFinite(from) ? clampTo(s, from) : s.min;
  return clampTo(s, base + steps * s.step);
}

/** The slider's stops: Min, then one step at a time, and a last stop at Max. */
export function stopCount(s: BetSpot): number {
  return Math.ceil((s.max - s.min) / s.step) + 1;
}

export function stopAmount(s: BetSpot, i: number): number {
  return Math.min(s.max, s.min + i * s.step);
}

/** The stop nearest an amount, for the slider's thumb. */
export function stopIndex(s: BetSpot, amount: number): number {
  if (!Number.isFinite(amount)) return 0;
  const last = stopCount(s) - 1;
  if (amount >= s.max) return last;
  return Math.max(0, Math.min(last, Math.round((amount - s.min) / s.step)));
}
