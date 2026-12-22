import { getVariant, hasVariant } from './registry.js';
import type { SeatIndex, TableConfig, VariantMode } from './types.js';

/**
 * Which games fit the players at the table. One rule, used wherever a game is
 * dealt or chosen: the manual and the automatic deal, the dealer's picker, the
 * bots' choice and the choice made when the dealer runs out of time.
 */

/** The parts of a table the rule reads: a full state has them, and so does a seat's view. */
export interface FitTable {
  config: Pick<TableConfig, 'variantMode'>;
  seats: readonly ({ stack: number; sittingOut: boolean } | null)[];
}

/** The seats dealt into the next hand: chips in front of them, and not sitting out. */
export function eligibleSeats(t: Pick<FitTable, 'seats'>): SeatIndex[] {
  const out: SeatIndex[] = [];
  t.seats.forEach((seat, i) => {
    if (seat && !seat.sittingOut && seat.stack > 0) out.push(i);
  });
  return out;
}

/** Every game a table can deal, once each, in its own order. */
export function variantIdsOf(m: VariantMode): string[] {
  if (m.kind === 'locked') return [m.variantId];
  if (m.kind === 'dealers-choice') return m.allowed;
  return [...new Set(m.games.map((g) => g.variantId))];
}

export function allowedVariants(t: Pick<FitTable, 'config'>): string[] {
  return variantIdsOf(t.config.variantMode);
}

/** Whether a game can be dealt to this many players. */
export function gameFits(variantId: string, players: number): boolean {
  if (!hasVariant(variantId)) return false;
  const p = getVariant(variantId).players;
  return players >= p.min && players <= p.max;
}

/** The games that can be dealt to this many players, in the order given. */
export function gamesThatFit(ids: readonly string[], players: number): string[] {
  return ids.filter((id) => gameFits(id, players));
}

export interface SeatBlock {
  /** Players waiting to be dealt in. */
  players: number;
  /** The most any of the table's games seats. */
  seats: number;
  /** How many have to sit out before a hand can be dealt. */
  over: number;
  /** Why nothing is dealt, in a sentence without its full stop. */
  message: string;
}

const COUNTS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const count = (n: number): string => COUNTS[n] ?? String(n);

/** Why a rotation passes over a game, in a sentence without its full stop. */
export function skipNote(variantId: string): string {
  const v = getVariant(variantId);
  return `${v.name} is skipped: it seats ${count(v.players.max)} at most`;
}

/**
 * Why the next hand cannot be dealt, when there are more players than any of
 * the table's games seats; null when one fits, or when there are too few
 * players for any game (which is its own kind of waiting).
 */
export function seatBlock(t: FitTable): SeatBlock | null {
  const players = eligibleSeats(t).length;
  const games = allowedVariants(t).filter(hasVariant);
  if (players < 2 || games.length === 0 || gamesThatFit(games, players).length > 0) return null;
  const seats = Math.max(...games.map((id) => getVariant(id).players.max));
  const over = players - seats;
  if (over <= 0) return null;
  const who = games.length === 1 ? `${getVariant(games[0]!).name} seats ${count(seats)}` : `These games seat ${count(seats)} at most`;
  return { players, seats, over, message: `${who}; ${over === 1 ? 'one player needs' : `${count(over)} players need`} to sit out` };
}
