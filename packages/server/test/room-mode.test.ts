import { afterEach, describe, expect, it } from 'vitest';
import { RoomManager, type ManagerDeps, type RoomRuntime } from '../src/manager.js';
import { migrateClock, newRoom, type RoomRecord } from '../src/room.js';

const created: RoomRecord[] = [];
const deps: ManagerDeps = {
  persist: async () => undefined,
  forget: async () => undefined,
  onRoomCancelled: async () => undefined,
  onRoomCreated: async (r) => { created.push(r); },
  onRoomStarted: async () => undefined,
  onHandSettled: async () => undefined,
  onNightEnded: async () => undefined,
  publicUrl: 'http://test',
  log: () => undefined,
};

const rooms: RoomRuntime[] = [];
afterEach(() => {
  for (const rt of rooms.splice(0)) if (rt.timer) clearTimeout(rt.timer);
  created.length = 0;
});

describe('room mode', () => {
  it('is friends unless the creator says otherwise', async () => {
    const manager = new RoomManager(deps);
    const friends = await manager.create({ id: 'h', name: 'H' }, {});
    const solo = await manager.create({ id: 'h', name: 'H' }, { mode: 'solo' });
    rooms.push(manager.get(friends.code)!, manager.get(solo.code)!);
    expect(friends.mode).toBe('friends');
    expect(solo.mode).toBe('solo');
    // Handed to the database explicitly, not left to the column default.
    expect(created.map((r) => r.mode)).toEqual(['friends', 'solo']);
  });

  it('is part of the room view', async () => {
    const manager = new RoomManager(deps);
    const r = await manager.create({ id: 'h', name: 'H' }, { mode: 'trainer' });
    const rt = manager.get(r.code)!;
    rooms.push(rt);
    expect(manager.view(rt, 'h').mode).toBe('trainer');
    expect(manager.activeRoomsFor('h')[0]!.mode).toBe('trainer');
  });

  it('reads an old Redis record without one as a friends\' table', () => {
    const r = newRoom({ code: 'ABCDEF', host: { id: 'h', name: 'H' }, now: Date.now() });
    const old = JSON.parse(JSON.stringify(r)) as Partial<RoomRecord>;
    delete old.mode;
    migrateClock(old as RoomRecord, Date.now());
    expect(old.mode).toBe('friends');
  });

  it('comes back from Redis as it was saved', () => {
    const manager = new RoomManager(deps);
    const solo = newRoom({ code: 'SOLO22', host: { id: 'h', name: 'H' }, mode: 'solo', now: Date.now() });
    const old = newRoom({ code: 'OLD222', host: { id: 'h', name: 'H' }, now: Date.now() }) as Partial<RoomRecord>;
    delete old.mode;
    manager.restore([JSON.parse(JSON.stringify(solo)), JSON.parse(JSON.stringify(old))]);
    rooms.push(...manager.rooms.values());
    expect(manager.get('SOLO22')!.record.mode).toBe('solo');
    expect(manager.get('OLD222')!.record.mode).toBe('friends');
  });
});
