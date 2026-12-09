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
