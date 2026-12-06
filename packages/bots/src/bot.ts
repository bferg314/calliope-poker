import type { Action, BetInput, Card, ChooseInput, DecisionInput, DrawInput } from '@calliope/engine';

/** Uniform random number in [0, 1). */
export type Random = () => number;

/**
 * A bot: anything that can make the three decisions a seat faces. It sees
 * only its seat's input, never the full table, and is given its random
 * numbers, so the same input and the same numbers give the same decision.
 */
export interface Bot {
  /** Registry id, such as `classic:tight`. */
  readonly id: string;
  /** A betting decision. Must return one of `input.legal`'s actions. */
  decide(input: BetInput, rng: Random): Action;
  /** The cards to throw away, between `input.draw.min` and `input.draw.max` of the seat's own. */
  discard(input: DrawInput, rng: Random): Card[];
  /** The game to deal, one of `input.allowed`. */
  chooseVariant(input: ChooseInput, rng: Random): string;
  /**
   * Whether this bot makes this decision itself. When it returns false the
   * decision goes to `fallback` instead. Absent: it makes every decision.
   */
  plays?(input: DecisionInput): boolean;
  /** The bot that makes the decisions this one does not. Defaults to `classic:tight`. */
  readonly fallback?: string;
}
