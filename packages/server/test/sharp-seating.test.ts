import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ServerMessage } from '@calliope/shared';
import { RoomManager, type Client, type ManagerDeps, type RoomRuntime } from '../src/manager.js';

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

const rooms: RoomRuntime[] = [];
afterEach(() => {
  for (const rt of rooms.splice(0)) if (rt.timer) clearTimeout(rt.timer);
});

async function room(settings = {}): Promise<{ manager: RoomManager; rt: RoomRuntime; sent: ServerMessage[]; host: Client }> {
  const manager = new RoomManager(deps);
  const record = await manager.create({ id: 'host', name: 'Host' }, { settings });
  const rt = manager.get(record.code)!;
  rooms.push(rt);
  const sent: ServerMessage[] = [];
  const host: Client = { userId: 'host', send: (m) => sent.push(m) };
  manager.connect(rt, host);
  return { manager, rt, sent, host };
}

const botMembers = (rt: RoomRuntime) => Object.values(rt.record.members).filter((m) => m.kind === 'bot');

describe('seating sharp', () => {
  it('seats sharp at a no-limit hold\'em table and shows it in the room view', async () => {
    const { manager, rt, host } = await room();
    manager.handle(rt, 'host', { type: 'host', command: { kind: 'add-bot', seat: 1, personality: 'loose', bot: 'sharp' } }, host);
    manager.handle(rt, 'host', { type: 'host', command: { kind: 'add-bot', seat: 2, personality: 'tight' } }, host);
    const [sharp, classic] = botMembers(rt);
    expect(sharp).toMatchObject({ personality: 'loose', bot: 'sharp' });
    expect(classic!.bot).toBeUndefined();
    const view = manager.view(rt, 'host');
    expect(view.members.find((m) => m.id === sharp!.id)!.bot).toBe('sharp');
    expect(view.members.find((m) => m.id === classic!.id)!.bot).toBe('classic');
    expect(view.members.find((m) => m.id === 'host')!.bot).toBeUndefined();
  });

  it('refuses sharp where it would not play every hand', async () => {
    for (const settings of [
      { betting: 'pot-limit' as const },
      { wild: { kind: 'deuces' as const } },
      { variantMode: { kind: 'locked' as const, variantId: 'omaha' } },
      { variantMode: { kind: 'dealers-choice' as const, allowed: ['holdem'] } },
    ]) {
      const { manager, rt, host } = await room(settings);
      expect(() => manager.handle(rt, 'host', { type: 'host', command: { kind: 'add-bot', seat: 1, bot: 'sharp' } }, host)).toThrow(/hold'em/);
      expect(botMembers(rt)).toHaveLength(0);
    }
  });

  it('turns sharp bots into classic ones of the same style when the table stops suiting it, and says so', async () => {
    const { manager, rt, sent, host } = await room({ betting: 'fixed-limit' });
    manager.handle(rt, 'host', { type: 'host', command: { kind: 'add-bot', seat: 1, personality: 'station', bot: 'sharp' } }, host);
    manager.handle(rt, 'host', { type: 'host', command: { kind: 'add-bot', seat: 2, personality: 'aggressive', bot: 'sharp' } }, host);
    // A change that still suits sharp leaves it alone.
    manager.handle(rt, 'host', { type: 'host', command: { kind: 'set-settings', settings: { betting: 'no-limit' } } }, host);
    expect(botMembers(rt).every((m) => m.bot === 'sharp')).toBe(true);
    expect(sent.some((m) => m.type === 'notice')).toBe(false);

    manager.handle(rt, 'host', { type: 'host', command: { kind: 'set-settings', settings: { wild: { kind: 'jokers' } } } }, host);
    expect(botMembers(rt).map((m) => [m.personality, m.bot])).toEqual([['station', undefined], ['aggressive', undefined]]);
    const notice = sent.find((m) => m.type === 'notice');
    expect(notice).toMatchObject({ type: 'notice', code: 'sharp-to-classic' });
    expect(notice && 'message' in notice ? notice.message : '').toMatch(/ and .* play as classic bots now/);
    // The snapshot after it shows the change.
    const last = [...sent].reverse().find((m) => m.type === 'snapshot');
    expect(last && last.type === 'snapshot' && last.room.members.filter((m) => m.kind === 'bot').every((m) => m.bot === 'classic')).toBe(true);
  });

  it('lets sharp play its seat in a hand', async () => {
    vi.useFakeTimers();
    try {
      const { manager, rt, host } = await room({ autoDeal: true });
      manager.handle(rt, 'host', { type: 'host', command: { kind: 'add-bot', seat: 0, personality: 'tight', bot: 'sharp' } }, host);
      manager.handle(rt, 'host', { type: 'host', command: { kind: 'add-bot', seat: 1, personality: 'station' } }, host);
      manager.handle(rt, 'host', { type: 'host', command: { kind: 'start' } }, host);
      for (let i = 0; i < 100 && rt.record.hands.length < 3; i++) vi.advanceTimersByTime(3000);
      expect(rt.record.hands.length).toBeGreaterThanOrEqual(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
