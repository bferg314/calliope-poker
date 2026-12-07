import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Action, BetInput } from '@calliope/engine';
import type { BotRunner } from '../src/bot-pool.js';
import { RoomManager, type Client, type ManagerDeps, type RoomRuntime } from '../src/manager.js';

/** A pool whose answers the test hands out by hand. */
class FakePool implements BotRunner {
  calls: { botId: string; input: BetInput; resolve: (a: { action: Action; native: boolean }) => void; reject: (e: Error) => void }[] = [];
  run(botId: string, input: BetInput): Promise<{ action: Action; native: boolean }> {
    return new Promise((resolve, reject) => this.calls.push({ botId, input, resolve, reject }));
  }
  async close(): Promise<void> {}
}

/** The passive answer to a decision: check if free, otherwise call. */
const passive = (input: BetInput): Action => (input.legal.canCheck ? { type: 'check' } : { type: 'call' });

let pool: FakePool;
let manager: RoomManager;
let rt: RoomRuntime;
const host: Client = { userId: 'host', send: () => undefined };

beforeEach(async () => {
  vi.useFakeTimers();
  pool = new FakePool();
  const deps: ManagerDeps = {
    persist: async () => undefined,
    forget: async () => undefined,
    onRoomCancelled: async () => undefined,
    onRoomCreated: async () => undefined,
    onRoomStarted: async () => undefined,
    onHandSettled: async () => undefined,
    onNightEnded: async () => undefined,
    publicUrl: 'http://test',
    log: () => undefined,
    bots: pool,
  };
  manager = new RoomManager(deps);
  const record = await manager.create({ id: 'host', name: 'Host' }, { settings: { autoDeal: true, settleSeconds: 2 } });
  rt = manager.get(record.code)!;
  manager.connect(rt, host);
  // Heads-up: a sharp bot against the host, so the test controls one side.
  manager.handle(rt, 'host', { type: 'host', command: { kind: 'add-bot', seat: 0, personality: 'tight', bot: 'sharp' } }, host);
  manager.handle(rt, 'host', { type: 'sit', seat: 1 }, host);
  manager.handle(rt, 'host', { type: 'host', command: { kind: 'start' } }, host);
});

afterEach(() => {
  if (rt.timer) clearTimeout(rt.timer);
  vi.useRealTimers();
});

const actor = (): number | null => rt.record.table.hand?.round.actor ?? null;
const stage = (): string | undefined => rt.record.table.hand?.stage;
const actions = (): number => rt.record.table.hand?.log.filter((e) => e.kind === 'action').length ?? 0;

/** Run the clock until the bot has asked the pool and is waiting, or the host must act. */
async function untilAsked(): Promise<void> {
  for (let i = 0; i < 50; i++) {
    if (pool.calls.length && rt.botPending) return;
    if (actor() === 1) manager.handle(rt, 'host', { type: 'action', action: passiveHost() }, host);
    await vi.advanceTimersByTimeAsync(500);
  }
  throw new Error('the bot never asked the pool');
}

function passiveHost(): Action {
  const h = rt.record.table.hand!;
  const p = h.players[1]!;
  return p.streetBet === h.round.currentBet ? { type: 'check' } : { type: 'call' };
}

/** Hand the latest request its passive answer and let it land. */
async function answer(i = pool.calls.length - 1): Promise<void> {
  const c = pool.calls[i]!;
  c.resolve({ action: passive(c.input), native: true });
  await vi.advanceTimersByTimeAsync(0);
}

describe('bot decisions in the worker pool', () => {
  it('asks the pool for sharp\'s bets and applies the answer through the reducer', async () => {
    await untilAsked();
    expect(pool.calls[0]!.botId).toBe('sharp:tight');
    const before = actions();
    await answer();
    expect(actions()).toBe(before + 1);
    expect(rt.botPending).toBeNull();
  });

  it('asks once per decision, however often the timer fires', async () => {
    await untilAsked();
    // Something unrelated to the table: a broadcast re-arms the timers.
    manager.connect(rt, { userId: 'host', send: () => undefined });
    await vi.advanceTimersByTimeAsync(5000);
    expect(pool.calls).toHaveLength(1);
  });

  it('drops a late answer once the same seat has acted again', async () => {
    await untilAsked();
    const stale = pool.calls[0]!;
    // A settings change moves the table on: the request is void and the bot is asked again.
    manager.handle(rt, 'host', { type: 'host', command: { kind: 'set-settings', settings: { actionSeconds: 40 } } }, host);
    expect(rt.botPending).toBeNull();
    await untilAsked();
    expect(pool.calls).toHaveLength(2);
    await answer(1);
    // Play on until the bot faces another decision.
    await untilAsked();
    const n = pool.calls.length;
    const before = JSON.stringify(rt.record.table);
    stale.resolve({ action: { type: 'fold' }, native: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(JSON.stringify(rt.record.table)).toBe(before);
    expect(pool.calls).toHaveLength(n);
    expect(rt.botPending).not.toBeNull();
  });

  it('falls back to the classic bot inline when the pool fails, and only once', async () => {
    await untilAsked();
    const before = actions();
    pool.calls[0]!.reject(new Error('overrun'));
    await vi.advanceTimersByTimeAsync(0);
    expect(actions()).toBe(before + 1);
    // A second settlement of the same request (it cannot happen with a real promise, but a bug could try) changes nothing.
    const after = JSON.stringify(rt.record.table);
    pool.calls[0]!.resolve({ action: { type: 'fold' }, native: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(JSON.stringify(rt.record.table)).toBe(after);
  });

  it('times the seat out when the answer is illegal, as an inline bot does', async () => {
    await untilAsked();
    pool.calls[0]!.resolve({ action: { type: 'raise', to: 1 }, native: true });
    await vi.advanceTimersByTimeAsync(0);
    const last = rt.record.table.hand!.log.filter((e) => e.seat === 0).at(-1)!;
    expect(last.text).toMatch(/ran out of time|folds|checks/);
    expect(rt.botPending).toBeNull();
  });

  it('finishes the hand after "pause after this hand", and deals no other', async () => {
    await untilAsked();
    manager.handle(rt, 'host', { type: 'host', command: { kind: 'pause' } }, host);
    expect(rt.record.phase).toBe('paused');
    // The pause does not move the table, so the answer still counts.
    const before = actions();
    await answer();
    expect(actions()).toBe(before + 1);
    for (let i = 0; i < 60 && stage() !== undefined; i++) {
      if (rt.botPending && pool.calls.length) await answer();
      if (actor() === 1) manager.handle(rt, 'host', { type: 'action', action: passiveHost() }, host);
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(rt.record.table.hand).toBeNull();
    const hands = rt.record.hands.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(rt.record.hands.length).toBe(hands);
  });

  it('plays out the final hand, then ends the night, and ignores anything late', async () => {
    await untilAsked();
    manager.handle(rt, 'host', { type: 'host', command: { kind: 'end-night' } }, host);
    expect(rt.record.phase).toBe('final-hand');
    await answer();
    for (let i = 0; i < 60 && rt.record.phase !== 'ended'; i++) {
      if (rt.botPending && pool.calls.length) await answer();
      if (actor() === 1) manager.handle(rt, 'host', { type: 'action', action: passiveHost() }, host);
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(rt.record.phase).toBe('ended');
    const ended = JSON.stringify(rt.record);
    for (const c of pool.calls) c.resolve({ action: { type: 'fold' }, native: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(JSON.stringify(rt.record)).toBe(ended);
  });

  it('ignores an answer for a room that has left memory', async () => {
    await untilAsked();
    const before = JSON.stringify(rt.record.table);
    manager.rooms.delete(rt.record.code);
    await answer();
    expect(JSON.stringify(rt.record.table)).toBe(before);
  });

  it('keeps classic bots and sharp\'s other games inline', async () => {
    manager.handle(rt, 'host', { type: 'host', command: { kind: 'add-bot', seat: 2, personality: 'loose' } }, host);
    await untilAsked();
    expect(pool.calls.every((c) => c.botId === 'sharp:tight')).toBe(true);
  });
});
