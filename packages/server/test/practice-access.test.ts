/**
 * Practice tables are private to whoever started them; friends' tables keep
 * today's access. Every route that reads a table is tried by its owner, by
 * another signed-in person and by nobody, live and after the table is filed
 * away, and the websocket on first connect, on reconnect and after a restart.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import type { RoomRecord } from '../src/room.js';
import { as, harness, type Harness } from './app-harness.js';

let h: Harness | null = null;
afterEach(async () => { vi.useRealTimers(); await h?.close(); h = null; });

interface Socket { messages: { type: string; code?: string }[]; closed: Promise<number>; ws: WebSocket }

async function connect(user: string | null, code: string): Promise<Socket> {
  const messages: Socket['messages'] = [];
  let onClose: (c: number) => void = () => undefined;
  const closed = new Promise<number>((r) => { onClose = r; });
  const ws = await h!.app.injectWS(`/ws/rooms/${code}`, { headers: user ? { 'x-test-user': user } : {} }, {
    onInit: (w: WebSocket) => {
      w.on('message', (raw) => messages.push(JSON.parse(raw.toString())));
      w.on('close', (c) => onClose(c));
    },
  });
  return { messages, closed, ws };
}

/** Wait for the first message, or the close. */
async function firstWord(s: Socket): Promise<{ type: string; code?: string }> {
  for (let i = 0; i < 50 && s.messages.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
  return s.messages[0]!;
}

/** Let the table play, on fake time, until a hand has settled; then stop the clock where it is. */
async function playAHand(code: string): Promise<void> {
  const rt = h!.manager.get(code)!;
  // The table's next step was scheduled on real time; schedule it again on fake time.
  if (rt.timer) clearTimeout(rt.timer);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  (h!.manager as unknown as { armTimers(x: typeof rt): void }).armTimers(rt);
  for (let i = 0; i < 400 && rt.record.hands.length === 0; i++) await vi.advanceTimersByTimeAsync(5_000);
  vi.useRealTimers();
  expect(rt.record.hands.length).toBeGreaterThan(0);
}

async function endAndFile(code: string): Promise<void> {
  const rt = h!.manager.get(code)!;
  if (rt.timer) { clearTimeout(rt.timer); rt.timer = null; }
  // Between hands, so the night ends at once.
  rt.record.table = { ...rt.record.table, hand: null };
  await h!.manager.handle(rt, rt.record.hostId, { type: 'host', command: { kind: 'end-night' } }, { userId: rt.record.hostId, send: () => undefined });
  expect(rt.record.phase).toBe('ended');
  expect(await h!.manager.evict(rt)).toBe(true);
}

/** Every HTTP read of a table, as one person. */
async function reads(user: string | null, code: string) {
  const [info, hands, hand, report] = await Promise.all([
    as(h!, user, 'GET', `/api/rooms/${code}`),
    as(h!, user, 'GET', `/api/rooms/${code}/hands`),
    as(h!, user, 'GET', `/api/rooms/${code}/hands/1`),
    as(h!, user, 'GET', `/api/rooms/${code}/report`),
  ]);
  return { info: info.statusCode, hands: hands.json() as unknown[], hand: hand.statusCode, report: report.statusCode };
}

async function practiceTable(mode: 'solo' | 'trainer' = 'trainer'): Promise<string> {
  const res = await as(h!, 'ann', 'POST', '/api/rooms', { mode });
  expect(res.statusCode).toBe(200);
  return (res.json() as { code: string }).code;
}

async function friendsTable(): Promise<string> {
  h!.roles.set('ann', 'owner');
  const res = await as(h!, 'ann', 'POST', '/api/rooms', {});
  const { code } = res.json() as { code: string };
  const rt = h!.manager.get(code)!;
  const ann = { userId: 'ann', send: () => undefined };
  h!.manager.handle(rt, 'ann', { type: 'sit', seat: 0 }, ann);
  h!.manager.handle(rt, 'ann', { type: 'host', command: { kind: 'add-bot', seat: 1, bot: 'sharp' } }, ann);
  h!.manager.handle(rt, 'ann', { type: 'host', command: { kind: 'start' } }, ann);
  return code;
}

describe('a practice table over HTTP', () => {
  it('shows a live table to its owner only', async () => {
    h = await harness();
    const code = await practiceTable();
    await playAHand(code);
    expect(await reads('ann', code)).toMatchObject({ info: 200, hand: 200, report: 404 });
    expect((await reads('ann', code)).hands.length).toBeGreaterThan(0);
    // Another person, and nobody, are told there is no such table.
    for (const who of ['bob', null]) {
      expect(await reads(who, code)).toEqual({ info: 404, hands: [], hand: 404, report: 404 });
    }
    const info = await as(h, 'bob', 'GET', `/api/rooms/${code}`);
    expect(info.json().error.code).toBe('no-room');
  });

  it('takes nobody else in by the join route', async () => {
    h = await harness();
    const code = await practiceTable();
    const res = await as(h, 'bob', 'POST', `/api/rooms/${code}/join`, {});
    expect(res.statusCode).toBe(404);
    expect(h.manager.get(code)!.record.members.bob).toBeUndefined();
    expect((await as(h, 'ann', 'POST', `/api/rooms/${code}/join`, {})).statusCode).toBe(200);
  });

  it('stays private once filed away in Postgres', async () => {
    h = await harness();
    const code = await practiceTable('solo');
    await playAHand(code);
    await endAndFile(code);
    expect(h.manager.get(code)).toBeUndefined();
    const own = await reads('ann', code);
    expect(own).toMatchObject({ info: 404, hand: 200, report: 200 });
    expect(own.hands.length).toBeGreaterThan(0);
    for (const who of ['bob', null]) {
      expect(await reads(who, code)).toEqual({ info: 404, hands: [], hand: 404, report: 404 });
    }
  });

  it('keeps the ended night\'s report private while it is still held live', async () => {
    h = await harness();
    const code = await practiceTable();
    await playAHand(code);
    const rt = h.manager.get(code)!;
    if (rt.timer) clearTimeout(rt.timer);
    rt.record.table = { ...rt.record.table, hand: null };
    await h.manager.handle(rt, 'ann', { type: 'host', command: { kind: 'end-night' } }, { userId: 'ann', send: () => undefined });
    expect((await reads('ann', code)).report).toBe(200);
    expect((await reads('bob', code)).report).toBe(404);
  });
});

describe('a practice table over the websocket', () => {
  it('lets its owner in, and back in after a drop', async () => {
    h = await harness();
    const code = await practiceTable();
    const first = await connect('ann', code);
    expect((await firstWord(first)).type).toBe('snapshot');
    first.ws.terminate();
    await first.closed;
    const again = await connect('ann', code);
    expect((await firstWord(again)).type).toBe('snapshot');
    again.ws.terminate();
  });

  it('turns away anyone else as if there were no table', async () => {
    h = await harness();
    const code = await practiceTable();
    const bob = await connect('bob', code);
    expect(await firstWord(bob)).toMatchObject({ type: 'error', code: 'no-room' });
    expect(await bob.closed).toBe(4004);
    const nobody = await connect(null, code);
    expect(await firstWord(nobody)).toMatchObject({ type: 'error', code: 'unauthenticated' });
    expect(await nobody.closed).toBe(4001);
  });

  it('is still its owner\'s alone after a restart from Redis', async () => {
    h = await harness();
    const code = await practiceTable();
    const saved = JSON.parse(JSON.stringify(h.redis.get(code))) as RoomRecord;
    for (const rt of h.manager.rooms.values()) if (rt.timer) clearTimeout(rt.timer);
    h.manager.rooms.clear();
    h.manager.restore([saved]);
    expect(h.manager.get(code)!.record.mode).toBe('trainer');
    const ann = await connect('ann', code);
    expect((await firstWord(ann)).type).toBe('snapshot');
    ann.ws.terminate();
    const bob = await connect('bob', code);
    expect(await bob.closed).toBe(4004);
    expect((await as(h, 'bob', 'GET', `/api/rooms/${code}`)).statusCode).toBe(404);
    expect((await as(h, 'bob', 'POST', `/api/rooms/${code}/join`, {})).statusCode).toBe(404);
  });
});

describe('a friends\' table keeps today\'s access', () => {
  it('can be read by anyone with the code, live and filed away', async () => {
    h = await harness();
    const code = await friendsTable();
    await playAHand(code);
    for (const who of ['ann', 'bob', null]) {
      const r = await reads(who, code);
      expect(r).toMatchObject({ info: 200, hand: 200, report: 404 });
      expect(r.hands.length).toBeGreaterThan(0);
    }
    await endAndFile(code);
    for (const who of ['ann', 'bob', null]) {
      const r = await reads(who, code);
      expect(r).toMatchObject({ info: 404, hand: 200, report: 200 });
    }
  });

  it('lets a stranger join by code and connect, and reconnect', async () => {
    h = await harness();
    const code = await friendsTable();
    const early = await connect('bob', code);
    expect(await firstWord(early)).toMatchObject({ type: 'error', code: 'not-a-member' });
    expect(await early.closed).toBe(4003);
    expect((await as(h, 'bob', 'POST', `/api/rooms/${code}/join`, {})).statusCode).toBe(200);
    const bob = await connect('bob', code);
    expect((await firstWord(bob)).type).toBe('snapshot');
    bob.ws.terminate();
    await bob.closed;
    const back = await connect('bob', code);
    expect((await firstWord(back)).type).toBe('snapshot');
    back.ws.terminate();
  });

  it('restores an old Redis record without a mode as a friends\' table, open as before', async () => {
    h = await harness();
    const code = await friendsTable();
    const saved = JSON.parse(JSON.stringify(h.redis.get(code))) as Partial<RoomRecord>;
    delete saved.mode;
    for (const rt of h.manager.rooms.values()) if (rt.timer) clearTimeout(rt.timer);
    h.manager.rooms.clear();
    h.manager.restore([saved as RoomRecord]);
    expect(h.manager.get(code)!.record.mode).toBe('friends');
    expect((await as(h, 'bob', 'GET', `/api/rooms/${code}`)).statusCode).toBe(200);
    expect((await as(h, 'bob', 'POST', `/api/rooms/${code}/join`, {})).statusCode).toBe(200);
    const bob = await connect('bob', code);
    expect((await firstWord(bob)).type).toBe('snapshot');
    bob.ws.terminate();
  });
});
