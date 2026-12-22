/**
 * The classic bots' recorded decisions: the oracle every port of the classic
 * bot must match exactly.
 *
 * Each game is a seeded table played by classic bots. Replaying its steps
 * through the engine rebuilds every pre-decision state; each decision step
 * records what the original bot code decided there, how many random numbers
 * it drew, and a fingerprint of the state so a change in the engine shows up
 * as a stale fixture rather than as a wrong decision.
 *
 * Generated once, from the bot code as it was before the decision contract,
 * by `scripts/capture-classic.ts`. Never regenerate it to make a test pass.
 *
 * One game was retired, on the maintainer's decision of 2026-12-22:
 * `stud5/pot-limit/none/4` recorded a table where the low card was all in for
 * its ante and the next player could check. They now owe the full bring-in, so
 * the engine no longer deals that hand the way it was recorded.
 */
import { mulberry32, type Action, type Card, type TableConfig, type TableEvent, type TableState } from '@calliope/engine';
import type { BotPersonality } from '@calliope/shared';

export type DecisionKind = 'bet' | 'draw' | 'choose';

export interface DecisionStep {
  /** Kind of decision. */
  d: DecisionKind;
  seat: number;
  /** Seed for this decision's own random number generator. */
  seed: number;
  /** Fingerprint of the state the decision was made from. */
  h: string;
  /** Random numbers drawn. */
  n: number;
  /** What the bot decided. */
  out: Action | Card[] | string;
}

export interface EventStep {
  /** An engine event that is not a bot decision (a deal, a top-up, the end of a hand). Decks are space-joined. */
  e: TableEvent | { type: 'start-hand'; deck: string };
}

export type Step = DecisionStep | EventStep;

export interface FixtureGame {
  id: string;
  config: Partial<TableConfig>;
  /** Seat number to personality and starting stack. */
  seats: { seat: number; personality: BotPersonality; stack: number }[];
  steps: Step[];
}

export interface FixtureFile {
  note: string;
  games: FixtureGame[];
}

/** One generator per decision, so the order of random draws inside it is pinned too. */
export function decisionRng(seed: number): { rng: () => number; count: () => number } {
  const r = mulberry32(seed);
  let n = 0;
  return { rng: () => { n++; return r(1_000_000) / 1_000_000; }, count: () => n };
}

/**
 * A fingerprint of the parts of the state that shape a decision, listed field
 * by field so that a harmless new field in the engine leaves it unchanged.
 */
export function fingerprint(s: TableState): string {
  const h = s.hand;
  const pick = {
    seats: s.seats.map((x) => (x ? [x.playerId, x.stack, x.sittingOut] : null)),
    button: s.button,
    hand: h && {
      variantId: h.variantId, betting: h.betting, streetIndex: h.streetIndex, stage: h.stage, board: h.board,
      round: [h.round.actor, h.round.currentBet, h.round.lastRaiseSize, h.round.raises],
      chooser: h.chooser, wild: h.wild ?? null, deck: h.deck.length,
      players: h.players.map((p) => p && [
        p.seat, p.holeDown, p.holeUp, p.streetBet, p.committed, p.folded, p.allIn, p.acted, p.discarded, p.drew,
      ]),
    },
  };
  const text = JSON.stringify(pick);
  let x = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) x = Math.imul(x ^ text.charCodeAt(i), 0x01000193);
  return (x >>> 0).toString(36);
}

/** The engine event a step stands for. */
export function eventOf(step: Step): TableEvent {
  if ('e' in step) {
    const e = step.e;
    if (e.type === 'start-hand' && typeof e.deck === 'string') return { ...e, deck: e.deck.split(' ') };
    return e as TableEvent;
  }
  if (step.d === 'bet') return { type: 'action', seat: step.seat, action: step.out as Action };
  if (step.d === 'draw') return { type: 'discard', seat: step.seat, cards: step.out as Card[] };
  return { type: 'choose-variant', seat: step.seat, variantId: step.out as string };
}
