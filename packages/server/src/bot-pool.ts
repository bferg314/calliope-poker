/**
 * A small pool of worker threads for the bots whose decisions cost real time
 * (sharp's simulations), so they never hold up the main thread that serves
 * every table. Classic bots stay inline: they decide in microseconds.
 *
 * Bounds: a request waits in the queue at most `maxWaitMs` and runs at most
 * `maxRunMs`; the queue holds at most `maxQueue`. A worker that overruns is
 * terminated and replaced, and so is one that dies. Every failure rejects the
 * request, and the caller falls back to deciding inline.
 */
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import type { Action, BetInput } from '@calliope/engine';
import type { BotReply, BotRequest } from './bot-run.js';

export interface BotPoolOptions {
  size: number;
  maxQueue: number;
  maxWaitMs: number;
  maxRunMs: number;
  /** The worker script. Tests swap in their own. */
  workerUrl?: URL;
}

/** What the manager needs from a pool, so tests can hand it a fake. */
export interface BotRunner {
  run(botId: string, input: BetInput, seed: number): Promise<{ action: Action; native: boolean }>;
  close(): Promise<void>;
}

export class BotPoolError extends Error {
  constructor(readonly code: 'queue-full' | 'queue-wait' | 'overrun' | 'worker-died' | 'closed' | 'bot-error', message: string) {
    super(message);
    this.name = 'BotPoolError';
  }
}

/** The apps host has 4 cores shared with other services: two workers, leaving the main thread and the rest a core each. */
export function defaultPoolSize(cores = availableParallelism()): number {
  return Math.max(1, Math.min(2, cores - 2));
}

export const POOL_BOUNDS = { minSize: 1, maxSize: 8 };

/**
 * Pool size from BOT_WORKERS: a whole number from 1 to 8, or 0 to switch the
 * pool off and decide inline as before. Anything else gives the default.
 */
export function poolSizeFrom(value: string | undefined, cores = availableParallelism()): number {
  if (value === undefined || value.trim() === '') return defaultPoolSize(cores);
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) return defaultPoolSize(cores);
  return n === 0 ? 0 : Math.max(POOL_BOUNDS.minSize, Math.min(POOL_BOUNDS.maxSize, n));
}

interface Job {
  req: BotRequest;
  resolve: (r: { action: Action; native: boolean }) => void;
  reject: (e: Error) => void;
  waitTimer: NodeJS.Timeout | null;
}

interface Slot {
  worker: Worker;
  job: Job | null;
  runTimer: NodeJS.Timeout | null;
}

/** Worker threads inherit tsx's loader when the server runs under it; anywhere else (tests) it is added. */
function workerExecArgv(): string[] {
  const hasTsx = process.execArgv.some((a) => a.includes('tsx'));
  return hasTsx ? process.execArgv : [...process.execArgv, '--import', 'tsx'];
}

export class BotPool implements BotRunner {
  private readonly slots: Slot[] = [];
  private readonly queue: Job[] = [];
  private nextJob = 1;
  private closed = false;
  /** Workers replaced after an overrun or a crash, for the logs. */
  replaced = 0;
  /** When recent replacements happened, to stop respawning a worker that cannot start. */
  private recentReplacements: number[] = [];

  constructor(private readonly opts: BotPoolOptions, private readonly log: (msg: string, extra?: unknown) => void = () => undefined) {
    for (let i = 0; i < opts.size; i++) this.slots.push(this.spawn());
  }

  get size(): number {
    return this.slots.length;
  }

  get queued(): number {
    return this.queue.length;
  }

  private spawn(): Slot {
    const worker = new Worker(this.opts.workerUrl ?? new URL('./bot-worker.ts', import.meta.url), {
      execArgv: workerExecArgv(),
      workerData: { calliopeBotWorker: true },
    });
    // A worker that is only waiting must not keep the process alive.
    worker.unref();
    const slot: Slot = { worker, job: null, runTimer: null };
    worker.on('message', (reply: BotReply) => this.onReply(slot, reply));
    worker.on('error', (e) => this.onDeath(slot, e));
    worker.on('exit', (code) => this.onDeath(slot, new Error(`bot worker exited with ${code}`)));
    return slot;
  }

  run(botId: string, input: BetInput, seed: number): Promise<{ action: Action; native: boolean }> {
    if (this.closed) return Promise.reject(new BotPoolError('closed', 'The bot pool is closed'));
    if (this.slots.length === 0) return Promise.reject(new BotPoolError('worker-died', 'No bot workers are running'));
    if (this.queue.length >= this.opts.maxQueue) return Promise.reject(new BotPoolError('queue-full', 'Too many bot decisions waiting'));
    return new Promise((resolve, reject) => {
      const job: Job = { req: { job: this.nextJob++, botId, input, seed }, resolve, reject, waitTimer: null };
      job.waitTimer = setTimeout(() => {
        const i = this.queue.indexOf(job);
        if (i === -1) return;
        this.queue.splice(i, 1);
        reject(new BotPoolError('queue-wait', 'A bot decision waited too long for a worker'));
      }, this.opts.maxWaitMs);
      this.queue.push(job);
      this.pump();
    });
  }

  private pump(): void {
    for (const slot of this.slots) {
      if (slot.job || this.queue.length === 0) continue;
      const job = this.queue.shift()!;
      if (job.waitTimer) clearTimeout(job.waitTimer);
      slot.job = job;
      slot.runTimer = setTimeout(() => this.onOverrun(slot), this.opts.maxRunMs);
      slot.worker.postMessage(job.req);
    }
  }

  private finish(slot: Slot): Job | null {
    const job = slot.job;
    slot.job = null;
    if (slot.runTimer) clearTimeout(slot.runTimer);
    slot.runTimer = null;
    return job;
  }

  private onReply(slot: Slot, reply: BotReply): void {
    // A reply for a job this slot no longer holds (it overran and was given up on) is dropped.
    if (!slot.job || slot.job.req.job !== reply.job) return;
    const job = this.finish(slot)!;
    if (reply.ok) job.resolve({ action: reply.action, native: reply.native });
    else job.reject(new BotPoolError('bot-error', reply.error));
    this.pump();
  }

  /** Swap a dead or stuck worker for a new one. */
  private replace(slot: Slot): void {
    const i = this.slots.indexOf(slot);
    if (i === -1) return;
    slot.worker.removeAllListeners();
    void slot.worker.terminate().catch(() => undefined);
    const now = Date.now();
    this.recentReplacements = this.recentReplacements.filter((t) => now - t < 60_000);
    // Ten in a minute means the workers cannot run at all: stop, and let every decision fall back inline.
    if (this.closed || this.recentReplacements.length >= 10) {
      this.slots.splice(i, 1);
      if (!this.closed && this.slots.length === 0) {
        this.log('every bot worker failed; bot decisions fall back inline');
        for (const job of this.queue.splice(0)) {
          if (job.waitTimer) clearTimeout(job.waitTimer);
          job.reject(new BotPoolError('worker-died', 'No bot workers are running'));
        }
      }
      return;
    }
    this.recentReplacements.push(now);
    this.slots[i] = this.spawn();
    this.replaced++;
  }

  private onOverrun(slot: Slot): void {
    const job = this.finish(slot);
    this.log('a bot worker overran its time and was replaced', { botId: job?.req.botId });
    job?.reject(new BotPoolError('overrun', 'A bot decision took too long'));
    this.replace(slot);
    this.pump();
  }

  private onDeath(slot: Slot, e: Error): void {
    if (!this.slots.includes(slot)) return;
    const job = this.finish(slot);
    this.log('a bot worker died and was replaced', e);
    job?.reject(new BotPoolError('worker-died', e.message));
    this.replace(slot);
    this.pump();
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const job of this.queue.splice(0)) {
      if (job.waitTimer) clearTimeout(job.waitTimer);
      job.reject(new BotPoolError('closed', 'The bot pool is closed'));
    }
    const slots = this.slots.splice(0);
    await Promise.all(slots.map(async (slot) => {
      this.finish(slot)?.reject(new BotPoolError('closed', 'The bot pool is closed'));
      slot.worker.removeAllListeners();
      await slot.worker.terminate().catch(() => undefined);
    }));
  }
}
