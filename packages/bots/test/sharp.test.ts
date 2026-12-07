import { describe, expect, it } from 'vitest';
import {
  betInput, createTable, mulberry32, reduce, seededDeck, type BetInput, type TableConfig, type TableState,
} from '@calliope/engine';
import { BOT_PERSONALITIES, sharpFitsTable, type BotFitSettings } from '@calliope/shared';
import { decideBet, getBot, runMatch, sharpDecide, sharpPlays, SHARP_IDS } from '../src/index.js';
import { bucket } from '../src/sharp/equity.js';
import { cardId } from '../src/sharp/eval7.js';
import { percentile } from '../src/sharp/preflop.js';

const rngOf = (seed: number) => {
  const r = mulberry32(seed);
  return () => r(1_000_000) / 1_000_000;
};

function table(players: number, config: Partial<TableConfig> = {}, stack = 1000): TableState {
  let s = createTable({ maxSeats: Math.max(players, 2), variantMode: { kind: 'locked', variantId: 'holdem' }, betting: 'no-limit', blinds: { small: 5, big: 10 }, ...config });
  for (let i = 0; i < players; i++) s = reduce(s, { type: 'sit', seat: i, player: { id: `b${i}`, name: `B${i}`, kind: 'bot' }, stack }).state;
  return reduce(s, { type: 'start-hand', deck: seededDeck(11) }).state;
}

/** The first decision of the hand, with the actor holding `hole`. */
function firstDecision(s: TableState, hole: [string, string]): BetInput {
  const seat = s.hand!.round.actor!;
  // Swap the cards in, keeping every card unique.
  const h = s.hand!;
  const others = h.players.flatMap((p) => (p && p.seat !== seat ? p.holeDown : []));
  for (const p of h.players) {
    if (!p || p.seat === seat) continue;
    p.holeDown = p.holeDown.map((c) => (hole.includes(c) ? h.deck.find((d) => !hole.includes(d) && !others.includes(d))! : c));
  }
  h.players[seat]!.holeDown = [...hole];
  return betInput(s, seat)!;
}

describe('sharp', () => {
  it('plays only hold\'em bets with nothing wild, at no-limit or fixed limit', () => {
    expect(sharpPlays(betInput(table(3), table(3).hand!.round.actor!)!)).toBe(true);
    const fl = table(3, { betting: 'fixed-limit' });
    expect(sharpPlays(betInput(fl, fl.hand!.round.actor!)!)).toBe(true);
    for (const config of [
      { betting: 'pot-limit' as const },
      { wild: { kind: 'deuces' as const } },
      { variantMode: { kind: 'locked' as const, variantId: 'omaha' } },
    ]) {
      const s = table(3, config);
      expect(sharpPlays(betInput(s, s.hand!.round.actor!)!)).toBe(false);
    }
  });

  it('hands every other decision to the classic bot of its personality', () => {
    for (const p of BOT_PERSONALITIES) {
      const bot = getBot(`sharp:${p}`);
      expect(bot.fallback).toBe(`classic:${p}`);
      const s = table(3, { variantMode: { kind: 'locked', variantId: 'omaha' } });
      const got = decideBet(bot, betInput(s, s.hand!.round.actor!)!, rngOf(1));
      expect(got.native).toBe(false);
      expect(got.by).toBe(`classic:${p}`);
    }
  });

  it('agrees with the table rule the server seats it by', () => {
    const cases: BotFitSettings[] = [];
    for (const variantId of ['holdem', 'omaha', 'pineapple', 'stud7']) {
      for (const betting of ['no-limit', 'pot-limit', 'fixed-limit', 'variant-default'] as const) {
        for (const wild of [{ kind: 'none' as const }, { kind: 'deuces' as const }]) cases.push({ variantMode: { kind: 'locked', variantId }, betting, wild });
      }
    }
    for (const c of cases) {
      const s = table(3, { variantMode: c.variantMode, betting: c.betting, wild: c.wild });
      expect(sharpPlays(betInput(s, s.hand!.round.actor!)!), JSON.stringify(c)).toBe(sharpFitsTable(c));
    }
    expect(cases.filter(sharpFitsTable)).toHaveLength(3);
  });

  it('raises aces and folds seven-deuce first in at a full table', () => {
    for (const p of BOT_PERSONALITIES) {
      for (let seed = 0; seed < 20; seed++) {
        const aces = sharpDecide(firstDecision(table(9), ['As', 'Ah']), p, rngOf(seed));
        expect(aces.type).toBe('raise');
        const trash = sharpDecide(firstDecision(table(9), ['7c', '2d']), p, rngOf(seed));
        expect(trash.type).toBe('fold');
      }
    }
  });

  it('pushes or folds with a short stack', () => {
    const s = table(2, {}, 80);
    const push = sharpDecide(firstDecision(s, ['Kd', 'Qd']), 'tight', rngOf(3));
    expect(push).toEqual({ type: 'raise', to: 80 });
    const fold = sharpDecide(firstDecision(table(6, {}, 80), ['8c', '3d']), 'tight', rngOf(3));
    expect(fold.type).toBe('fold');
  });

  it('decides the same from the same view and numbers, whatever the hidden cards are', () => {
    const a = table(4);
    const b = structuredClone(a);
    const seat = a.hand!.round.actor!;
    // Give another seat different down cards: the decider cannot see them, so nothing changes.
    const other = (seat + 1) % 4;
    const swap = b.hand!.deck.splice(0, 2);
    b.hand!.deck.push(...b.hand!.players[other]!.holeDown);
    b.hand!.players[other]!.holeDown = swap;
    for (const p of BOT_PERSONALITIES) {
      for (let seed = 0; seed < 10; seed++) {
        expect(sharpDecide(betInput(b, seat)!, p, rngOf(seed))).toEqual(sharpDecide(betInput(a, seat)!, p, rngOf(seed)));
      }
    }
  });

  it('reads what a holding makes on the board', () => {
    const scratch = new Int32Array(7);
    const b = (hole: string, board: string): number => {
      const [x, y] = hole.split(' ').map(cardId) as [number, number];
      const ids = board.split(' ').map(cardId);
      return bucket(x, y, ids, ids.length, scratch);
    };
    expect(b('Ks Qd', 'Kh 7c 2d')).toBe(2); // top pair
    expect(b('Ac Ad', 'Kh 7c 2d')).toBe(2); // overpair
    expect(b('7s 6d', 'Kh 7c 2d')).toBe(1); // middle pair
    expect(b('Kc 7d', 'Kh 7c 2d')).toBe(3); // two pair
    expect(b('9h 3h', 'Kh 7h 2d')).toBe(1); // flush draw
    expect(b('9c 8d', 'Th 7c 2d')).toBe(1); // open-ended
    expect(b('4c 3d', 'Kh 9c Td')).toBe(0); // nothing
    expect(b('4c 3d', 'Kh Kc Kd')).toBe(0); // trips on the board are everyone's
  });

  it('orders starting hands sensibly', () => {
    const pct = (a: string, b: string) => percentile(cardId(a), cardId(b));
    expect(pct('As', 'Ah')).toBeLessThan(0.01);
    expect(pct('As', 'Ks')).toBeLessThan(pct('As', 'Kd'));
    expect(pct('7c', '2d')).toBeGreaterThan(0.95);
  });

  it('plays legal, error-free hands at every table size and structure', () => {
    for (const betting of ['no-limit', 'fixed-limit'] as const) {
      for (const seats of [2, 3, 6, 9]) {
        const bots = seats === 2 ? [SHARP_IDS[0]!, 'classic:aggressive'] : [...SHARP_IDS, 'classic:station'];
        const r = runMatch({ bots, variants: ['holdem'], betting, deals: 8, seats, stackBB: seats === 3 ? 12 : 100, seed: seats });
        for (const s of r.bots.filter((x) => x.id.startsWith('sharp:'))) {
          expect(s.errors, `${betting} ${seats}`).toBe(0);
          expect(s.illegal, `${betting} ${seats}`).toBe(0);
          expect(s.native.bet).toBe(s.decisions.bet);
        }
      }
    }
  }, 60_000);
});
