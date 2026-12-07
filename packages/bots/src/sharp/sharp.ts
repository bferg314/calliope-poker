/**
 * Sharp: a stronger bot for hold'em without wild cards, at no-limit or fixed
 * limit. Preflop it plays from charts of starting hands by how many players
 * are left to act, and pushes or folds when stacks are short. Facing a raise,
 * and on every street after the flop, it weighs its equity against what each
 * opponent's actions say they hold, found by simulation, against the price
 * of the pot. Its personality shifts the charts and the margins.
 *
 * Every other decision (other games, wild cards, pot limit, draws, dealer's
 * choice) goes to the classic bot of the same personality.
 */
import type { Action, BetInput, DecisionInput, LegalActions } from '@calliope/engine';
import { BOT_PERSONALITIES, type BotPersonality } from '@calliope/shared';
import type { Bot, Random } from '../bot.js';
import { chooseVariant } from '../classic.js';
import { chooseDiscards } from '../discard.js';
import { equity, type Range } from './equity.js';
import { percentile } from './preflop.js';
import { readInput, type OpponentRead, type Read } from './read.js';

export interface SharpParams {
  /** Scales every opening and pushing range. */
  range: number;
  /** Added to the equity a call needs over the pot odds. */
  callMargin: number;
  /** Added to the equity a value bet or raise needs. */
  valueShift: number;
  /** Chance of a bet with nothing, heads-up, when checked to. */
  bluff: number;
  /** Chance of betting a draw or a middling hand when checked to. */
  semi: number;
  /** Scales the three-bet range. */
  threeBet: number;
}

export const SHARP_PERSONALITIES: Record<BotPersonality, SharpParams> = {
  tight: { range: 0.85, callMargin: 0.03, valueShift: 0.02, bluff: 0.04, semi: 0.25, threeBet: 0.9 },
  loose: { range: 1.2, callMargin: -0.01, valueShift: 0, bluff: 0.07, semi: 0.35, threeBet: 1.1 },
  aggressive: { range: 1.1, callMargin: 0.01, valueShift: -0.03, bluff: 0.12, semi: 0.5, threeBet: 1.4 },
  station: { range: 1.05, callMargin: -0.01, valueShift: 0.03, bluff: 0.02, semi: 0.15, threeBet: 0.8 },
};

/**
 * How long a sharp decision may take, measured in the harness on one core:
 * the 99th percentile and the worst. The server's worker pool allows more,
 * since a busy host is slower than a quiet one.
 */
export const SHARP_BUDGET_MS = { p99: 25, max: 100 };

/** Simulated deals per decision, by how many opponents are in the hand. */
export const SHARP_TRIALS = [0, 1000, 700, 500, 400, 400, 400, 400, 400, 400];

/** The share of hands to open with, by players left to act behind (1 is the small blind against the big). */
export const OPEN = [1, 0.75, 0.45, 0.3, 0.22, 0.17, 0.14, 0.12, 0.11, 0.1];

/** Equity to bet for value when checked to, and to raise a bet, by opponents in the hand. */
export const VALUE_BET = [0, 0.6, 0.5, 0.45, 0.42, 0.4, 0.4, 0.4, 0.4, 0.4];
export const VALUE_RAISE = [0, 0.72, 0.6, 0.55, 0.5, 0.48, 0.48, 0.48, 0.48, 0.48];

/** Stacks at or below this many big blinds play push or fold before the flop. */
export const PUSH_FOLD_BB = 13;

export const at = (table: readonly number[], i: number): number => table[Math.max(0, Math.min(table.length - 1, i))]!;

/** A fast seeded generator of uniform numbers in [0, 1), so one draw from the caller seeds a whole simulation. */
export function floatRng(seed: number): Random {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let x = t;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/** Preflop: what an opponent's actions say about their two cards. */
export function preflopRange(o: OpponentRead): Range {
  const top = o.preflopRaises.at(-1);
  if (top !== undefined) {
    // A short stack's shove is wider than a deep raise.
    const short = o.allIn && o.chips < PUSH_FOLD_BB * 2;
    const r = top === 1 ? 0.15 : top === 2 ? 0.06 : 0.03;
    return { top: short ? Math.max(r, 0.3) : r, tail: 0.08, board: null };
  }
  const call = o.preflopCalls.at(-1);
  if (call !== undefined) return { top: call === 0 ? 0.6 : call === 1 ? 0.35 : 0.15, tail: 0.2, board: null };
  return { top: 1, tail: 1, board: null };
}

/** After the flop: the preflop range, weighed again by what the opponent has done since. */
export function rangeFor(o: OpponentRead, street: number): Range {
  const r = preflopRange(o);
  if (street === 0) return r;
  // A bet on this street says the most; a raise more still.
  if (o.aggressionThisStreet >= 2) return { ...r, board: [0.05, 0.15, 0.5, 1] };
  if (o.aggressionThisStreet === 1) return { ...r, board: [0.1, 0.35, 0.85, 1] };
  if (o.postflopAggression > 0) return { ...r, board: [0.3, 0.7, 1, 1] };
  if (o.postflopCalls > 0) return { ...r, board: [0.45, 1, 1, 1] };
  return r;
}

function roundTo(x: number, step: number): number {
  return Math.max(step, Math.round(x / step) * step);
}

/** A bet or raise to `to` chips this street, kept legal; all in once it is most of the stack anyway. */
function betTo(legal: LegalActions, to: number, chips: number): Action {
  const raise = legal.raise!;
  if (raise.fixed) return { type: raise.kind, to: raise.min };
  let amount = roundTo(to, legal.step);
  if (amount >= chips * 0.45) amount = raise.max;
  return { type: raise.kind, to: Math.min(raise.max, Math.max(raise.min, amount)) };
}

/** Check if free, otherwise fold. */
function giveUp(legal: LegalActions): Action {
  return legal.canCheck ? { type: 'check' } : { type: 'fold' };
}

function currentBet(input: BetInput): number {
  return input.table.hand!.round.currentBet;
}

function preflop(input: BetInput, r: Read, p: SharpParams, rng: Random): Action {
  const { legal } = input;
  const pct = percentile(r.hole[0], r.hole[1]);
  const bb = r.bigBlind;
  const noLimit = !!legal.raise && !legal.raise.fixed;
  const behind = Math.max(1, r.behind);

  // Short stacks: all in or out.
  if (noLimit && r.effectiveBB <= PUSH_FOLD_BB && r.raisesThisStreet === 0) {
    const push = Math.min(1, 5.8 / Math.max(1, r.effectiveBB)) / Math.pow(behind, 0.75) * p.range;
    if (pct <= push) return { type: legal.raise!.kind, to: legal.raise!.max };
    return giveUp(legal);
  }

  if (r.raisesThisStreet === 0) {
    let open = at(OPEN, behind) * p.range;
    if (r.limpers > 0) open *= 0.6;
    if (legal.raise && pct <= open) return betTo(legal, bb * (2.5 + r.limpers), r.chips);
    if (legal.canCheck) return { type: 'check' };
    // Complete the small blind, or limp behind limpers, with the next band of hands.
    if (legal.toCall <= bb && pct <= Math.min(0.6, open * 1.6) && (r.limpers > 0 || behind === 1)) return { type: 'call' };
    return { type: 'fold' };
  }

  // Facing a raise: equity against those who have put chips in.
  const active = r.opponents.filter((o) => o.voluntary);
  const against = active.length > 0 ? active : r.opponents;
  const e = equity({ hole: r.hole, board: [], ranges: against.map((o) => rangeFor(o, 0)), trials: at(SHARP_TRIALS, against.length) }, rng);
  const toCall = legal.callAmount;
  const odds = toCall / (legal.potTotal + toCall);
  const allInCall = toCall >= r.chips - (input.table.hand!.players[input.seat]!.streetBet);
  // Equity is only part-realised out of position, or with chips left to play.
  const realise = allInCall ? 1 : r.inPosition ? 0.95 : 0.85;

  const reraise = (r.raisesThisStreet === 1 ? 0.06 : r.raisesThisStreet === 2 ? 0.03 : 0.02) * p.threeBet;
  if (legal.raise && pct <= reraise) {
    const size = currentBet(input) * (r.raisesThisStreet === 1 ? (r.inPosition ? 3 : 3.5) : 2.3);
    return betTo(legal, size, r.chips);
  }
  if (legal.raise && r.raisesThisStreet === 1 && against.length === 1 && pct <= 0.25 && pct > reraise && rng() < p.bluff) {
    return betTo(legal, currentBet(input) * 3, r.chips);
  }
  if (e * realise >= odds + 0.04 + p.callMargin) return { type: 'call' };
  return giveUp(legal);
}

function postflop(input: BetInput, r: Read, p: SharpParams, rng: Random): Action {
  const { legal } = input;
  const n = r.opponents.length;
  const e = equity({ hole: r.hole, board: r.board, ranges: r.opponents.map((o) => rangeFor(o, r.street)), trials: at(SHARP_TRIALS, n) }, rng);
  const pot = legal.potTotal;
  const fixed = !!legal.raise?.fixed;

  if (legal.canCheck) {
    if (legal.raise) {
      if (e >= at(VALUE_BET, n) + p.valueShift) return betTo(legal, pot * (e >= 0.85 ? 0.8 : 0.6), r.chips);
      if (r.street < 3 && n <= 2 && e >= 0.3 && rng() < p.semi) return betTo(legal, pot * 0.5, r.chips);
      if (n === 1 && rng() < p.bluff) return betTo(legal, pot * 0.5, r.chips);
    }
    return { type: 'check' };
  }

  const toCall = legal.callAmount;
  const odds = toCall / (pot + toCall);
  const raiseAt = at(VALUE_RAISE, n) + p.valueShift - (fixed ? 0.04 : 0);
  if (legal.raise && e >= raiseAt) {
    return betTo(legal, currentBet(input) + 0.8 * (pot + toCall), r.chips);
  }
  // With more streets to come at no-limit, a call costs more than its price now.
  const ahead = !fixed && r.street < 3 ? 0.03 : 0;
  if (e >= odds + 0.02 + ahead + p.callMargin) return { type: 'call' };
  return { type: 'fold' };
}

/** Whether sharp plays this decision itself: a hold'em betting decision, nothing wild, no-limit or fixed limit. */
export function sharpPlays(input: DecisionInput): boolean {
  if (input.kind !== 'bet') return false;
  const h = input.table.hand;
  if (!h || h.variantId !== 'holdem') return false;
  if (h.wild && h.wild.kind !== 'none') return false;
  return h.betting === 'no-limit' || h.betting === 'fixed-limit';
}

export function sharpDecide(input: BetInput, personality: BotPersonality, rng: Random): Action {
  const p = SHARP_PERSONALITIES[personality];
  // One number from the caller seeds the whole simulation.
  const fast = floatRng(Math.floor(rng() * 4294967296));
  const r = readInput(input);
  return r.street === 0 ? preflop(input, r, p, fast) : postflop(input, r, p, fast);
}

export function sharpBot(personality: BotPersonality): Bot {
  return {
    id: `sharp:${personality}`,
    decide: (input, rng) => sharpDecide(input, personality, rng),
    // Never called for a decision sharp passes on; there to complete the interface.
    discard: (input) => chooseDiscards(input),
    chooseVariant,
    plays: sharpPlays,
    fallback: `classic:${personality}`,
  };
}

export const SHARP_IDS = BOT_PERSONALITIES.map((p) => `sharp:${p}`);
