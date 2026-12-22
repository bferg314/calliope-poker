import {
  DEALERS_CHOICE, DEFAULT_PRACTICE_CHOICE, practiceChoiceSchema, practiceLengthSchema, rotationPreset,
  type PracticeChoice, type PracticeLength, type VariantInfo,
} from '@calliope/shared';

/**
 * What the Solo and Trainer buttons deal, remembered on this device: the
 * last setup that started a table. Saved only once a table has started, and
 * read back as hold'em with no set length when there is none or it no longer
 * reads.
 */

const SOLO = 'calliope.solo';
const TRAINER = 'calliope.trainer';

/** A solo setup, with the game's name kept beside it so the button can say it before the games are fetched. */
export interface SoloSetup extends PracticeChoice {
  name: string;
}

export const DEFAULT_SOLO: SoloSetup = { ...DEFAULT_PRACTICE_CHOICE, name: "Hold'em" };

function read(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch { /* private window or storage off: the button falls back to hold'em */ }
}

export function savedSolo(): SoloSetup {
  const raw = read(SOLO);
  const parsed = practiceChoiceSchema.safeParse(raw);
  const name = raw && typeof raw === 'object' ? (raw as { name?: unknown }).name : undefined;
  if (!parsed.success || typeof name !== 'string' || !name.trim() || name.length > 40) return DEFAULT_SOLO;
  return { ...parsed.data, name };
}

export function saveSolo(setup: SoloSetup | null): void {
  write(SOLO, setup);
}

export function savedTrainerLength(): PracticeLength {
  const parsed = practiceLengthSchema.safeParse(read(TRAINER));
  return parsed.success ? parsed.data : DEFAULT_PRACTICE_CHOICE.length;
}

export function saveTrainerLength(length: PracticeLength | null): void {
  write(TRAINER, length);
}

export function sameLength(a: PracticeLength, b: PracticeLength): boolean {
  return practiceLengthWords(a) === practiceLengthWords(b);
}

/** "10 minutes", "25 hands", or null for a session with no set length. */
export function practiceLengthWords(length: PracticeLength): string | null {
  if (length.kind === 'minutes') return `${length.minutes} minutes`;
  if (length.kind === 'hands') return `${length.hands} hands`;
  return null;
}

/** The name a solo button uses for a game: short, as players say it. */
export function soloGameName(game: string, variants: VariantInfo[] | null): string {
  if (game === DEALERS_CHOICE) return "Dealer's choice";
  if (game === 'holdem') return "Hold'em";
  const rotation = rotationPreset(game);
  if (rotation) return rotation.name;
  return variants?.find((v) => v.id === game)?.name ?? game;
}

/** A game's description cut to its first sentence, for a tile. */
export function shortDescription(description: string): string {
  const end = description.indexOf('. ');
  return end === -1 ? description : description.slice(0, end + 1);
}
