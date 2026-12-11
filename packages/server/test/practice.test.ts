import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { instancePolicySchema, DEFAULT_INSTANCE_POLICY, PRACTICE_BOT_STYLES, type ServerMessage } from '@calliope/shared';
import { seatOf } from '../src/room.js';
import { as, harness, type Harness } from './app-harness.js';

let h: Harness | null = null;
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
afterEach(async () => { vi.useRealTimers(); await h?.close(); h = null; });

/** Past the window in which a second click lands on the table the first one made. */
const later = (): void => { vi.setSystemTime(Date.now() + 11_000); };

const start = (user: string, mode: 'solo' | 'trainer' = 'solo', ip?: string) => as(h!, user, 'POST', '/api/rooms', { mode }, ip);

describe('starting a practice table', () => {
  it('opens, seats the owner and five sharp bots, and starts dealing', async () => {
    h = await harness();
    const res = await start('ann');
    expect(res.statusCode).toBe(200);
    const { code } = res.json() as { code: string };
    const r = h.manager.get(code)!.record;
    expect(r.mode).toBe('solo');
    expect(r.phase).toBe('playing');
    expect(r.name).toBe("Solo Texas Hold'em");
    expect(r.table.seats).toHaveLength(6);
    expect(seatOf(r, 'ann')).toBe(0);
    const bots = Object.values(r.members).filter((m) => m.kind === 'bot');
    expect(bots.map((b) => b.personality)).toEqual([...PRACTICE_BOT_STYLES]);
    expect(bots.every((b) => b.bot === 'sharp')).toBe(true);
    expect(r.settings).toMatchObject({ variantMode: { kind: 'locked', variantId: 'holdem' }, wild: { kind: 'none' }, betting: 'no-limit', end: { kind: 'last-standing' } });
    expect(r.settings.chips.buyInValue).toBe(0);
    expect(h.db.get(code)).toMatchObject({ mode: 'solo', hostId: 'ann', cancelled: false });
    expect(h.redis.get(code)!.mode).toBe('solo');
  });

  it('gives the trainer more time to think', async () => {
    h = await harness();
    const { code } = (await start('ann', 'trainer')).json() as { code: string };
    const r = h.manager.get(code)!.record;
    expect(r.mode).toBe('trainer');
    expect(r.settings.actionSeconds).toBe(60);
  });

  it('lands a double click on one table', async () => {
    h = await harness();
    const [a, b] = await Promise.all([start('ann'), start('ann')]);
    expect(a.json().code).toBe(b.json().code);
    // And a click just after the first one finished.
    const c = await start('ann');
    expect(c.json().code).toBe(a.json().code);
    expect([...h.manager.rooms.values()].filter((rt) => rt.record.hostId === 'ann')).toHaveLength(1);
  });

  it('throws away a table that failed half-way, so it uses up no quota', async () => {
    h = await harness({ policy: { maxPracticeTablesPerPerson: 1 } });
    h.failPersist.count = 1;
    const res = await start('ann');
    expect(res.statusCode).toBe(500);
    expect(h.manager.rooms.size).toBe(0);
    expect(h.redis.size).toBe(0);
    expect([...h.db.values()].every((r) => r.cancelled)).toBe(true);
    // The quota slot is still free.
    expect((await start('ann')).statusCode).toBe(200);
  });

  it('is open to anyone with a name, even where only hosts open tables', async () => {
    h = await harness({ policy: { openTo: 'hosts' } });
    expect((await as(h, 'ann', 'POST', '/api/rooms', {})).statusCode).toBe(403);
    expect((await start('ann')).statusCode).toBe(200);
    expect((await as(h, null, 'POST', '/api/rooms', { mode: 'solo' })).statusCode).toBe(401);
  });

  it('keeps its own quota, per person and per address, apart from friends\' tables', async () => {
    h = await harness({ policy: { openTo: 'anyone', maxTablesPerPerson: 1, maxPracticeTablesPerPerson: 2 } });
    expect((await start('ann', 'solo')).statusCode).toBe(200);
    expect((await start('ann', 'trainer')).statusCode).toBe(200);
    later();
    const third = await start('ann', 'trainer');
    expect(third.statusCode).toBe(429);
    expect(third.json().error.code).toBe('too-many-practice');
    // Practice tables take nothing from the friends' quota.
    expect((await as(h, 'ann', 'POST', '/api/rooms', {})).statusCode).toBe(200);
    // Other names at the same address get their own, up to four people's worth.
    for (const who of ['bob', 'cy', 'di']) {
      expect((await start(who, 'solo')).statusCode).toBe(200);
      expect((await start(who, 'trainer')).statusCode).toBe(200);
    }
    later();
    expect((await start('ed')).json().error.code).toBe('too-many-practice');
    expect((await start('ed', 'solo', '198.51.100.7')).statusCode).toBe(200);
  });

  it('frees a slot once a practice night ends', async () => {
    h = await harness({ policy: { maxPracticeTablesPerPerson: 1 } });
    const { code } = (await start('ann')).json() as { code: string };
    const rt = h.manager.get(code)!;
    await h.manager.handle(rt, 'ann', { type: 'host', command: { kind: 'end-night' } }, { userId: 'ann', send: () => undefined });
    // The hand in progress finishes first; end it outright for the test.
    rt.record.phase = 'ended';
    expect((await start('ann', 'trainer')).statusCode).toBe(200);
  });

  it('leaves the owner and admins out of the quota', async () => {
    h = await harness({ policy: { maxPracticeTablesPerPerson: 1 } });
    h.roles.set('boss', 'owner');
    expect((await start('boss', 'solo')).statusCode).toBe(200);
    later();
    expect((await start('boss', 'solo')).statusCode).toBe(200);
    expect([...h.manager.rooms.values()].filter((rt) => rt.record.hostId === 'boss')).toHaveLength(2);
  });

  it('applies on a server with no owner too', async () => {
    h = await harness({ owned: false });
    expect((await start('ann', 'solo')).statusCode).toBe(200);
    expect((await start('ann', 'trainer')).statusCode).toBe(200);
    later();
    // The open server's own quota is two.
    expect((await start('ann', 'solo')).json().error.code).toBe('too-many-practice');
  });

  it('reads a policy saved before practice tables with the default quota', () => {
    const { maxPracticeTablesPerPerson: _gone, ...old } = DEFAULT_INSTANCE_POLICY;
    expect(instancePolicySchema.parse(old).maxPracticeTablesPerPerson).toBe(2);
  });
});

describe('the sweep and practice tables', () => {
  it('has no time limit, but closes once left empty', async () => {
    h = await harness({ policy: { openTo: 'anyone', maxTableMinutes: 60, emptyIdleMinutes: 15 } });
    const { code } = (await start('ann')).json() as { code: string };
    const rt = h.manager.get(code)!;
    expect(h.policy.expiresAt(rt.record)).toBeNull();
    rt.record.createdAt -= 5 * 60 * 60_000;
    rt.humansAwaySince = Date.now() - 5 * 60_000;
    await h.policy.sweep(h.manager, Date.now(), () => undefined);
    expect(rt.record.phase).toBe('playing');
    rt.humansAwaySince = Date.now() - 16 * 60_000;
    await h.policy.sweep(h.manager, Date.now(), () => undefined);
    expect(['final-hand', 'ended']).toContain(rt.record.phase);
  });

  it('does not count towards the public tables in use', async () => {
    h = await harness({ policy: { openTo: 'anyone', maxTables: 1 } });
    await start('ann');
    expect(h.policy.info(h.manager.rooms.values()).limits!.inUse).toBe(0);
    expect((await as(h, 'bob', 'POST', '/api/rooms', {}, '198.51.100.9')).statusCode).toBe(200);
  });
});

describe('a practice table at play', () => {
  it('stays with its owner', async () => {
    h = await harness();
    const { code } = (await start('ann')).json() as { code: string };
    const rt = h.manager.get(code)!;
    const bot = Object.values(rt.record.members).find((m) => m.kind === 'bot')!;
    expect(() => h!.manager.handle(rt, 'ann', { type: 'host', command: { kind: 'transfer-host', playerId: bot.id } }, { userId: 'ann', send: () => undefined }))
      .toThrow(/stays with whoever started it/);
  });

  it('deals no hand while its owner sits out', async () => {
    h = await harness();
    const { code } = (await start('ann')).json() as { code: string };
    const rt = h.manager.get(code)!;
    const sent: ServerMessage[] = [];
    const ann = { userId: 'ann', send: (m: ServerMessage) => sent.push(m) };
    // Finish whatever is in progress, then sit out.
    h.manager.handle(rt, 'ann', { type: 'sit-out', out: true }, ann);
    rt.record.table = { ...rt.record.table, hand: null };
    const before = rt.record.table.handNumber;
    (h.manager as unknown as { maybeStartHand(x: typeof rt): void }).maybeStartHand(rt);
    expect(rt.record.table.hand).toBeNull();
    expect(rt.record.table.handNumber).toBe(before);
    // Back in, and it deals again.
    h.manager.handle(rt, 'ann', { type: 'sit-out', out: false }, ann);
    (h.manager as unknown as { maybeStartHand(x: typeof rt): void }).maybeStartHand(rt);
    expect(rt.record.table.hand).not.toBeNull();
  });

  it('fills open seats with sharp', async () => {
    h = await harness();
    const { code } = (await start('ann')).json() as { code: string };
    const rt = h.manager.get(code)!;
    const ann = { userId: 'ann', send: () => undefined };
    const bot = Object.values(rt.record.members).find((m) => m.kind === 'bot')!;
    h.manager.handle(rt, 'ann', { type: 'host', command: { kind: 'remove-player', playerId: bot.id } }, ann);
    h.manager.handle(rt, 'ann', { type: 'host', command: { kind: 'fill-bots', count: 1 } }, ann);
    const bots = Object.values(rt.record.members).filter((m) => m.kind === 'bot');
    expect(bots).toHaveLength(5);
    expect(bots.every((b) => b.bot === 'sharp')).toBe(true);
  });
});

describe('trainer settings', () => {
  const settle = async (mode: 'solo' | 'trainer') => {
    h = await harness();
    const { code } = (await start('ann', mode)).json() as { code: string };
    const rt = h.manager.get(code)!;
    const change = (settings: object) => h!.manager.handle(rt, 'ann', { type: 'host', command: { kind: 'set-settings', settings } } as never, { userId: 'ann', send: () => undefined });
    return { rt, change };
  };

  it('refuses any change the coach does not support', async () => {
    const { rt, change } = await settle('trainer');
    for (const settings of [
      { variantMode: { kind: 'locked', variantId: 'omaha' } },
      { variantMode: { kind: 'dealers-choice', allowed: ['holdem'] } },
      { wild: { kind: 'deuces' } },
      { betting: 'pot-limit' },
    ]) {
      expect(() => change(settings)).toThrow(/trainer plays hold'em/);
    }
    expect(rt.record.settings.variantMode).toEqual({ kind: 'locked', variantId: 'holdem' });
    expect(rt.record.settings.betting).toBe('no-limit');
    expect(Object.values(rt.record.members).filter((m) => m.bot === 'sharp')).toHaveLength(5);
  });

  it('allows what it does support', async () => {
    const { rt, change } = await settle('trainer');
    change({ betting: 'fixed-limit' });
    change({ blinds: { small: 10, big: 20 }, actionSeconds: 90 });
    expect(rt.record.settings).toMatchObject({ betting: 'fixed-limit', actionSeconds: 90 });
  });

  it('leaves a solo table free to play anything', async () => {
    const { rt, change } = await settle('solo');
    change({ variantMode: { kind: 'locked', variantId: 'omaha' } });
    expect(rt.record.settings.variantMode).toEqual({ kind: 'locked', variantId: 'omaha' });
    // Sharp hands over to the classic bots, as at any table.
    expect(Object.values(rt.record.members).filter((m) => m.bot === 'sharp')).toHaveLength(0);
  });
});
