import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import type { HandSummary, HandSummaryPlayer, PotAward } from '@calliope/engine';
import { splitSummary, summaryResults } from '@calliope/engine';
import type { HandDetail, HandListItem } from '@calliope/shared';
import { registerHttp, type Services } from '../src/http.js';
import { buildReport, newRoom } from '../src/room.js';

const player = (seat: number, name: string, won: number, handLabel: string, secondLabel?: string): HandSummaryPlayer => ({
  seat, playerId: name.toLowerCase(), name, kind: 'human', holeDown: ['As', 'Ad', 'Kh', 'Qh'], holeUp: [], folded: false, vpip: true, pfr: false,
  sawShowdown: true, wonShowdown: won > 0, won, net: won - 30, startStack: 1000, endStack: 970 + won, handLabel, ...(secondLabel ? { secondLabel } : {}),
});
const POTS: PotAward[] = [
  { amount: 60, eligible: [0, 1, 2], winners: [0, 2], payouts: { 0: 30, 2: 30 }, sides: [
    { side: 'high', amount: 30, winners: [0], payouts: { 0: 30 } }, { side: 'low', amount: 30, winners: [2], payouts: { 2: 30 } },
  ] },
  { amount: 40, eligible: [0, 1], winners: [0], payouts: { 0: 40 }, sides: [{ side: 'high', amount: 40, winners: [0], payouts: { 0: 40 } }] },
];
/** A hi-lo hand with a side pot that had no low. */
const hand = (over: Partial<HandSummary> = {}): HandSummary => ({
  number: 1, variantId: 'omaha8', betting: 'fixed-limit', stakes: { blinds: { small: 5, big: 10 }, ante: 0, bringIn: 5, fixedLimit: { small: 10, big: 20 } },
  board: ['3h', '4s', '7c', 'Kh', 'Td'], potTotal: 100, showdown: true, button: 0, pots: POTS,
  players: [player(0, 'Ann', 70, 'Three of a kind, kings'), player(1, 'Bob', 0, 'Pair of queens'), player(2, 'Cid', 30, 'Ace high', 'Seven low, 7-4-3-2-A')],
  winners: [{ seat: 0, playerId: 'ann', amount: 70, handLabel: 'Three of a kind, kings' }, { seat: 2, playerId: 'cid', amount: 30, handLabel: 'Ace high' }],
  wild: { kind: 'none' }, log: [], ...over,
});
const SAID = 'Main pot: Ann won the high, Cid the low; Side pot: Ann scooped 40, no low';

async function get<T>(hands: HandSummary[], url: string): Promise<T> {
  const app = Fastify();
  registerHttp(app, {
    auth: { userFrom: async () => null, publicUser: () => null },
    db: { roomHands: async () => hands, roomAccess: async () => ({ mode: 'friends', hostId: 'ann' }) },
    manager: { get: () => undefined, rooms: new Map() }, policy: {}, sweep: async () => undefined,
  } as unknown as Services);
  return (await app.inject({ method: 'GET', url })).json() as T;
}
const reportOf = (h: HandSummary) => {
  const r = newRoom({ code: 'ABC234', host: { id: 'ann', name: 'Ann' }, now: 1 });
  r.hands.push(h);
  return buildReport(r, 2);
};

describe('a saved hi-lo hand', () => {
  it('reads the same in the list, the review and the report', async () => {
    expect((await get<HandListItem[]>([hand()], '/api/rooms/ABC234/hands'))[0]!.split).toBe(SAID);
    expect(splitSummary(summaryResults((await get<HandDetail>([hand()], '/api/rooms/ABC234/hands/1')).hand))).toBe(SAID);
    // The figure is the whole hand, side pots included.
    expect(reportOf(hand()).biggestPot).toMatchObject({ amount: 100, split: SAID });
  });

  it('adds nothing to a hand with one winner, or one saved before pots were kept', async () => {
    const plain = hand({ variantId: 'holdem', pots: [{ amount: 100, eligible: [0, 1], winners: [0], payouts: { 0: 100 } }] });
    const { pots: _, ...old } = hand({ variantId: 'holdem' });
    for (const h of [plain, old as HandSummary]) {
      expect((await get<HandListItem[]>([h], '/api/rooms/ABC234/hands'))[0]).not.toHaveProperty('split');
      expect(reportOf(h).biggestPot).not.toHaveProperty('split');
    }
  });
});
