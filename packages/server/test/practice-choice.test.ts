import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listVariants } from '@calliope/engine';
import { PRACTICE_LENGTHS, type PracticeChoice } from '@calliope/shared';
import { RoomManager, type ManagerDeps, type RoomRuntime } from '../src/manager.js';
import { elapsedPlayingMs, seatOf, type RoomRecord } from '../src/room.js';
import { as, harness, type Harness } from './app-harness.js';

/** Solo in any game and at a set length: the request, the table it makes, and its clock. */

let h: Harness | null = null;
afterEach(async () => { vi.useRealTimers(); await h?.close(); h = null; });

const solo = (user: string, practice?: unknown, mode = 'solo') =>
  as(h!, user, 'POST', '/api/rooms', { mode, ...(practice === undefined ? {} : { practice }) });

const omaha30: PracticeChoice = { game: 'omaha', length: { kind: 'hands', hands: 30 } };

describe('choosing a game and a length', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });

  it('deals the chosen game at the chosen length, six-handed, against classic bots', async () => {
    h = await harness();
    const res = await solo('ann', omaha30);
    expect(res.statusCode).toBe(200);
    const r = h.manager.get(res.json().code)!.record;
    expect(r.name).toBe('Solo Omaha');
    expect(r.table.seats).toHaveLength(6);
    expect(r.settings).toMatchObject({ variantMode: { kind: 'locked', variantId: 'omaha' }, betting: 'variant-default', end: { kind: 'hands', hands: 30 }, wild: { kind: 'none' } });
    expect(r.settings.rebuys).toEqual({ allowed: true, maxCount: null, untilMinutes: null });
    const bots = Object.values(r.members).filter((m) => m.kind === 'bot');
    expect(bots).toHaveLength(5);
    expect(bots.every((b) => b.bot === undefined)).toBe(true);
    expect(seatOf(r, 'ann')).toBe(0);
  });

  it('deals hold\'em against sharp, and a dealer\'s choice of every game', async () => {
    h = await harness();
    const holdem = h.manager.get((await solo('ann', { game: 'holdem', length: { kind: 'minutes', minutes: 20 } })).json().code)!.record;
    expect(holdem.settings).toMatchObject({ betting: 'no-limit', end: { kind: 'time', minutes: 20 } });
    expect(Object.values(holdem.members).filter((m) => m.bot === 'sharp')).toHaveLength(5);

    const dc = h.manager.get((await solo('ann', { game: 'dealers-choice', length: { kind: 'open' } })).json().code)!.record;
    expect(dc.name).toBe('Solo dealer\'s choice');
    expect(dc.settings.variantMode).toMatchObject({ kind: 'dealers-choice' });
    expect(dc.settings.variantMode.kind === 'dealers-choice' && dc.settings.variantMode.allowed).toEqual(listVariants().map((v) => v.id));
    expect(dc.settings.end).toEqual({ kind: 'last-standing' });
  });

  it('refuses an unknown game, a game for a friends\' table, anything but hold\'em for the trainer, and a length off the list', async () => {
    h = await harness();
    expect((await solo('ann', { game: 'canasta', length: { kind: 'open' } })).json().error.code).toBe('bad-practice');
    expect((await as(h, 'ann', 'POST', '/api/rooms', { practice: omaha30 })).json().error.code).toBe('bad-practice');
    expect((await solo('ann', omaha30, 'trainer')).json().error.code).toBe('bad-practice');
    expect((await solo('ann', { game: 'omaha', length: { kind: 'hands', hands: 40 } })).statusCode).toBe(400);
    expect((await solo('ann', { game: 'omaha', length: { kind: 'minutes', minutes: 45 } })).statusCode).toBe(400);
    expect(h.manager.rooms.size).toBe(0);
    // The trainer takes a length.
    const trainer = await solo('ann', { game: 'holdem', length: { kind: 'hands', hands: 12 } }, 'trainer');
    expect(h.manager.get(trainer.json().code)!.record.settings.end).toEqual({ kind: 'hands', hands: 12 });
  });

  it('takes every length on the list', async () => {
    h = await harness({ policy: { maxPracticeTablesPerPerson: 10 } });
    for (const length of PRACTICE_LENGTHS) expect((await solo('ann', { game: 'razz', length })).statusCode).toBe(200);
  });
});

describe('a tab left open since the lengths were 10, 25 and 50', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });

  it.each([[10, 12], [25, 30], [50, 48]])('is dealt its game when it asks for %i hands, at %i', async (old, hands) => {
    h = await harness({ policy: { maxPracticeTablesPerPerson: 10 } });
    const made = await solo('ann', { game: 'omaha', length: { kind: 'hands', hands: old } });
    expect(made.statusCode).toBe(200);
    const r = h.manager.get(made.json().code)!.record;
    expect(r.name).toBe('Solo Omaha');
    expect(r.settings.end).toEqual({ kind: 'hands', hands });
    // The same table the new number asks for, so a click from each is one table.
    expect((await solo('ann', { game: 'omaha', length: { kind: 'hands', hands } })).json().code).toBe(r.code);
    const trainer = await solo('ann', { game: 'holdem', length: { kind: 'hands', hands: old } }, 'trainer');
    expect(h.manager.get(trainer.json().code)!.record.settings.end).toEqual({ kind: 'hands', hands });
  });
});

describe('a double click', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });

  it('lands two of the same request on one table', async () => {
    h = await harness();
    const [a, b] = await Promise.all([solo('ann', omaha30), solo('ann', omaha30)]);
    expect(a.json().code).toBe(b.json().code);
    expect((await solo('ann', omaha30)).json().code).toBe(a.json().code);
  });

  it('makes two tables of two different choices, within the quota', async () => {
    h = await harness({ policy: { maxPracticeTablesPerPerson: 2 } });
    const [a, b] = await Promise.all([solo('ann', omaha30), solo('ann', { ...omaha30, game: 'razz' })]);
    expect(a.json().code).not.toBe(b.json().code);
    // A different length is a different table too, and the quota still holds.
    const c = await solo('ann', { ...omaha30, length: { kind: 'hands', hands: 12 } });
    expect(c.json().error.code).toBe('too-many-practice');
  });

  it('reads no choice as hold\'em with no set length', async () => {
    h = await harness();
    const [a, b] = await Promise.all([solo('ann'), solo('ann', { game: 'holdem', length: { kind: 'open' } })]);
    expect(a.json().code).toBe(b.json().code);
    expect(h.manager.get(a.json().code)!.record.practiceKey).toBe('solo:holdem:open');
  });
});

describe('six seats', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });

  it('has no open seat to fill, and keeps six through a switch to a six-player game', async () => {
    h = await harness();
    const code = (await solo('ann', { game: 'holdem', length: { kind: 'open' } })).json().code as string;
    const rt = h.manager.get(code)!;
    const ann = { userId: 'ann', send: () => undefined };
    expect(() => h!.manager.handle(rt, 'ann', { type: 'host', command: { kind: 'fill-bots', count: 2 } }, ann)).toThrow(/Every seat is taken/);
    h.manager.handle(rt, 'ann', { type: 'host', command: { kind: 'set-settings', settings: { variantMode: { kind: 'locked', variantId: 'badugi' } } } }, ann);
    expect(rt.record.table.config.maxSeats).toBe(6);
    expect(rt.record.table.seats).toHaveLength(6);
    // A bot taken out comes back as the rule says: classic, now the table is not hold'em.
    const bot = Object.values(rt.record.members).find((m) => m.kind === 'bot')!;
    h.manager.handle(rt, 'ann', { type: 'host', command: { kind: 'remove-player', playerId: bot.id } }, ann);
    h.manager.handle(rt, 'ann', { type: 'host', command: { kind: 'fill-bots', count: 3 } }, ann);
    expect(rt.record.table.seats.filter(Boolean)).toHaveLength(6);
    expect(Object.values(rt.record.members).filter((m) => m.bot === 'sharp')).toHaveLength(0);
  });
});

// ---------- the clock while the table waits for its owner ----------

const deps = (redis: Map<string, RoomRecord>): ManagerDeps => ({
  persist: async (r) => { redis.set(r.code, JSON.parse(JSON.stringify(r)) as RoomRecord); },
  forget: async (r) => { redis.delete(r.code); },
  onRoomCancelled: async () => undefined,
  onRoomCreated: async () => undefined,
  onRoomStarted: async () => undefined,
  onHandSettled: async () => undefined,
  onNightEnded: async () => undefined,
  publicUrl: 'http://test',
  log: () => undefined,
});

const MIN = 60_000;

describe('the clock at a practice table', () => {
  beforeEach(() => { vi.useFakeTimers(); });

  async function timed(redis = new Map<string, RoomRecord>()): Promise<{ m: RoomManager; rt: RoomRuntime }> {
    const m = new RoomManager(deps(redis));
    // Razz, so the bots are classic and decide inline at once.
    const rec = await m.startPractice({ id: 'ann', name: 'Ann' }, { mode: 'solo', code: 'CLOCKS', quota: null, choice: { game: 'razz', length: { kind: 'minutes', minutes: 20 } } });
    return { m, rt: m.get(rec.code)! };
  }
  const ann = { userId: 'ann', send: () => undefined };
  const until = (rt: RoomRuntime, done: (r: RoomRecord) => boolean): void => {
    for (let t = 0; t < 30 * MIN; t += 250) { if (done(rt.record)) return; vi.advanceTimersByTime(250); }
    throw new Error('gave up');
  };

  it('stops once the hand in progress settles while the owner sits out, and starts when they sit back in', async () => {
    const { m, rt } = await timed();
    void m.handle(rt, 'ann', { type: 'sit-out', out: true }, ann);
    until(rt, (r) => r.table.hand === null);
    const stopped = elapsedPlayingMs(rt.record, Date.now());
    expect(rt.record.clock.held).toBe(true);
    vi.advanceTimersByTime(15 * MIN);
    expect(elapsedPlayingMs(rt.record, Date.now())).toBe(stopped);
    expect(m.view(rt, 'ann').clock.running).toBe(false);
    void m.handle(rt, 'ann', { type: 'sit-out', out: false }, ann);
    expect(rt.record.clock.held).toBe(false);
    vi.advanceTimersByTime(MIN);
    expect(elapsedPlayingMs(rt.record, Date.now())).toBe(stopped + MIN);
    expect(rt.record.phase).not.toBe('ended');
  });

  it('stops while the owner is out of chips, and starts on the re-buy', async () => {
    const { m, rt } = await timed();
    // At the table: an absent player who times out twice is sat out, and a re-buy does not undo that.
    m.connect(rt, ann);
    until(rt, (r) => r.table.hand === null && r.hands.length >= 1);
    // Out of chips between hands, and nothing else keeps Ann from playing.
    expect(rt.record.table.seats[0]).toMatchObject({ playerId: 'ann', sittingOut: false });
    expect(rt.record.clock.held).toBe(false);
    rt.record.table.seats[0]!.stack = 0;
    (m as unknown as { afterChange(x: RoomRuntime): void }).afterChange(rt);
    expect(rt.record.clock.held).toBe(true);
    const stopped = elapsedPlayingMs(rt.record, Date.now());
    vi.advanceTimersByTime(10 * MIN);
    expect(elapsedPlayingMs(rt.record, Date.now())).toBe(stopped);
    expect(rt.record.table.hand).toBeNull();
    void m.handle(rt, 'ann', { type: 'rebuy' }, ann);
    expect(rt.record.clock.held).toBe(false);
    vi.advanceTimersByTime(2000);
    expect(rt.record.table.hand).not.toBeNull();
    expect(elapsedPlayingMs(rt.record, Date.now())).toBe(stopped + 2000);
  });

  it('leaves a pause the host asked for alone', async () => {
    const { m, rt } = await timed();
    void m.handle(rt, 'ann', { type: 'sit-out', out: true }, ann);
    until(rt, (r) => r.table.hand === null);
    void m.handle(rt, 'ann', { type: 'host', command: { kind: 'pause' } }, ann);
    const stopped = elapsedPlayingMs(rt.record, Date.now());
    // Sitting back in during the pause does not start the clock.
    void m.handle(rt, 'ann', { type: 'sit-out', out: false }, ann);
    vi.advanceTimersByTime(5 * MIN);
    expect(rt.record.phase).toBe('paused');
    expect(elapsedPlayingMs(rt.record, Date.now())).toBe(stopped);
    void m.handle(rt, 'ann', { type: 'host', command: { kind: 'start' } }, ann);
    vi.advanceTimersByTime(MIN);
    expect(elapsedPlayingMs(rt.record, Date.now())).toBe(stopped + MIN);
  });

  it('stays stopped across a restart during the hold', async () => {
    const redis = new Map<string, RoomRecord>();
    const { m, rt } = await timed(redis);
    void m.handle(rt, 'ann', { type: 'sit-out', out: true }, ann);
    until(rt, (r) => r.table.hand === null);
    await Promise.resolve();
    const stopped = elapsedPlayingMs(rt.record, Date.now());
    for (const x of m.rooms.values()) if (x.timer) clearTimeout(x.timer);

    vi.setSystemTime(Date.now() + 30 * MIN);
    const m2 = new RoomManager(deps(redis));
    m2.restore([JSON.parse(JSON.stringify(redis.get('CLOCKS'))) as RoomRecord]);
    const rt2 = m2.get('CLOCKS')!;
    expect(elapsedPlayingMs(rt2.record, Date.now())).toBe(stopped);
    void m2.handle(rt2, 'ann', { type: 'sit-out', out: false }, ann);
    vi.advanceTimersByTime(MIN);
    expect(elapsedPlayingMs(rt2.record, Date.now())).toBe(stopped + MIN);
    expect(rt2.record.phase).not.toBe('ended');
  });
});
