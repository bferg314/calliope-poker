/**
 * The trainer's coach, off the page's own thread: sharp's simulation takes a
 * few tens of milliseconds, which would stutter the table if it ran beside it.
 * It is handed the player's own `BetInput`, the same sanitized view of the
 * table the server gives a bot, and answers with what sharp would do.
 */
import type { BetInput } from '@calliope/engine';
import { coach, type Advice } from '@calliope/bots/coach';

export interface CoachRequest {
  key: string;
  input: BetInput;
}

export type CoachReply = { key: string; advice: Advice } | { key: string; error: string };

const post = (msg: CoachReply): void => (self as unknown as Worker).postMessage(msg);

self.onmessage = (e: MessageEvent<CoachRequest>): void => {
  const { key, input } = e.data;
  try {
    const seed = crypto.getRandomValues(new Uint32Array(1))[0]!;
    post({ key, advice: coach(input, key, seed) });
  } catch (err) {
    post({ key, error: err instanceof Error ? err.message : String(err) });
  }
};
