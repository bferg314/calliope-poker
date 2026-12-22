import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rotationStatus } from '@calliope/engine';
import { rotationMode, rotationPreset, type ClientMessage, type HostCommand, type RoomSettings, type ServerMessage } from '@calliope/shared';
import { RoomManager, type Client, type RoomRuntime } from '../src/manager.js';
import { buildReport, type RoomRecord } from '../src/room.js';

/** Tables on a rotation: the games move on by themselves, and nothing a host or a restart does moves them wrongly. */

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const HORSE = rotationMode(rotationPreset('horse')!);
const EIGHT = rotationMode(rotationPreset('eight-game')!);
const logs: string[] = [];
const sent: ServerMessage[] = [];
const client: Client = { userId: 'h', send: (msg) => { sent.push(msg); } };

function manager(): RoomManager {
  logs.length = 0;
  sent.length = 0;
  const none = async (): Promise<void> => undefined;
  return new RoomManager({
    persist: none, forget: none, onRoomCancelled: none, onRoomCreated: none, onRoomStarted: none, onHandSettled: none, onNightEnded: none,
    publicUrl: '', log: (m) => { logs.push(m); },
  });
}

const say = (m: RoomManager, rt: RoomRuntime, msg: ClientMessage): void => { void m.handle(rt, 'h', msg, client); };
const command = (m: RoomManager, rt: RoomRuntime, cmd: HostCommand): void => say(m, rt, { type: 'host', command: cmd });

async function table(m: RoomManager, bots: number, settings: Partial<RoomSettings>): Promise<RoomRuntime> {
  const record = await m.create({ id: 'h', name: 'Host' }, { settings: { end: { kind: 'last-standing' }, settleSeconds: 2, ...settings } });
  const rt = m.get(record.code)!;
  rt.clients.add(client);
  for (let seat = 0; seat < bots; seat++) command(m, rt, { kind: 'add-bot', seat, personality: 'station' });
  command(m, rt, { kind: 'start' });
  return rt;
}

function playUntil(rt: RoomRuntime, done: (r: RoomRecord) => boolean, limitMs = 4 * 60 * 60_000): void {
  for (let t = 0; t < limitMs; t += 250) {
    if (done(rt.record)) return;
    vi.advanceTimersByTime(250);
  }
  throw new Error(`gave up; phase ${rt.record.phase}, hands ${rt.record.hands.length}`);
}
const played = (rt: RoomRuntime): string[] => rt.record.hands.map((h) => h.variantId);

describe('a table on HORSE', () => {
  it('plays a hand per player of each game', async () => {
    const rt = await table(manager(), 3, { variantMode: HORSE });
    playUntil(rt, (r) => r.hands.length === 16);
    expect(played(rt)).toEqual([...HORSE.games.flatMap((g) => [g.variantId, g.variantId, g.variantId]), 'holdem']);
    expect(rt.record.hands.every((h) => h.betting === 'fixed-limit')).toBe(true);
    expect(logs).toEqual([]);
  });

  it('finishes the hand being played when the settings change under it', async () => {
    const m = manager();
    const rt = await table(m, 2, { variantMode: HORSE, ante: 2 });
    playUntil(rt, (r) => r.hands.length === 1 && r.table.hand?.stage === 'betting');
    command(m, rt, { kind: 'set-settings', settings: { variantMode: { kind: 'locked', variantId: 'razz' }, betting: 'no-limit', ante: 5 } });
    expect(rt.record.table.hand).toMatchObject({ variantId: 'holdem', betting: 'fixed-limit', stakes: { ante: 0 } });
    playUntil(rt, (r) => r.hands.length === 3);
    expect(rt.record.hands.map((h) => [h.variantId, h.betting, h.stakes.ante])).toEqual([
      ['holdem', 'fixed-limit', 0], ['holdem', 'fixed-limit', 0], ['razz', 'no-limit', 5],
    ]);
  });

  it('picks up in the same place after a restart', async () => {
    const rt = await table(manager(), 3, { variantMode: HORSE });
    playUntil(rt, (r) => r.hands.length === 4 && r.table.hand?.stage === 'betting');
    const saved = JSON.parse(JSON.stringify(rt.record)) as RoomRecord;
    if (rt.timer) clearTimeout(rt.timer);
    const m = manager();
    m.restore([saved]);
    const back = m.get(saved.code)!;
    expect(rotationStatus(back.record.table)).toMatchObject({ game: { variantId: 'omaha8' }, left: 2, next: { variantId: 'razz' } });
    playUntil(back, (r) => r.hands.length === 7);
    expect(played(back).slice(3)).toEqual(['omaha8', 'omaha8', 'omaha8', 'razz']);
  });

  it('does not report the ante coming and going as stakes that climbed', async () => {
    const rt = await table(manager(), 2, { variantMode: HORSE, ante: 2 });
    playUntil(rt, (r) => r.hands.length === 6);
    expect(new Set(rt.record.hands.map((h) => h.stakes.ante))).toEqual(new Set([0, 2]));
    expect(buildReport(rt.record, Date.now()).levelsPlayed).toBe(1);
  });
});

describe('a rotation with a game that does not fit', () => {
  it('skips it, and tells the table once', async () => {
    const rt = await table(manager(), 8, { variantMode: EIGHT });
    playUntil(rt, (r) => r.hands.length === 3);
    expect(new Set(played(rt))).toEqual(new Set(['holdem']));
    expect(sent.filter((x) => x.type === 'notice')).toEqual([
      { type: 'notice', code: 'game-skipped', message: '2-7 Triple Draw is skipped: it seats six at most.' },
    ]);
  });

  it('waits when none fit, and deals once enough have left', async () => {
    const m = manager();
    const games = EIGHT.games.slice(0, 1);
    const rt = await table(m, 7, { variantMode: { kind: 'rotation', games, every: 8 } });
    expect(rt.timer).toBeNull();
    const last = rt.record.table.seats[6]!;
    command(m, rt, { kind: 'remove-player', playerId: last.playerId });
    playUntil(rt, (r) => r.hands.length === 1);
    expect(played(rt)).toEqual(['draw27']);
  });

  it('refuses a game nobody knows', async () => {
    const m = manager();
    const rt = await table(m, 2, { variantMode: HORSE });
    expect(() => command(m, rt, { kind: 'set-settings', settings: { variantMode: { kind: 'rotation', games: [{ variantId: 'bingo', betting: 'no-limit' }], every: 'orbit' } } })).toThrow('Unknown game bingo');
  });
});
