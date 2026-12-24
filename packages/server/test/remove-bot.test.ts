import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClientMessage, HostCommand, RoomSettings } from '@calliope/shared';
import { RoomManager, type RoomRuntime } from '../src/manager.js';
import type { RoomRecord } from '../src/room.js';

/** The host sends one bot away during a session, whatever the hand is doing. */

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const logs: string[] = [];
const client = (userId: string) => ({ userId, send: () => undefined });
const say = (m: RoomManager, rt: RoomRuntime, msg: ClientMessage, as = 'h'): void => { void m.handle(rt, as, msg, client(as)); };
const command = (m: RoomManager, rt: RoomRuntime, cmd: HostCommand, as = 'h'): void => say(m, rt, { type: 'host', command: cmd }, as);

/** The host in seat 0 and `bots` calling bots after them, dealt in. */
async function table(bots: number, settings: Partial<RoomSettings> = {}): Promise<{ m: RoomManager; rt: RoomRuntime }> {
  logs.length = 0;
  const none = async (): Promise<void> => undefined;
  const m = new RoomManager({
    persist: none, forget: none, onRoomCancelled: none, onRoomCreated: none, onRoomStarted: none, onHandSettled: none, onNightEnded: none,
    publicUrl: '', log: (msg) => { logs.push(msg); },
  });
  const record = await m.create({ id: 'h', name: 'Host' }, { settings: { end: { kind: 'last-standing' }, settleSeconds: 2, ...settings } });
  const rt = m.get(record.code)!;
  say(m, rt, { type: 'sit', seat: 0 });
  for (let seat = 1; seat <= bots; seat++) command(m, rt, { kind: 'add-bot', seat, personality: 'station' });
  command(m, rt, { kind: 'start' });
  return { m, rt };
}

function playUntil(rt: RoomRuntime, done: (r: RoomRecord) => boolean, limitMs = 10 * 60_000): void {
  for (let t = 0; t < limitMs; t += 100) {
    if (done(rt.record)) return;
    vi.advanceTimersByTime(100);
  }
  throw new Error(`gave up; phase ${rt.record.phase}, hands ${rt.record.hands.length}`);
}

const seatName = (rt: RoomRuntime, seat: number): string => rt.record.table.seats[seat]!.playerId;
const betting = (r: RoomRecord): boolean => r.table.hand?.stage === 'betting';
const actor = (r: RoomRecord): number | null => (betting(r) ? r.table.hand!.round.actor : null);
const chips = (r: RoomRecord): number => r.table.seats.reduce((a, s) => a + (s?.stack ?? 0), 0);

describe('sending one bot away during a session', () => {
  it('folds a bot whose turn it is, and the hand goes on without it', async () => {
    const { m, rt } = await table(3);
    playUntil(rt, (r) => (actor(r) ?? 0) > 0);
    const seat = actor(rt.record)!;
    const id = seatName(rt, seat);
    const before = chips(rt.record);
    const taken = rt.record.table.seats[seat]!.stack;
    command(m, rt, { kind: 'remove-player', playerId: id });
    expect(rt.record.table.seats[seat]).toBeNull();
    expect(rt.record.members[id]).toBeUndefined();
    expect(rt.record.table.hand!.players[seat]!.folded).toBe(true);
    expect(actor(rt.record)).not.toBe(seat);
    expect(chips(rt.record)).toBe(before - taken);
    playUntil(rt, (r) => r.hands.length === 2);
    expect(rt.record.hands[0]!.winners.map((w) => w.seat)).not.toContain(seat);
    expect(rt.record.hands[1]!.players.map((p) => p.seat)).not.toContain(seat);
    expect(logs).toEqual([]);
  });

  it('folds a bot waiting its turn without moving the turn, and leaves its bets in the pot', async () => {
    const { m, rt } = await table(3);
    playUntil(rt, (r) => {
      const a = actor(r);
      return a !== null && r.table.hand!.players.some((p, i) => p && i !== a && i !== 0 && !p.folded && p.streetBet > 0);
    });
    const turn = actor(rt.record)!;
    const seat = rt.record.table.hand!.players.findIndex((p, i) => p && i !== turn && i !== 0 && !p.folded && p.streetBet > 0);
    const inFront = rt.record.table.hand!.players[seat]!.streetBet;
    const others = chips(rt.record) - rt.record.table.seats[seat]!.stack;
    const inPlay = rt.record.table.hand!.players.reduce((a, p) => a + (p ? p.committed + p.streetBet : 0), 0);
    expect(inFront).toBeGreaterThan(0);
    command(m, rt, { kind: 'remove-player', playerId: seatName(rt, seat) });
    expect(actor(rt.record)).toBe(turn);
    playUntil(rt, (r) => r.hands.length === 1);
    expect(chips(rt.record)).toBe(others + inPlay);
  });

  it('gives the hand to the only player left, and ends a session with nobody to play', async () => {
    const { m, rt } = await table(1);
    playUntil(rt, betting);
    command(m, rt, { kind: 'remove-player', playerId: seatName(rt, 1) });
    expect(rt.record.table.hand!.stage).toBe('settled');
    expect(rt.record.table.hand!.results!.winners).toEqual([0]);
    playUntil(rt, (r) => r.phase === 'ended');
    expect(logs).toEqual([]);
  });

  it('passes the choice of game on when the bot was choosing it', async () => {
    const { m, rt } = await table(3, { variantMode: { kind: 'dealers-choice', allowed: ['holdem', 'omaha'] } });
    playUntil(rt, (r) => r.table.hand?.stage === 'choosing' && r.table.hand.chooser !== 0);
    const seat = rt.record.table.hand!.chooser!;
    command(m, rt, { kind: 'remove-player', playerId: seatName(rt, seat) });
    expect(rt.record.table.seats[seat]).toBeNull();
    playUntil(rt, (r) => r.hands.length === 1);
    expect(logs).toEqual([]);
  });

  it('is for the host alone', async () => {
    const { m, rt } = await table(2);
    m.join(rt, { id: 'g', name: 'Guest' });
    playUntil(rt, betting);
    expect(() => command(m, rt, { kind: 'remove-player', playerId: seatName(rt, 1) }, 'g')).toThrow('Only the host can do that');
    expect(rt.record.table.seats[1]).not.toBeNull();
  });
});
