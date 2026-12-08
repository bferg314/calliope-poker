import { describe, expect, it } from 'vitest';
import { RoomManager, type Client, type ManagerDeps } from '../src/manager.js';
import { harness } from './app-harness.js';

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
};
const host: Client = { userId: 'host', send: () => undefined };

/** A table with five bots, seats drawn, the first hand dealt: who sits where, under what name and style, and the deck. */
async function night(seed: string | null): Promise<string> {
  const manager = new RoomManager(deps);
  const record = await manager.create({ id: 'host', name: 'Host' }, { settings: { shuffleSeats: true, autoDeal: true } });
  const rt = manager.get(record.code)!;
  if (seed !== null) manager.seed(record.code, 'host', seed);
  manager.handle(rt, 'host', { type: 'sit', seat: 0 }, host);
  for (const seat of [1, 2, 3, 4, 5]) manager.handle(rt, 'host', { type: 'host', command: { kind: 'add-bot', seat } }, host);
  manager.handle(rt, 'host', { type: 'host', command: { kind: 'start' } }, host);
  const r = rt.record;
  const seats = r.table.seats.map((s) => (s ? `${r.members[s.playerId]!.name}/${r.members[s.playerId]!.personality ?? '-'}` : '.'));
  const result = JSON.stringify({ seats, deck: r.table.hand?.deck, holes: r.table.hand?.players.map((p) => p?.holeDown) });
  return result;
}

describe('a table dealt from a seed (test mode)', () => {
  it('seats, names and deals the same every time', async () => {
    expect(await night('calliope:holdem:6')).toBe(await night('calliope:holdem:6'));
  });

  it('differs from seed to seed, and without one', async () => {
    const a = await night('calliope:holdem:6');
    expect(await night('calliope:holdem:8')).not.toBe(a);
    expect(await night(null)).not.toBe(await night(null));
  });

  it('is only for the host, and only before a bot sits', async () => {
    const manager = new RoomManager(deps);
    const record = await manager.create({ id: 'host', name: 'Host' }, {});
    expect(() => manager.seed(record.code, 'someone', 'x')).toThrow(/host/);
    manager.handle(manager.get(record.code)!, 'host', { type: 'host', command: { kind: 'add-bot', seat: 1 } }, host);
    expect(() => manager.seed(record.code, 'host', 'x')).toThrow(/before any bot/);
  });

  it('has no route unless the server is in test mode', async () => {
    for (const testMode of [false, true]) {
      const h = await harness({ testMode });
      const record = await h.manager.create({ id: 'host', name: 'Host' }, {});
      const res = await h.app.inject({ method: 'POST', url: `/api/test/rooms/${record.code}/seed`, headers: { 'x-test-user': 'host' }, payload: { seed: 'x' } });
      expect(res.statusCode).toBe(testMode ? 200 : 404);
      await h.close();
    }
  });
});
