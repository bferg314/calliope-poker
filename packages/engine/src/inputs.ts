import { legalActions } from './betting.js';
import { allowedVariants, gamesThatFit } from './fit.js';
import { nextRotationTurn } from './rotation.js';
import { getVariant } from './registry.js';
import type { LegalActions, SeatIndex, TableState } from './types.js';
import { viewFor, type TableView } from './view.js';

/**
 * What a player deciding something can know: the table as their own seat
 * sees it, and the decision in front of them. Bots decide from these, the
 * browser reads its buttons from them, and anything outside the app (a coach,
 * a remote bot) can be handed one. They are built from `viewFor`, so they hold
 * nothing the seat could not see: no other player's down cards (until they are
 * shown), no other player's thrown cards, no muck and no deck. Plain data, safe
 * to send to a worker.
 */
export interface BetInput {
  kind: 'bet';
  seat: SeatIndex;
  table: TableView;
  legal: LegalActions;
}

/** How many cards a draw takes, and whether they are replaced. */
export interface DrawSpec {
  min: number;
  max: number;
  /** True for a draw (fresh cards come back); false for a throw-away, as in Pineapple. */
  replace: boolean;
}

export interface DrawInput {
  kind: 'draw';
  seat: SeatIndex;
  table: TableView;
  draw: DrawSpec;
  /** Draws still to come after this one. */
  drawsAfter: number;
}

export interface ChooseInput {
  kind: 'choose';
  seat: SeatIndex;
  table: TableView;
  /** The games the dealer may pick from: the table's, less any that cannot seat everyone dealt in. */
  allowed: string[];
}

export type DecisionInput = BetInput | DrawInput | ChooseInput;

/** The table as the player in `seat` sees it. Throws if nobody sits there. */
export function seatView(state: TableState, seat: SeatIndex): TableView {
  const sat = state.seats[seat];
  if (!sat) throw new Error(`Nobody sits in seat ${seat}`);
  return viewFor(state, sat.playerId);
}

/** The betting decision in front of `seat`, from its own view, or null if it is not that seat's turn to bet. */
export function betInputFromView(table: TableView, seat: SeatIndex): BetInput | null {
  const legal = legalActions(table, seat);
  return legal ? { kind: 'bet', seat, table, legal } : null;
}

export function betInput(state: TableState, seat: SeatIndex): BetInput | null {
  if (!legalActions(state, seat)) return null;
  return betInputFromView(seatView(state, seat), seat);
}

/** The draw in front of `seat`, from its own view, or null if it is not that seat's turn to draw. */
export function drawInputFromView(table: TableView, seat: SeatIndex): DrawInput | null {
  const h = table.hand;
  if (!h || h.stage !== 'discarding' || h.round.actor !== seat || !h.players[seat]) return null;
  const v = getVariant(h.variantId);
  const spec = v.streets[h.streetIndex]?.draw;
  if (!spec) return null;
  const drawsAfter = v.streets.slice(h.streetIndex + 1).filter((st) => st.draw).length;
  return { kind: 'draw', seat, table, draw: { min: spec.min, max: spec.max, replace: spec.replace }, drawsAfter };
}

export function drawInput(state: TableState, seat: SeatIndex): DrawInput | null {
  const h = state.hand;
  if (!h || h.stage !== 'discarding' || h.round.actor !== seat) return null;
  return drawInputFromView(seatView(state, seat), seat);
}

/**
 * The dealer's choice in front of `seat`, or null if it is not that seat's
 * choice. `allowed` defaults to the table's list; either way, games that
 * cannot seat everyone dealt in are left out.
 */
export function chooseInputFromView(table: TableView, seat: SeatIndex, allowed?: readonly string[]): ChooseInput | null {
  const h = table.hand;
  if (!h || h.stage !== 'choosing' || h.chooser !== seat) return null;
  // The host may put the table on a rotation while a dealer is choosing: its next game is all there is to pick.
  const turn = nextRotationTurn(table, h.players.filter(Boolean).length);
  const list = turn ? [turn.games[turn.at]!.variantId] : allowed ?? allowedVariants(table);
  return { kind: 'choose', seat, table, allowed: gamesThatFit(list, h.players.filter(Boolean).length) };
}

export function chooseInput(state: TableState, seat: SeatIndex, allowed?: readonly string[]): ChooseInput | null {
  const h = state.hand;
  if (!h || h.stage !== 'choosing' || h.chooser !== seat) return null;
  return chooseInputFromView(seatView(state, seat), seat, allowed);
}
