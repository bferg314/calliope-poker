import { eligibleSeats, gameFits, type FitTable } from './fit.js';
import type { HandStage, RotationCursor, RotationGame, RotationTurn, TableConfig, VariantMode } from './types.js';

/**
 * Rotations: a list of games played in order, each for so many hands, round
 * and round. The cursor (which game, and how many hands are left in it) lives
 * with the table and moves only when a hand settles, so a deal that fails or is
 * tried again never moves it. Everything here is worked out from the table as
 * it stands; nothing here changes it.
 */

/** The parts of a table a rotation is read from: a full state has them, and so does a seat's view. */
export interface RotationTable extends FitTable {
  config: Pick<TableConfig, 'variantMode'>;
  rotation?: RotationCursor | null;
  hand: { rotation?: RotationTurn; stage: HandStage; players: readonly (object | null)[] } | null;
}

/** Hands a game lasts when it starts with this many players dealt in. */
function handsFor(every: 'orbit' | number, players: number): number {
  return every === 'orbit' ? players : every;
}

/** The first game from `from` on, at most once round the list, that seats this many. */
function firstThatFits(games: readonly RotationGame[], from: number, players: number): { at: number; skipped: string[] } | null {
  const skipped: string[] = [];
  for (let k = 0; k < games.length; k++) {
    const at = (from + k) % games.length;
    const id = games[at]!.variantId;
    if (gameFits(id, players)) return { at, skipped };
    if (!skipped.includes(id)) skipped.push(id);
  }
  return null;
}

/**
 * The game the next hand deals, or null when the table is not on a rotation or
 * none of its games seats everyone. A game that no longer seats everyone is
 * left where it was, whatever it had to run.
 */
export function nextRotationTurn(t: Omit<RotationTable, 'hand'>, players = eligibleSeats(t).length): RotationTurn | null {
  const mode = t.config.variantMode;
  if (mode.kind !== 'rotation') return null;
  const cursor = t.rotation ?? { at: 0, run: null };
  const found = firstThatFits(mode.games, cursor.at, players);
  if (!found) return null;
  const run = found.skipped.length === 0 ? cursor.run : null;
  const hands = handsFor(mode.every, players);
  return { games: mode.games, at: found.at, left: run?.left ?? hands, of: run?.of ?? hands, skipped: found.skipped };
}

/**
 * Where the cursor stands once a hand of this turn has settled, on the list as
 * it is by then. A game that is done is followed by whatever comes after it on
 * that list, wherever the list now has it. Null when the table has left its
 * rotation.
 */
export function cursorAfter(turn: RotationTurn, mode: VariantMode): RotationCursor | null {
  if (mode.kind !== 'rotation') return null;
  if (turn.left > 1) return moveCursor({ at: turn.at, run: { left: turn.left - 1, of: turn.of } }, turn.games, mode);
  const at = placeOf(turn.games[turn.at]!, turn.at, mode.games);
  if (at !== -1) return { at: (at + 1) % mode.games.length, run: null };
  return moveCursor({ at: (turn.at + 1) % turn.games.length, run: null }, turn.games, mode);
}

/**
 * Carry a cursor over to a changed list. The game it is on keeps its place and
 * its hands if the new list has it; if not, the next game of the old list that
 * the new one has starts afresh; if they share nothing, the new list starts at
 * its top.
 */
export function moveCursor(cursor: RotationCursor, from: readonly RotationGame[], to: VariantMode): RotationCursor | null {
  if (to.kind !== 'rotation') return null;
  for (let k = 0; k < from.length; k++) {
    const i = (cursor.at + k) % from.length;
    const at = placeOf(from[i]!, i, to.games);
    if (at !== -1) return { at, run: k === 0 ? cursor.run : null };
  }
  return { at: 0, run: null };
}

/** Where a game is on a list, at the same place if it can be, or -1. The same variant at other betting is another game. */
function placeOf(game: RotationGame, near: number, games: readonly RotationGame[]): number {
  const same = (g: RotationGame | undefined): boolean => g?.variantId === game.variantId && g.betting === game.betting;
  return same(games[near]) ? near : games.findIndex(same);
}

/** Who the next hand would be dealt to. A player all in on this one still counts: they may well win it. */
function playersNext(t: RotationTable): number {
  const h = t.hand;
  if (!h || h.stage === 'settled') return eligibleSeats(t).length;
  return t.seats.filter((seat, i) => seat && !seat.sittingOut && (seat.stack > 0 || h.players[i])).length;
}

export interface RotationStatus {
  /** The game being played, or the one the next hand deals. */
  game: RotationGame;
  /** Hands left in it, counting the one on the table or about to be dealt. */
  left: number;
  /** The game after it, or null when nothing on the list seats everyone. */
  next: RotationGame | null;
  /** Games passed over to reach `next`, because they do not seat everyone. */
  skipped: string[];
}

/**
 * Where the rotation stands, for the table to show: from the hand being played
 * when there is one, and what comes after it from the settings as they are now
 * with the players as they are now. Null when the table is not on a rotation.
 */
export function rotationStatus(t: RotationTable): RotationStatus | null {
  const mode = t.config.variantMode;
  if (mode.kind !== 'rotation') return null;
  const turn = t.hand ? t.hand.rotation : nextRotationTurn(t);
  if (!turn) return null;
  const last: RotationTurn = { ...turn, left: 1 };
  // A game taken off the list mid-hand has only this hand left.
  const stays = placeOf(turn.games[turn.at]!, turn.at, mode.games) !== -1;
  const after = cursorAfter(last, mode)!;
  const found = firstThatFits(mode.games, after.at, playersNext(t));
  return {
    game: turn.games[turn.at]!,
    left: stays ? turn.left : 1,
    next: found ? mode.games[found.at]! : null,
    skipped: found?.skipped ?? [],
  };
}
