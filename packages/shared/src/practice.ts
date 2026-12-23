import { getVariant, hasVariant, listVariants } from '@calliope/engine';
import { sharpFitsTable, type BotKind } from './bots.js';
import { isPractice, type PracticeChoice, type PracticeLength, type PracticeMode, type RoomMode } from './mode.js';
import type { BotPersonality } from './protocol.js';
import { rotationMode, rotationPreset } from './rotations.js';
import { DEFAULT_ROOM_SETTINGS, type RoomSettings } from './settings.js';

/**
 * What one click on "Solo" or "Trainer" deals: a six-handed table against
 * five bots. The owner sits in seat 0 and the bots fill the next seats in
 * this order of styles, so the table has a regular, a loose player, an
 * aggressive one and a calling station, as a home game would.
 */
export const PRACTICE_BOT_STYLES: readonly BotPersonality[] = ['tight', 'loose', 'aggressive', 'station', 'tight'];

/**
 * Seats at a practice table: the owner and five bots. Six fits every game,
 * so neither filling seats nor a dealer's choice can seat more players than
 * the game in play allows.
 */
export const PRACTICE_SEATS = 6;

/** The game a solo table deals every hand of the dealer's choice of them all. */
export const DEALERS_CHOICE = 'dealers-choice';

/** The lengths on offer, in the order the picker shows them. */
export const PRACTICE_LENGTHS: readonly PracticeLength[] = [
  { kind: 'open' },
  { kind: 'minutes', minutes: 10 },
  { kind: 'minutes', minutes: 20 },
  { kind: 'hands', hands: 12 },
  { kind: 'hands', hands: 30 },
  { kind: 'hands', hands: 48 },
];

/** What a practice button deals with no choice made: hold'em, open-ended, as before there was a choice. */
export const DEFAULT_PRACTICE_CHOICE: PracticeChoice = { game: 'holdem', length: { kind: 'open' } };

/** "Open", "10 min", "30 hands". */
export function practiceLengthLabel(length: PracticeLength): string {
  if (length.kind === 'minutes') return `${length.minutes} min`;
  if (length.kind === 'hands') return `${length.hands} hands`;
  return 'Open';
}

/** One string per distinct table a click asks for, so two clicks on the same thing land on one table. */
export function practiceKey(mode: PracticeMode, choice: PracticeChoice): string {
  const l = choice.length;
  const length = l.kind === 'minutes' ? `m${l.minutes}` : l.kind === 'hands' ? `h${l.hands}` : 'open';
  return `${mode}:${choice.game}:${length}`;
}

/**
 * Why a practice choice cannot be dealt, or null if it can. The trainer
 * plays hold'em alone, because its coach and sharp play nothing else; a
 * friends' table takes no choice at all.
 */
export function practiceChoiceError(mode: RoomMode, choice: PracticeChoice): string | null {
  if (!isPractice(mode)) return 'Only a practice table takes a game and a length.';
  if (choice.game !== DEALERS_CHOICE && !rotationPreset(choice.game) && !hasVariant(choice.game)) return `Unknown game ${choice.game}`;
  if (mode === 'trainer' && choice.game !== 'holdem') return 'The trainer plays hold\'em only.';
  return null;
}

/** "Solo Omaha", "Solo dealer's choice"; the trainer is always the trainer. */
export function practiceName(mode: PracticeMode, choice: PracticeChoice): string {
  if (mode === 'trainer') return 'Trainer';
  if (choice.game === DEALERS_CHOICE) return 'Solo dealer\'s choice';
  return `Solo ${rotationPreset(choice.game)?.name ?? getVariant(choice.game).name}`;
}

/** Every game this server deals, in the lobby's order, for a solo dealer's choice. */
function allGames(): string[] {
  return listVariants().map((v) => v.id);
}

/**
 * Settings for a new practice table. Nothing wild and no money: re-buys
 * never run out. Hold'em plays at no limit, which is what sharp and the coach
 * play; every other game at its usual betting and the default stakes. An open
 * session runs until its owner ends it, a timed one for its minutes, and a
 * counted one for its hands. The trainer gives a minute a decision, so there
 * is time to read the coach.
 */
export function practiceSettings(mode: PracticeMode, choice: PracticeChoice = DEFAULT_PRACTICE_CHOICE): RoomSettings {
  const { game, length } = choice;
  const rotation = rotationPreset(game);
  return {
    ...DEFAULT_ROOM_SETTINGS,
    variantMode: game === DEALERS_CHOICE ? { kind: 'dealers-choice', allowed: allGames() }
      : rotation ? rotationMode(rotation)
      : { kind: 'locked', variantId: game },
    wild: { kind: 'none' },
    betting: game === 'holdem' ? 'no-limit' : 'variant-default',
    blinds: { ...DEFAULT_ROOM_SETTINGS.blinds },
    ante: 0,
    bringIn: DEFAULT_ROOM_SETTINGS.bringIn,
    fixedLimit: { ...DEFAULT_ROOM_SETTINGS.fixedLimit },
    chips: { ...DEFAULT_ROOM_SETTINGS.chips, buyInValue: 0, buyInChips: 1000 },
    rebuys: { allowed: true, maxCount: null, untilMinutes: null },
    end: length.kind === 'minutes' ? { kind: 'time', minutes: length.minutes }
      : length.kind === 'hands' ? { kind: 'hands', hands: length.hands }
      : { kind: 'last-standing' },
    actionSeconds: mode === 'trainer' ? 60 : 30,
    settleSeconds: 5,
    autoDeal: true,
    shuffleSeats: false,
  };
}

/**
 * The bot a practice table seats, by the one rule for both the first five
 * and any seat filled later: sharp wherever it plays every hand, classic
 * everywhere else. A friends' table seats classic unless the host asks.
 */
export function seatedBotKind(mode: RoomMode, settings: RoomSettings): BotKind {
  return isPractice(mode) && sharpFitsTable(settings) ? 'sharp' : 'classic';
}
