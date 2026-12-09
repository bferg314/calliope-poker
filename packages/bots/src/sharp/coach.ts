/**
 * The trainer's coach: what sharp would do with a player's own decision, and
 * why, in words. It reads the same sanitized input sharp reads (`BetInput`,
 * the seat's own view), and runs in the browser, in a Web Worker, so it costs
 * the server nothing and sees nothing the player could not.
 *
 * The equity it shows is the number sharp itself weighed: the coach seeds
 * sharp and its own simulation alike, so the two agree to the last trial.
 * It says nothing about chips won or lost: that needs a model of what each
 * action is worth, which this is not.
 */
import type { Action, BetInput } from '@calliope/engine';
import type { BotPersonality } from '@calliope/shared';
import { equity } from './equity.js';
import { percentile } from './preflop.js';
import { readInput, type OpponentRead, type Read } from './read.js';
import {
  OPEN, PUSH_FOLD_BB, SHARP_PERSONALITIES, SHARP_TRIALS, VALUE_BET, VALUE_RAISE,
  at, floatRng, preflopRange, rangeFor, sharpDecide, sharpPlays,
} from './sharp.js';

/** The style the coach plays: sharp's steadiest, which bluffs least. */
export const COACH_STYLE: BotPersonality = 'tight';

/** Simulated deals for an equity the coach shows but sharp did not need (an unraised pot). */
const SHOW_TRIALS = 2000;

export type ActionKind = 'fold' | 'check' | 'call' | 'raise';

/** What an action is, ignoring its size: a bet and a raise are the same move here. */
export function actionKind(a: Action): ActionKind {
  return a.type === 'bet' || a.type === 'raise' ? 'raise' : a.type;
}

export interface CoachRange {
  /** The opponent's seat, and the name they sit under. */
  seat: number;
  name: string;
  /** "top 15% (raised)", "any two cards", with any weighing after the flop. */
  text: string;
}

export interface Advice {
  /** The decision this answers, so a reply for a decision that has passed can be dropped. */
  key: string;
  /** What sharp would do. */
  action: Action;
  kind: ActionKind;
  /** "call 40", "raise to 120", "all in". */
  label: string;
  /** The player's share of the pot at a showdown against the ranges, 0 to 1. */
  equity: number;
  /** What each opponent still in is taken to hold. */
  ranges: CoachRange[];
  /** Chips to call, the pot they go into, and the equity that price asks for; null when checking is free. */
  price: { toCall: number; pot: number; needs: number } | null;
  /** One or two plain sentences: why sharp does it. */
  reason: string;
}

const pct = (x: number): string => `${Math.round(x * 100)}%`;
const fmt = (n: number): string => n.toLocaleString('en-US');

/** "call 40", "bet 60", "raise to 120", "all in", for the coach's line. */
export function actionLabel(a: Action, input: BetInput): string {
  const raise = input.legal.raise;
  switch (a.type) {
    case 'fold': return 'fold';
    case 'check': return 'check';
    case 'call': return `call ${fmt(input.legal.callAmount)}`;
    case 'bet':
    case 'raise':
      if (raise && !raise.fixed && a.to >= raise.max) return 'go all in';
      return a.type === 'bet' ? `bet ${fmt(a.to)}` : `raise to ${fmt(a.to)}`;
  }
}

/** What an opponent's actions say they hold, in words. Mirrors `rangeFor`. */
export function describeRange(o: OpponentRead, street: number): string {
  const r = preflopRange(o);
  const raised = o.preflopRaises.at(-1);
  const called = o.preflopCalls.at(-1);
  const what = raised !== undefined
    ? raised === 1 ? 'raised' : raised === 2 ? 're-raised' : 'raised again'
    : called !== undefined ? 'called' : null;
  let text = r.top >= 1 ? 'any two cards' : `top ${pct(r.top)} of hands${what ? ` (${what})` : ''}`;
  if (street > 0) {
    if (o.aggressionThisStreet >= 2) text += ', mostly strong made hands now (raised this street)';
    else if (o.aggressionThisStreet === 1) text += ', weighted to pairs and better (bet this street)';
    else if (o.postflopAggression > 0) text += ', weighted to pairs and draws (bet earlier)';
    else if (o.postflopCalls > 0) text += ', weighted away from nothing (called since the flop)';
  }
  return text;
}

/** The opponents whose cards sharp weighs: preflop facing a raise, those who put chips in. */
function weighed(r: Read): OpponentRead[] {
  if (r.street === 0 && r.raisesThisStreet > 0) {
    const active = r.opponents.filter((o) => o.voluntary);
    return active.length > 0 ? active : r.opponents;
  }
  return r.opponents;
}

function reasonFor(input: BetInput, r: Read, a: Action, e: number, needs: number | null): string {
  const p = SHARP_PERSONALITIES[COACH_STYLE];
  const { legal } = input;
  const kind = actionKind(a);
  const n = r.opponents.length;
  const yours = percentile(r.hole[0], r.hole[1]);
  // Where the hand sits among all starting hands, said from whichever end it is nearer.
  const top = yours > 0.5 ? `the bottom ${pct(Math.max(0.01, 1 - yours))}` : `the top ${pct(yours)}`;
  const onlyIn = yours > 0.5 ? `in ${top}` : `only in ${top}`;
  const behind = Math.max(1, r.behind);

  if (r.street === 0) {
    const noLimit = !!legal.raise && !legal.raise.fixed;
    if (noLimit && r.effectiveBB <= PUSH_FOLD_BB && r.raisesThisStreet === 0) {
      const push = Math.min(1, 5.8 / Math.max(1, r.effectiveBB)) / Math.pow(behind, 0.75) * p.range;
      const stack = `With ${Math.round(r.effectiveBB)} big blinds it is all in or out: sharp moves in with the top ${pct(Math.min(1, push))} of hands from here`;
      return kind === 'raise' ? `${stack}, and yours is in ${top}.` : `${stack}, and yours is ${onlyIn}.`;
    }
    if (r.raisesThisStreet === 0) {
      let open = at(OPEN, behind) * p.range;
      if (r.limpers > 0) open *= 0.6;
      const opens = `Nobody has raised and ${behind === 1 ? 'one player is' : `${behind} players are`} left to act: sharp raises the top ${pct(Math.min(1, open))} of hands here`;
      if (kind === 'raise') return `${opens}, and yours is in ${top}.`;
      if (kind === 'check') return `${opens}. Yours is in ${top}, so it takes the free look at the flop.`;
      if (kind === 'call') return `${opens}. Yours is in ${top}, close enough to come in for the price of the blind.`;
      return `${opens}, and yours is ${onlyIn}.`;
    }
    const reraise = (r.raisesThisStreet === 1 ? 0.06 : r.raisesThisStreet === 2 ? 0.03 : 0.02) * p.threeBet;
    if (kind === 'raise') {
      return yours <= reraise
        ? `Facing a raise, sharp re-raises the top ${pct(reraise)} of hands, and yours is in ${top}.`
        : 'A re-raise sharp mixes in now and then with a hand just short of its calling range, so its re-raises are not all strong.';
    }
  } else if (legal.canCheck) {
    const want = at(VALUE_BET, n) + p.valueShift;
    if (kind === 'raise') {
      return e >= want
        ? `${pct(e)} equity is enough to bet for value: sharp bets with ${pct(want)} or more against ${n === 1 ? 'one player' : `${n} players`}.`
        : `A bet sharp mixes in when checked to, with draws and some hands that cannot win by checking, so its bets are not all strong. For value it wants ${pct(want)}.`;
    }
    return `${pct(e)} equity is short of the ${pct(want)} sharp wants to bet for value, so it checks.`;
  } else if (kind === 'raise') {
    const want = at(VALUE_RAISE, n) + p.valueShift - (legal.raise?.fixed ? 0.04 : 0);
    return `${pct(e)} equity is enough to raise: sharp raises with ${pct(want)} or more against ${n === 1 ? 'one player' : `${n} players`}.`;
  }

  // Calling or folding to a bet: equity against the price, plus sharp's margin.
  if (kind === 'check') return 'Checking costs nothing.';
  const price = needs ?? 0;
  const wants = callNeeds(input, r, price);
  const margin = `the ${pct(wants)} sharp wants here: the price asks for ${pct(price)}, plus a margin`;
  const why = r.street === 0
    ? ' Before the flop it asks a little more out of position or with chips still to play, since equity is not all realised.'
    : r.street < 3 && !legal.raise?.fixed ? ' With streets to come at no limit, a call costs more than its price now.' : '';
  if (kind === 'call') return `${pct(e)} equity covers ${margin}.${why}`;
  return `${pct(e)} equity falls short of ${margin}.${why}`;
}

/** The equity sharp needs to call: mirrors the thresholds in `sharp.ts`. */
function callNeeds(input: BetInput, r: Read, odds: number): number {
  const p = SHARP_PERSONALITIES[COACH_STYLE];
  if (r.street === 0) {
    const allInCall = input.legal.callAmount >= r.chips - input.table.hand!.players[input.seat]!.streetBet;
    const realise = allInCall ? 1 : r.inPosition ? 0.95 : 0.85;
    return (odds + 0.04 + p.callMargin) / realise;
  }
  const ahead = !input.legal.raise?.fixed && r.street < 3 ? 0.03 : 0;
  return odds + 0.02 + ahead + p.callMargin;
}

/**
 * What sharp would do with this decision, and why. `seed` drives the one
 * simulation sharp and the shown equity share, so the same seed gives the
 * same advice. Only for decisions sharp makes itself (`sharpPlays`).
 */
export function coach(input: BetInput, key: string, seed: number): Advice {
  if (!sharpPlays(input)) throw new Error('The coach reads hold\'em betting decisions with nothing wild, at no-limit or fixed limit');
  const s = seed >>> 0;
  const action = sharpDecide(input, COACH_STYLE, () => s / 4294967296);
  const r = readInput(input);
  const against = weighed(r);
  // Where sharp ran a simulation it was the first thing it did with its seed, so this is that number.
  const simulated = r.street > 0 || r.raisesThisStreet > 0;
  const ranges = against.map((o) => rangeFor(o, r.street));
  const e = simulated
    ? equity({ hole: r.hole, board: r.board, ranges, trials: at(SHARP_TRIALS, against.length) }, floatRng(s))
    : equity({ hole: r.hole, board: r.board, ranges, trials: SHOW_TRIALS }, floatRng(s ^ 0x9e3779b9));
  const { legal } = input;
  const price = legal.canCheck ? null : { toCall: legal.callAmount, pot: legal.potTotal, needs: legal.callAmount / (legal.potTotal + legal.callAmount) };
  return {
    key,
    action,
    kind: actionKind(action),
    label: actionLabel(action, input),
    equity: e,
    ranges: against.map((o) => ({ seat: o.seat, name: input.table.seats[o.seat]?.name ?? `Seat ${o.seat + 1}`, text: describeRange(o, r.street) })),
    price,
    reason: reasonFor(input, r, action, e, price?.needs ?? null),
  };
}
