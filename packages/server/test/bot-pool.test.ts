import { afterEach, describe, expect, it } from 'vitest';
import { betInput, createTable, reduce, seededDeck, type BetInput } from '@calliope/engine';
import { BotPool, BotPoolError, defaultPoolSize, poolSizeFrom } from '../src/bot-pool.js';
import { runRequest } from '../src/bot-run.js';

function input(): BetInput {
  let s = createTable({ maxSeats: 6, variantMode: { kind: 'locked', variantId: 'holdem' }, betting: 'no-limit', blinds: { small: 5, big: 10 } });
  for (let i = 0; i < 4; i++) s = reduce(s, { type: 'sit', seat: i, player: { id: `b${i}`, name: `B${i}`, kind: 'bot' }, stack: 1000 }).state;
  s = reduce(s, { type: 'start-hand', deck: seededDeck(4) }).state;
  return betInput(s, s.hand!.round.actor!)!;
}

const pools: BotPool[] = [];
const pool = (opts: Partial<ConstructorParameters<typeof BotPool>[0]> = {}): BotPool => {
  const p = new BotPool({ size: 1, maxQueue: 8, maxWaitMs: 5000, maxRunMs: 5000, ...opts });
  pools.push(p);
  return p;
};
afterEach(async () => {
  for (const p of pools.splice(0)) await p.close();
});

const fixture = (name: string): URL => new URL(`./fixtures/${name}`, import.meta.url);

describe('pool size', () => {
  it('defaults to two workers on a four-core host, and one on a small one', () => {
    expect(defaultPoolSize(4)).toBe(2);
    expect(defaultPoolSize(16)).toBe(2);
    expect(defaultPoolSize(2)).toBe(1);
    expect(defaultPoolSize(1)).toBe(1);
  });

  it('takes BOT_WORKERS within bounds, 0 to turn the pool off', () => {
    expect(poolSizeFrom(undefined, 4)).toBe(2);
    expect(poolSizeFrom('', 4)).toBe(2);
    expect(poolSizeFrom('3', 4)).toBe(3);
    expect(poolSizeFrom('0', 4)).toBe(0);
    expect(poolSizeFrom('99', 4)).toBe(8);
    expect(poolSizeFrom('two', 4)).toBe(2);
    expect(poolSizeFrom('-1', 4)).toBe(2);
  });
});

describe('the bot pool', () => {
  it('makes the same decision in a worker as inline, from the same seed', async () => {
    const p = pool({ size: 2 });
    const i = input();
    for (const seed of [1, 2, 3, 4_000_000_000]) {
      for (const botId of ['sharp:tight', 'sharp:aggressive', 'classic:loose']) {
        const inline = runRequest({ job: 0, botId, input: i, seed });
        const got = await p.run(botId, i, seed);
        expect(inline.ok).toBe(true);
        if (inline.ok) expect(got).toEqual({ action: inline.action, native: inline.native });
      }
    }
  }, 30_000);

  it('passes on a bot\'s own error as a failure', async () => {
    await expect(pool().run('nobody:here', input(), 1)).rejects.toMatchObject({ code: 'bot-error' });
  }, 30_000);

  it('gives up on a worker that overruns, and replaces it', async () => {
    const p = pool({ maxRunMs: 300, workerUrl: fixture('silent-worker.ts') });
    await expect(p.run('sharp:tight', input(), 1)).rejects.toMatchObject({ code: 'overrun' });
    expect(p.replaced).toBe(1);
    expect(p.size).toBe(1);
  }, 30_000);

  it('replaces a worker that dies mid-decision', async () => {
    const p = pool({ workerUrl: fixture('dying-worker.ts') });
    await expect(p.run('sharp:tight', input(), 1)).rejects.toMatchObject({ code: 'worker-died' });
    expect(p.replaced).toBeGreaterThanOrEqual(1);
  }, 30_000);

  it('bounds the queue and the wait in it', async () => {
    const p = pool({ maxQueue: 2, maxWaitMs: 200, maxRunMs: 2000, workerUrl: fixture('silent-worker.ts') });
    const first = p.run('sharp:tight', input(), 1); // goes to the worker and is never answered
    // Let the worker take it before queueing more.
    await new Promise((r) => setTimeout(r, 20));
    const a = p.run('sharp:tight', input(), 2);
    const b = p.run('sharp:tight', input(), 3);
    await expect(p.run('sharp:tight', input(), 4)).rejects.toMatchObject({ code: 'queue-full' });
    await expect(a).rejects.toMatchObject({ code: 'queue-wait' });
    await expect(b).rejects.toMatchObject({ code: 'queue-wait' });
    await expect(first).rejects.toMatchObject({ code: 'overrun' });
  }, 30_000);

  it('rejects everything once closed', async () => {
    const p = pool();
    await p.close();
    await expect(p.run('sharp:tight', input(), 1)).rejects.toBeInstanceOf(BotPoolError);
  });
});
