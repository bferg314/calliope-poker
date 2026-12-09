import type { Action, BetInput } from '@calliope/engine';
import { decideBet, getBot } from '@calliope/bots';

/** A betting decision to make off the main thread. Plain data: it crosses a thread boundary. */
export interface BotRequest {
  /** The pool's own number for the request. */
  job: number;
  botId: string;
  input: BetInput;
  /** A 32-bit seed for the bot's random numbers; the seed crosses the boundary, never a function. */
  seed: number;
}

export type BotReply =
  | { job: number; ok: true; action: Action; native: boolean }
  | { job: number; ok: false; error: string };

/** Uniform numbers in [0, 1) from a 32-bit seed. */
export function seededRandom(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let x = t;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Make one decision. A worker runs this for every request; the same request
 * gives the same answer in a worker as on the main thread.
 */
export function runRequest(req: BotRequest): BotReply {
  try {
    const got = decideBet(getBot(req.botId), req.input, seededRandom(req.seed));
    return { job: req.job, ok: true, action: got.value, native: got.native };
  } catch (e) {
    return { job: req.job, ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
