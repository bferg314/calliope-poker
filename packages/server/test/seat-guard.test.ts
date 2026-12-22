import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClientMessage, HostCommand, RoomSettings } from '@calliope/shared';
import { RoomManager, type RoomRuntime } from '../src/manager.js';
import type { RoomRecord } from '../src/room.js';

/** Tables with more players than their games seat: they wait, say why, and pick up again when it changes. */

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const client = { userId: 'h', send: () => undefined };
const logs: string[] = [];

function manager(): RoomManager {
  logs.length = 0;
  const none = async (): Promise<void> => undefined;
  return new RoomManager({
    persist: none, forget: none, onRoomCancelled: none, onRoomCreated: none, onRoomStarted: none, onHandSettled: none, onNightEnded: none,
    publicUrl: '', log: (m) => { logs.push(m); },
  });
}

const say = (m: RoomManager, rt: RoomRuntime, msg: ClientMessage): void => { void m.handle(rt, 'h', msg, client); };
const command = (m: RoomManager, rt: RoomRuntime, cmd: HostCommand): void => say(m, rt, { type: 'host', command: cmd });

/** Eight seats filled: the host in seat 0 when `seated`, bots in the rest. */
async function table(m: RoomManager, settings: Partial<RoomSettings>, seated = false): Promise<RoomRuntime> {
  const record = await m.create({ id: 'h', name: 'Host' }, { settings: { end: { kind: 'last-standing' }, settleSeconds: 2, ...settings } });
  const rt = m.get(record.code)!;
  if (seated) say(m, rt, { type: 'sit', seat: 0 });
  for (let seat = seated ? 1 : 0; seat < 8; seat++) command(m, rt, { kind: 'add-bot', seat, personality: 'station' });
  command(m, rt, { kind: 'start' });
  return rt;
}

const locked = (variantId: string) => ({ variantMode: { kind: 'locked' as const, variantId } });
const choice = (...allowed: string[]) => ({ variantMode: { kind: 'dealers-choice' as const, allowed } });
const removeBots = (m: RoomManager, rt: RoomRuntime, n: number): void => {
  for (const st of rt.record.table.seats.filter((s) => s?.kind === 'bot').slice(-n)) command(m, rt, { kind: 'remove-player', playerId: st!.playerId });
};

function playUntil(rt: RoomRuntime, done: (r: RoomRecord) => boolean, limitMs = 30 * 60_000): void {
  for (let t = 0; t < limitMs; t += 250) {
    if (done(rt.record)) return;
    vi.advanceTimersByTime(250);
  }
  throw new Error(`gave up; phase ${rt.record.phase}, hands ${rt.record.hands.length}`);
}

describe('more players than the game seats', () => {
  it('waits with no timer, and deals once enough leave', async () => {
    const m = manager();
    const rt = await table(m, locked('draw5'));
    expect(rt.timer).toBeNull();
    vi.advanceTimersByTime(60_000);
    expect(rt.record.table.hand).toBeNull();
    expect(rt.record.phase).toBe('playing');
    expect(logs).toEqual([]);
    removeBots(m, rt, 1);
    expect(rt.timer).toBeNull();
    removeBots(m, rt, 1);
    playUntil(rt, (r) => r.hands.length === 1);
  });

  it('deals again when someone sits out, and waits when they are back', async () => {
    const m = manager();
    const rt = await table(m, locked('draw5'), true);
    removeBots(m, rt, 1);
    expect(rt.timer).toBeNull();
    say(m, rt, { type: 'sit-out', out: true });
    playUntil(rt, (r) => r.table.hand !== null);
    say(m, rt, { type: 'sit-out', out: false });
    playUntil(rt, (r) => r.hands.length === 1 && r.table.hand === null);
    expect(rt.timer).toBeNull();
  });

  it('deals when a player is out of chips, and waits when they re-buy', async () => {
    const m = manager();
    const rt = await table(m, locked('draw5'), true);
    removeBots(m, rt, 1);
    rt.record.table.seats[0]!.stack = 0;
    command(m, rt, { kind: 'rename-room', name: 'Busted' });
    expect(rt.timer).not.toBeNull();
    say(m, rt, { type: 'rebuy' });
    expect(rt.timer).toBeNull();
  });

  it('deals when the host changes the game', async () => {
    const m = manager();
    const rt = await table(m, locked('draw5'));
    command(m, rt, { kind: 'set-settings', settings: locked('holdem') });
    playUntil(rt, (r) => r.hands.length === 1);
  });

  it('tells a host who deals by hand', async () => {
    const m = manager();
    const rt = await table(m, { ...locked('draw5'), autoDeal: false });
    expect(() => command(m, rt, { kind: 'deal' })).toThrow('Five-card Draw seats six; two players need to sit out.');
    expect(rt.record.phase).toBe('playing');
  });

  it('keeps the last hand for when it can be dealt', async () => {
    const m = manager();
    const rt = await table(m, { ...locked('draw5'), end: { kind: 'hands', hands: 1 } });
    vi.advanceTimersByTime(60_000);
    expect(rt.record.phase).toBe('playing');
    removeBots(m, rt, 2);
    playUntil(rt, (r) => r.phase === 'ended');
    expect(rt.record.hands).toHaveLength(1);
  });

  it('does not move the stakes while it waits', async () => {
    const m = manager();
    const rt = await table(m, { ...locked('draw5'), levels: { kind: 'time', everyMinutes: 1, growth: 2, maxLevel: 5 } });
    vi.advanceTimersByTime(5 * 60_000);
    expect(rt.record.clock.appliedLevel).toBe(0);
  });
});

describe("dealer's choice with games that do not fit", () => {
  it('has bots choose only games that fit', async () => {
    const m = manager();
    const rt = await table(m, choice('draw5', 'badugi', 'three', 'draw27'));
    playUntil(rt, (r) => r.hands.length === 6);
    expect(new Set(rt.record.hands.map((h) => h.variantId))).toEqual(new Set(['three']));
    expect(logs).toEqual([]);
  });

  it('times a person out to a game that fits', async () => {
    const m = manager();
    const rt = await table(m, choice('draw5', 'three'), true);
    rt.clients.add(client); // connected, so time running out does not sit them out
    playUntil(rt, (r) => r.table.hand?.stage === 'choosing' && r.table.hand.chooser === 0);
    playUntil(rt, (r) => r.table.hand?.stage !== 'choosing');
    expect(rt.record.table.hand!.variantId).toBe('three');
  });

  it('waits when nothing on the list fits', async () => {
    const m = manager();
    const rt = await table(m, choice('draw5', 'badugi'));
    vi.advanceTimersByTime(60_000);
    expect(rt.timer).toBeNull();
    removeBots(m, rt, 2);
    playUntil(rt, (r) => r.hands.length === 1);
  });

  it('calls off a last hand that no longer fits, and still plays it later', async () => {
    const m = manager();
    const rt = await table(m, { ...choice('three', 'draw5'), end: { kind: 'hands', hands: 1 } });
    playUntil(rt, (r) => r.table.hand?.stage === 'choosing');
    expect(rt.record.phase).toBe('final-hand');
    command(m, rt, { kind: 'set-settings', settings: choice('draw5') });
    playUntil(rt, (r) => r.table.hand === null);
    expect(rt.record.phase).toBe('playing');
    expect(rt.timer).toBeNull();
    removeBots(m, rt, 2);
    playUntil(rt, (r) => r.phase === 'ended');
    expect(rt.record.hands).toHaveLength(1);
  });
});
