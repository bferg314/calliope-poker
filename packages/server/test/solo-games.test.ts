import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { legalActions, listVariants, mulberry32, variantIdsOf, type Action } from '@calliope/engine';
import { DEALERS_CHOICE, rotationPreset, ROTATIONS, type ClientMessage } from '@calliope/shared';
import { RoomManager, type ManagerDeps, type RoomRuntime } from '../src/manager.js';
import type { RoomRecord } from '../src/room.js';

/**
 * Twenty hands of solo in every game, in dealer's choice and in each rotation, against the
 * bots the table seats, on seeded deals and fake timers. The owner's seat is
 * played legally, through bets, draws, discards, dealer's choice picks and
 * re-buys, so nothing waits on a timeout. Nothing may log an error, and no
 * seat (bot or owner) may fall back to a timeout.
 */

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const HANDS = 20;
const games = [...listVariants().map((v) => v.id), DEALERS_CHOICE, ...ROTATIONS.map((x) => x.id)];

async function play(game: string): Promise<{ rt: RoomRuntime; logs: unknown[]; timeouts: number[]; owned: { choices: number; botChoices: number; draws: number; rebuys: number } }> {
  const logs: unknown[] = [];
  let m: RoomManager;
  const deps: ManagerDeps = {
    persist: async () => undefined,
    forget: async () => undefined,
    onRoomCancelled: async () => undefined,
    // Seeded before anyone sits, as the test-mode route would, so every run plays the same.
    onRoomCreated: async (r) => { m.get(r.code)!.seeded = mulberry32(0xca11 + games.indexOf(game)); },
    onRoomStarted: async () => undefined,
    onHandSettled: async () => undefined,
    onNightEnded: async () => undefined,
    publicUrl: 'http://test',
    log: (msg, extra) => { logs.push([msg, extra]); },
  };
  m = new RoomManager(deps);
  const timeouts: number[] = [];
  const mm = m as unknown as { safeDispatch(rt: RoomRuntime, e: { type: string; seat?: number }): void; humanTimeout(rt: RoomRuntime, seat: number): void };
  const safe = mm.safeDispatch.bind(m);
  mm.safeDispatch = (rt, e) => { if (e.type === 'timeout') timeouts.push(e.seat!); safe(rt, e); };
  const human = mm.humanTimeout.bind(m);
  mm.humanTimeout = (rt, seat) => { timeouts.push(seat); human(rt, seat); };

  const rec = await m.startPractice({ id: 'ann', name: 'Ann' }, { mode: 'solo', code: 'SOLOGM', quota: null, choice: { game, length: { kind: 'hands', hands: 25 } } });
  const rt = m.get(rec.code)!;
  // The shortest length on the list is longer than this test needs; the host's own settings take it down.
  void m.handle(rt, 'ann', { type: 'host', command: { kind: 'set-settings', settings: { end: { kind: 'hands', hands: HANDS } } } }, { userId: 'ann', send: () => undefined });
  const r = (): RoomRecord => rt.record;
  const client = { userId: 'ann', send: () => undefined };
  const send = (msg: ClientMessage): void => { void m.handle(rt, 'ann', msg, client); };
  const owned = { choices: 0, botChoices: 0, draws: 0, rebuys: 0 };
  let turn = 0;
  let lastChoice = -1;

  for (let t = 0; t < 4 * 60 * 60_000 && r().phase !== 'ended'; t += 100) {
    const table = r().table;
    const h = table.hand;
    if (h?.stage === 'choosing' && h.chooser !== null && lastChoice !== table.handNumber) {
      lastChoice = table.handNumber;
      if (h.chooser === 0) {
        const allowed = variantIdsOf(r().settings.variantMode);
        owned.choices++;
        send({ type: 'choose-variant', variantId: allowed[owned.choices % allowed.length]! });
        continue;
      }
      owned.botChoices++;
    }
    if (h?.stage === 'betting' && h.round.actor === 0) {
      const la = legalActions(table, 0)!;
      turn++;
      let action: Action;
      if (la.raise && turn % 6 === 0) action = { type: la.raise.kind, to: la.raise.min };
      else if (!la.canCheck && turn % 9 === 0) action = { type: 'fold' };
      else action = la.canCheck ? { type: 'check' } : { type: 'call' };
      send({ type: 'action', action });
      continue;
    }
    if (h?.stage === 'discarding' && h.round.actor === 0) {
      const v = listVariants().find((x) => x.id === h.variantId)!;
      const spec = v.streets[h.streetIndex]!.draw!;
      const mine = h.players[0]!.holeDown;
      // The fewest the draw allows, or one more now and then where it can.
      const n = Math.min(mine.length, spec.max, spec.min + (owned.draws % 2));
      owned.draws++;
      send({ type: 'discard', cards: mine.slice(0, n) });
      continue;
    }
    if (table.seats[0]!.stack === 0 && m.canRebuy(r(), 'ann')) {
      owned.rebuys++;
      send({ type: 'rebuy' });
      continue;
    }
    vi.advanceTimersByTime(100);
  }
  return { rt, logs, timeouts, owned };
}

describe('solo in every game', () => {
  for (const game of games) {
    it(`plays ${HANDS} hands of ${game} with nothing going wrong`, async () => {
      const { rt, logs, timeouts, owned } = await play(game);
      expect(logs).toEqual([]);
      expect(timeouts).toEqual([]);
      expect(rt.record.phase).toBe('ended');
      expect(rt.record.hands).toHaveLength(HANDS);
      expect(rt.record.report!.handsPlayed).toBe(HANDS);
      if (game === DEALERS_CHOICE) {
        // Both kinds of dealer had a turn to choose.
        expect(owned.choices).toBeGreaterThan(0);
        expect(owned.botChoices).toBeGreaterThan(0);
        expect(Object.keys(rt.record.report!.variantsPlayed).length).toBeGreaterThan(1);
      }
      const rotation = rotationPreset(game);
      if (rotation) {
        // Six players: six hands of each game, in order, each at its own betting.
        expect(rt.record.hands.map((h) => `${h.variantId} ${h.betting}`)).toEqual(
          Array.from({ length: HANDS }, (_, i) => rotation.games[Math.floor(i / 6)]!).map((g) => `${g.variantId} ${g.betting}`),
        );
      }
      const v = listVariants().find((x) => x.id === game);
      if (v?.streets.some((s) => s.draw)) expect(owned.draws).toBeGreaterThan(0);
    }, 60_000);
  }
});
