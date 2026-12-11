import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostCommand, RoomPhase, RoomSettings } from '@calliope/shared';
import { RoomManager, type ManagerDeps, type RoomRuntime } from '../src/manager.js';
import { handsDealt, type RoomRecord } from '../src/room.js';

/**
 * A night that ends after a number of hands, played by bots on fake timers.
 * The host watches without a seat, so nothing waits on a person.
 */

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const host = { userId: 'h', send: () => undefined };

function manager(redis: Map<string, RoomRecord>): RoomManager {
  const deps: ManagerDeps = {
    persist: async (r) => { redis.set(r.code, JSON.parse(JSON.stringify(r)) as RoomRecord); },
    forget: async (r) => { redis.delete(r.code); },
    onRoomCancelled: async () => undefined,
    onRoomCreated: async () => undefined,
    onRoomStarted: async () => undefined,
    onHandSettled: async () => undefined,
    onNightEnded: async () => undefined,
    publicUrl: 'http://test',
    log: () => undefined,
  };
  return new RoomManager(deps);
}

const command = (m: RoomManager, rt: RoomRuntime, cmd: HostCommand): void => {
  void m.handle(rt, 'h', { type: 'host', command: cmd }, host);
};

/** A friends' table of three classic bots, ending after `hands` hands. */
async function table(m: RoomManager, hands: number, settings: Partial<RoomSettings> = {}): Promise<RoomRuntime> {
  const record = await m.create({ id: 'h', name: 'Host' }, { settings: { ...settings, end: { kind: 'hands', hands }, settleSeconds: 2 } });
  const rt = m.get(record.code)!;
  for (const seat of [0, 1, 2]) command(m, rt, { kind: 'add-bot', seat, personality: 'station' });
  command(m, rt, { kind: 'start' });
  return rt;
}

/** Run the table's timers until `done` holds, or fail after a long while. */
function playUntil(rt: RoomRuntime, done: (r: RoomRecord) => boolean, limitMs = 30 * 60_000): void {
  for (let t = 0; t < limitMs; t += 250) {
    if (done(rt.record)) return;
    vi.advanceTimersByTime(250);
  }
  throw new Error(`gave up waiting; phase ${rt.record.phase}, hands ${rt.record.hands.length}`);
}

/** Record the phase each time a new hand appears on the table. */
function watchDeals(rt: RoomRuntime): Map<number, RoomPhase> {
  const seen = new Map<number, RoomPhase>();
  const tick = (): void => {
    const r = rt.record;
    if (r.table.hand && r.table.hand.stage !== 'settled' && !seen.has(handsDealt(r))) seen.set(handsDealt(r), r.phase);
  };
  const orig = rt.clients;
  // Every change is broadcast; a fake client sees each one.
  orig.add({ userId: 'h', send: tick });
  return seen;
}

/** Bring the room back as a restart would, from what Redis holds, after a gap long enough to count as downtime. */
function restart(redis: Map<string, RoomRecord>, code: string): { m: RoomManager; rt: RoomRuntime } {
  const saved = JSON.parse(JSON.stringify(redis.get(code))) as RoomRecord;
  vi.advanceTimersByTime(0);
  vi.setSystemTime(Date.now() + 5 * 60_000);
  const m = manager(redis);
  m.restore([saved]);
  return { m, rt: m.get(code)! };
}

describe('a night of so many hands', () => {
  it('marks the last hand as it is dealt, and ends when it settles', async () => {
    const m = manager(new Map());
    const rt = await table(m, 3);
    const deals = watchDeals(rt);
    playUntil(rt, (r) => r.phase === 'ended');
    expect(rt.record.hands).toHaveLength(3);
    expect(rt.record.report!.handsPlayed).toBe(3);
    expect(deals.get(1)).toBe('playing');
    expect(deals.get(2)).toBe('playing');
    expect(deals.get(3)).toBe('final-hand');
  });

  it('counts settled hands, not the dealer\'s choice picks before them', async () => {
    const m = manager(new Map());
    const rt = await table(m, 3, { variantMode: { kind: 'dealers-choice', allowed: ['holdem', 'omaha', 'stud7'] } });
    const deals = watchDeals(rt);
    playUntil(rt, (r) => r.phase === 'ended');
    expect(rt.record.hands).toHaveLength(3);
    expect(deals.get(3)).toBe('final-hand');
    expect(deals.get(2)).toBe('playing');
  });

  it('tells the table which hand of how many it is on', async () => {
    const m = manager(new Map());
    const rt = await table(m, 5);
    playUntil(rt, (r) => r.hands.length === 2 && r.table.hand?.stage === 'settled');
    // A settled hand on screen keeps its own number.
    expect(m.view(rt, 'h')).toMatchObject({ handCount: 2, handsPlayed: 2, handsLimit: 5 });
    playUntil(rt, (r) => r.hands.length === 2 && !!r.table.hand && r.table.hand.stage !== 'settled');
    expect(m.view(rt, 'h')).toMatchObject({ handCount: 2, handsPlayed: 3, handsLimit: 5 });
  });

  describe('across a restart', () => {
    const cases: [string, Partial<RoomSettings>, (r: RoomRecord) => boolean][] = [
      ['during a dealer\'s choice pick', { variantMode: { kind: 'dealers-choice', allowed: ['holdem', 'omaha'] } },
        (r) => r.hands.length === 2 && r.table.hand?.stage === 'choosing'],
      ['during the last hand\'s betting', {},
        (r) => r.hands.length === 2 && r.table.hand?.stage === 'betting'],
      ['while the last hand is on screen, settled', {},
        (r) => r.hands.length === 3 && r.table.hand?.stage === 'settled'],
      ['between the last two hands', {},
        (r) => r.hands.length === 2 && r.table.hand === null],
    ];
    for (const [when, settings, at] of cases) {
      it(`never deals past the cap ${when}`, async () => {
        const redis = new Map<string, RoomRecord>();
        const first = manager(redis);
        const rt0 = await table(first, 3, settings);
        playUntil(rt0, at);
        await Promise.resolve();
        const code = rt0.record.code;
        // The first server dies here: its timers go with it.
        for (const rt of first.rooms.values()) if (rt.timer) clearTimeout(rt.timer);
        first.rooms.clear();

        const { m, rt } = restart(redis, code);
        expect(rt.record.phase).toBe('paused');
        command(m, rt, { kind: 'start' });
        if (rt.record.table.hand && rt.record.table.hand.stage !== 'settled') {
          // The last hand is marked again, from the count.
          expect(rt.record.phase).toBe('final-hand');
        }
        playUntil(rt, (r) => r.phase === 'ended');
        expect(rt.record.hands).toHaveLength(3);
      });
    }
  });

  it('ends after the hand in progress when the cap is lowered under it', async () => {
    const m = manager(new Map());
    const rt = await table(m, 20);
    playUntil(rt, (r) => r.hands.length === 3 && r.table.hand?.stage === 'betting');
    command(m, rt, { kind: 'set-settings', settings: { end: { kind: 'hands', hands: 2 } } });
    expect(rt.record.phase).toBe('final-hand');
    playUntil(rt, (r) => r.phase === 'ended');
    expect(rt.record.hands).toHaveLength(4);
  });

  it('ends at once when the cap is lowered between hands', async () => {
    const m = manager(new Map());
    const rt = await table(m, 20);
    playUntil(rt, (r) => r.hands.length === 2 && r.table.hand === null);
    command(m, rt, { kind: 'set-settings', settings: { end: { kind: 'hands', hands: 1 } } });
    expect(rt.record.phase).toBe('ended');
    expect(rt.record.hands).toHaveLength(2);
  });

  describe('extending', () => {
    it('adds hands, and takes back a last hand the cap called', async () => {
      const m = manager(new Map());
      const rt = await table(m, 2);
      playUntil(rt, (r) => r.phase === 'final-hand' && r.table.hand?.stage === 'betting');
      command(m, rt, { kind: 'extend', hands: 2 });
      expect(rt.record.settings.end).toEqual({ kind: 'hands', hands: 4 });
      expect(rt.record.phase).toBe('playing');
      playUntil(rt, (r) => r.phase === 'ended');
      expect(rt.record.hands).toHaveLength(4);
    });

    it('does not take back an end the host asked for', async () => {
      const m = manager(new Map());
      const rt = await table(m, 10);
      playUntil(rt, (r) => r.hands.length === 1 && r.table.hand?.stage === 'betting');
      command(m, rt, { kind: 'end-night' });
      expect(rt.record.phase).toBe('final-hand');
      command(m, rt, { kind: 'extend', hands: 5 });
      expect(rt.record.phase).toBe('final-hand');
      playUntil(rt, (r) => r.phase === 'ended');
      expect(rt.record.hands).toHaveLength(2);
    });

    it('does not take back the server closing the table', async () => {
      const m = manager(new Map());
      const rt = await table(m, 2);
      playUntil(rt, (r) => r.phase === 'final-hand' && r.table.hand?.stage === 'betting');
      await m.close(rt, 'admin');
      command(m, rt, { kind: 'extend', hands: 5 });
      expect(rt.record.phase).toBe('final-hand');
    });

    it('refuses the wrong unit, both units, neither, and more than 500 hands', async () => {
      const m = manager(new Map());
      const rt = await table(m, 495);
      const tryExtend = (cmd: object): unknown => m.handle(rt, 'h', { type: 'host', command: { kind: 'extend', ...cmd } } as never, host);
      expect(() => tryExtend({ minutes: 15 })).toThrow(/Add hands instead/);
      expect(() => tryExtend({ minutes: 15, hands: 5 })).toThrow(/not both/);
      expect(() => tryExtend({})).toThrow(/not both/);
      expect(() => tryExtend({ hands: 6 })).toThrow(/500 hands at most/);
      tryExtend({ hands: 5 });
      expect(rt.record.settings.end).toEqual({ kind: 'hands', hands: 500 });

      const timed = await m.create({ id: 'h', name: 'Host' }, { settings: { end: { kind: 'time', minutes: 60 } } });
      const trt = m.get(timed.code)!;
      expect(() => m.handle(trt, 'h', { type: 'host', command: { kind: 'extend', hands: 5 } }, host)).toThrow(/Add minutes instead/);
    });
  });

  it('does not count hands the owner of a practice table sits out', async () => {
    const m = manager(new Map());
    const rec = await m.startPractice({ id: 'h', name: 'Host' }, { mode: 'solo', code: 'SOLOAB', quota: null });
    const rt = m.get(rec.code)!;
    command(m, rt, { kind: 'set-settings', settings: { end: { kind: 'hands', hands: 3 }, settleSeconds: 2 } });
    void m.handle(rt, 'h', { type: 'sit-out', out: true }, host);
    // The hand in progress plays out without the owner; nothing after it.
    playUntil(rt, (r) => r.table.hand === null);
    const settled = rt.record.hands.length;
    vi.advanceTimersByTime(10 * 60_000);
    expect(rt.record.hands.length).toBe(settled);
    expect(rt.record.phase).toBe('playing');
  });
});
