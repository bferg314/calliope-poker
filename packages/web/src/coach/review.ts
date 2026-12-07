/**
 * After each hand at a trainer table, the spots where the player's action
 * differed from the coach's. Built from decision snapshots kept in browser
 * memory: the coach's advice at the moment of each decision, and the hand's
 * log afterwards, which says what the player actually did. A page refresh
 * loses them, and the panel says so.
 *
 * Plain functions with type-only imports, so nothing here pulls the bots into
 * the panel's chunk; the coach itself runs in the worker.
 */
import type { Action, HandLogEntry } from '@calliope/engine';
import type { ActionKind, Advice } from '@calliope/bots/coach';

/** The coach's advice for one of the player's decisions, as it stood when they made it. */
export interface Snapshot {
  hand: number;
  street: number;
  /** The hand log's length when the decision came round: the player's action is logged after it. */
  logAt: number;
  advice: Advice;
}

export interface Spot {
  street: string;
  /** "you called 40". */
  mine: string;
  /** "sharp would fold". */
  sharp: string;
  equity: number;
  /** Equity the price asked for, or null when checking was free. */
  needs: number | null;
  reason: string;
}

export interface Review {
  hand: number;
  /** Decisions the coach saw in time to advise on. */
  advised: number;
  spots: Spot[];
}

const STREETS = ['Before the flop', 'On the flop', 'On the turn', 'On the river'];

/** What a move is, ignoring its size; mirrors `actionKind` in the bots package. */
export function kindOf(a: Action): ActionKind {
  return a.type === 'bet' || a.type === 'raise' ? 'raise' : a.type;
}

const fmt = (n: number): string => n.toLocaleString('en-US');

/** "you folded", "you called", "you raised to 120", from the hand log's action. */
export function yourAction(a: Action): string {
  switch (a.type) {
    case 'fold': return 'you folded';
    case 'check': return 'you checked';
    case 'call': return 'you called';
    case 'bet': return `you bet ${fmt(a.to)}`;
    case 'raise': return `you raised to ${fmt(a.to)}`;
  }
}

/**
 * The player's action for each snapshot, from the log, and the ones that
 * differed in kind from the coach's: a fold, a check, a call, or a bet or
 * raise of any size. A decision without a snapshot (the coach's reply came
 * after the player acted) is not reviewed.
 */
export function reviewHand(hand: number, snapshots: readonly Snapshot[], log: readonly HandLogEntry[], seat: number): Review {
  const spots: Spot[] = [];
  const mine = snapshots.filter((s) => s.hand === hand).sort((a, b) => a.logAt - b.logAt);
  for (const snap of mine) {
    const acted = log.slice(snap.logAt).find((e) => e.kind === 'action' && e.seat === seat && e.action);
    if (!acted?.action) continue;
    if (kindOf(acted.action) === snap.advice.kind) continue;
    spots.push({
      street: STREETS[snap.street] ?? `Street ${snap.street + 1}`,
      mine: yourAction(acted.action),
      sharp: `sharp would ${snap.advice.label}`,
      equity: snap.advice.equity,
      needs: snap.advice.price?.needs ?? null,
      reason: snap.advice.reason,
    });
  }
  return { hand, advised: mine.length, spots };
}
