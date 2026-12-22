import { z } from 'zod';

/**
 * What kind of table a room is. `friends` is the table people share by code,
 * as every table was before practice; `solo` and `trainer` are practice
 * tables, one person against bots, private to whoever opened them.
 */
export const ROOM_MODES = ['friends', 'solo', 'trainer'] as const;
export type RoomMode = (typeof ROOM_MODES)[number];
export const roomModeSchema = z.enum(ROOM_MODES);

export const PRACTICE_MODES = ['solo', 'trainer'] as const;
export type PracticeMode = (typeof PRACTICE_MODES)[number];

/** A practice table: one owner, bots, no sharing, readable by the owner alone. */
export function isPractice(mode: RoomMode | undefined | null): mode is PracticeMode {
  return mode === 'solo' || mode === 'trainer';
}

/**
 * How long a practice session runs. A fixed list rather than free numbers, so
 * the picker, the server and the tests agree on it.
 */
export const practiceLengthSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('open') }),
  z.object({ kind: z.literal('minutes'), minutes: z.union([z.literal(10), z.literal(20)]) }),
  z.object({ kind: z.literal('hands'), hands: z.union([z.literal(10), z.literal(25), z.literal(50)]) }),
]);
export type PracticeLength = z.infer<typeof practiceLengthSchema>;

/** A game (a variant id, `dealers-choice`, or a named rotation such as `horse`) and a length. */
export const practiceChoiceSchema = z.object({
  game: z.string().min(2).max(32),
  length: practiceLengthSchema,
});
export type PracticeChoice = z.infer<typeof practiceChoiceSchema>;

/** How many past nights the profile shows at once, and the most one request may ask for. */
export const STATS_PAGE = 15;
export const MAX_STATS_PAGE = 50;
