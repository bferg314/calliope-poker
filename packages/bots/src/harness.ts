/**
 * The match harness: seeded hands between any registered bots on the real
 * engine, with no server. A new bot ships only once it has been measured here.
 *
 * Method:
 * - Duplicate deals. Each deal (one shuffled deck) is played once per seating
 *   of the lineup, so every bot gets every seat's cards and position; the luck
 *   of the deal cancels within a deal.
 * - Every hand starts fresh: every seat at the starting stack, the button in
 *   the same seat. That is the rebuy rule, and it makes deals independent.
 * - A deal and all its seatings form one block. Results are big blinds per 100
 *   hands, with a 95% interval from the spread of the per-block results.
 * - Heads-up is reported per pair of bots; multiway per bot.
 * - Errors, illegal decisions, decision times and decisions handed to a
 *   fallback bot are counted per bot. An error or an illegal decision becomes
 *   the engine's timeout (check or fold, the engine's own discard, its own
 *   pick), as at a real table.
 *
 * Pure apart from the clock, which is passed in, so it runs anywhere the
 * engine does.
 */
import {
  betInput, chooseInput, createTable, drawInput, fullDeck, getVariant, mulberry32, reduce, shuffle,
  type Action, type BettingStructure, type Card, type DecisionInput, type LegalActions, type TableConfig, type TableEvent,
  type TableState, type Wild,
} from '@calliope/engine';
import type { Random } from './bot.js';
import { decideBet, decideChoice, decideDraw, getBot } from './registry.js';

/** One big blind, in chips. Every other amount is set from it. */
export const BIG_BLIND = 10;

export interface MatchOptions {
  /** Bot ids, at least two. Repeats are allowed and count as separate entries. */
  bots: string[];
  /** Games to deal, one per deal in turn. Ignored when `dealersChoice` is set. */
  variants: string[];
  /** Deal dealer's choice from this list: the button's bot picks each hand. */
  dealersChoice?: string[];
  betting: BettingStructure | 'variant-default';
  wild?: Wild;
  /** Duplicate deals to play; each is played once per seating. */
  deals: number;
  /** Seats at the table: 2 for heads-up (every pair of bots), more for multiway (the bots cycled to fill them). */
  seats: number;
  /** Starting stack in big blinds, restored before every hand. */
  stackBB: number;
  seed: number;
  /** A clock in milliseconds, for decision times. */
  now?: () => number;
}

export type DecisionKind = 'bet' | 'draw' | 'choose';

export interface BotStats {
  id: string;
  decisions: Record<DecisionKind, number>;
  /** Decisions the bot made itself, as against through its fallback. */
  native: Record<DecisionKind, number>;
  errors: number;
  illegal: number;
  /** Decision times in milliseconds, all kinds together. */
  medianMs: number;
  p99Ms: number;
  maxMs: number;
}

export interface Standing {
  /** The bot, or for a heads-up pair the first of the two. */
  id: string;
  /** Its opponent, for a heads-up pair. */
  versus?: string;
  hands: number;
  blocks: number;
  bbPer100: number;
  /** 95% interval, plus or minus, in big blinds per 100. */
  ci95: number;
}

export interface MatchResult {
  mode: 'heads-up' | 'multiway';
  seats: number;
  deals: number;
  hands: number;
  standings: Standing[];
  bots: BotStats[];
  /** How the hands were set up, in words. */
  rules: string;
}

interface Collector {
  times: Map<string, number[]>;
  stats: Map<string, BotStats>;
}

function statsFor(c: Collector, id: string): BotStats {
  let s = c.stats.get(id);
  if (!s) {
    s = { id, decisions: { bet: 0, draw: 0, choose: 0 }, native: { bet: 0, draw: 0, choose: 0 }, errors: 0, illegal: 0, medianMs: 0, p99Ms: 0, maxMs: 0 };
    c.stats.set(id, s);
    c.times.set(id, []);
  }
  return s;
}

function legalBet(a: Action, legal: LegalActions): boolean {
  switch (a.type) {
    case 'fold': return legal.canFold;
    case 'check': return legal.canCheck;
    case 'call': return !legal.canCheck;
    case 'bet':
    case 'raise': {
      const r = legal.raise;
      return !!r && r.kind === a.type && Number.isInteger(a.to) && a.to >= r.min && a.to <= r.max;
    }
    default: return false;
  }
}

function legalDraw(cards: Card[], input: Extract<DecisionInput, { kind: 'draw' }>): boolean {
  const own = input.table.hand!.players[input.seat]!.holeDown;
  return Array.isArray(cards) && new Set(cards).size === cards.length && cards.length >= input.draw.min
    && cards.length <= input.draw.max && cards.every((c) => own.includes(c));
}

function tableConfig(o: MatchOptions, seats: number, variantId: string): Partial<TableConfig> {
  const stud = !o.dealersChoice && getVariant(variantId).forcedBets === 'antes-bringin';
  return {
    maxSeats: seats,
    variantMode: o.dealersChoice ? { kind: 'dealers-choice', allowed: o.dealersChoice } : { kind: 'locked', variantId },
    betting: o.betting,
    blinds: { small: BIG_BLIND / 2, big: BIG_BLIND },
    ante: stud || o.dealersChoice ? BIG_BLIND / 5 : 0,
    bringIn: BIG_BLIND / 2,
    fixedLimit: { small: BIG_BLIND, big: BIG_BLIND * 2 },
    wild: o.wild ?? { kind: 'none' },
  };
}

/**
 * Play one hand from a fresh table with `lineup[s]` in seat s. Returns each
 * seat's net in chips.
 */
function playHand(o: MatchOptions, lineup: string[], deck: Card[], variantId: string, seed: number, c: Collector): number[] {
  const now = o.now ?? (() => 0);
  const start = o.stackBB * BIG_BLIND;
  let s: TableState = createTable(tableConfig(o, lineup.length, variantId));
  lineup.forEach((id, seat) => {
    s = reduce(s, { type: 'sit', seat, player: { id: `s${seat}`, name: id, kind: 'bot' }, stack: start }).state;
  });
  s = reduce(s, { type: 'start-hand', deck }).state;
  let n = 0;
  for (let guard = 0; guard < 2000; guard++) {
    const h = s.hand!;
    if (h.stage !== 'choosing' && h.stage !== 'betting' && h.stage !== 'discarding') break;
    const seat = h.stage === 'choosing' ? h.chooser! : h.round.actor!;
    const id = lineup[seat]!;
    const bot = getBot(id);
    const stats = statsFor(c, id);
    const r = mulberry32((seed + n++ * 7919) >>> 0);
    const rng: Random = () => r(1_000_000) / 1_000_000;
    let event: TableEvent = { type: 'timeout', seat };
    // Timed from the input to the decision: the bot's own work, not the engine's.
    let t0 = 0;
    try {
      if (h.stage === 'choosing') {
        const input = chooseInput(s, seat)!;
        t0 = now();
        const got = decideChoice(bot, input, rng);
        stats.decisions.choose++;
        if (got.native) stats.native.choose++;
        if (input.allowed.includes(got.value)) event = { type: 'choose-variant', seat, variantId: got.value };
        else stats.illegal++;
      } else if (h.stage === 'discarding') {
        const input = drawInput(s, seat)!;
        t0 = now();
        const got = decideDraw(bot, input, rng);
        stats.decisions.draw++;
        if (got.native) stats.native.draw++;
        if (legalDraw(got.value, input)) event = { type: 'discard', seat, cards: got.value };
        else stats.illegal++;
      } else {
        const input = betInput(s, seat)!;
        t0 = now();
        const got = decideBet(bot, input, rng);
        stats.decisions.bet++;
        if (got.native) stats.native.bet++;
        if (legalBet(got.value, input.legal)) event = { type: 'action', seat, action: got.value };
        else stats.illegal++;
      }
      c.times.get(id)!.push(now() - t0);
    } catch {
      stats.errors++;
    }
    s = reduce(s, event).state;
  }
  if (s.hand!.stage !== 'settled') throw new Error(`A hand of ${variantId} did not finish`);
  return lineup.map((_, seat) => s.seats[seat]!.stack - start);
}

function percentile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
}

/** Mean and 95% half-interval of per-block values, both scaled to big blinds per 100 hands. */
function summarize(blocks: { net: number; hands: number }[]): { bbPer100: number; ci95: number; hands: number } {
  const per = blocks.filter((b) => b.hands > 0).map((b) => (b.net / b.hands / BIG_BLIND) * 100);
  const hands = blocks.reduce((a, b) => a + b.hands, 0);
  if (per.length === 0) return { bbPer100: 0, ci95: 0, hands };
  const mean = per.reduce((a, b) => a + b, 0) / per.length;
  const variance = per.length > 1 ? per.reduce((a, b) => a + (b - mean) ** 2, 0) / (per.length - 1) : 0;
  return { bbPer100: mean, ci95: 1.96 * Math.sqrt(variance / per.length), hands };
}

/** The seatings of a lineup: each bot in each seat once. */
function seatings<T>(lineup: T[]): T[][] {
  return lineup.map((_, r) => lineup.map((__, s) => lineup[(s + r) % lineup.length]!));
}

export function runMatch(o: MatchOptions): MatchResult {
  if (o.bots.length < 2) throw new Error('A match needs at least two bots');
  if (o.seats < 2) throw new Error('A match needs at least two seats');
  for (const id of o.bots) getBot(id);
  const games = o.dealersChoice ?? o.variants;
  if (games.length === 0) throw new Error('No games to deal');
  for (const v of games) {
    const max = getVariant(v).players.max;
    if (o.seats > max) throw new Error(`${v} seats at most ${max}`);
  }
  const c: Collector = { times: new Map(), stats: new Map() };
  const jokers = o.wild?.kind === 'jokers' ? 2 : 0;
  const standings: Standing[] = [];
  let hands = 0;

  /** Plays every deal for one set of entrants; returns per-entry blocks. */
  const play = (entrants: string[], seats: number, salt: number): { net: number; hands: number }[][] => {
    const lineup = Array.from({ length: seats }, (_, i) => i);
    const blocks = entrants.map(() => [] as { net: number; hands: number }[]);
    for (let d = 0; d < o.deals; d++) {
      const deckSeed = (o.seed * 1_000_003 + d) >>> 0;
      const deck = shuffle(fullDeck(jokers), mulberry32(deckSeed));
      const variantId = o.dealersChoice ? o.dealersChoice[0]! : o.variants[d % o.variants.length]!;
      const block = entrants.map(() => ({ net: 0, hands: 0 }));
      // Every seating draws the same random numbers, so a bot playing itself breaks exactly even.
      seatings(lineup).forEach((seating) => {
        // Seat s holds entry seating[s], cycled over the entrants.
        const ids = seating.map((e) => entrants[e % entrants.length]!);
        const net = playHand(o, ids, deck, variantId, (deckSeed ^ (salt * 65_537)) >>> 0, c);
        seating.forEach((e, s) => {
          const b = block[e % entrants.length]!;
          b.net += net[s]!;
          b.hands++;
        });
        hands++;
      });
      block.forEach((b, i) => blocks[i]!.push(b));
    }
    return blocks;
  };

  if (o.seats === 2) {
    for (let i = 0; i < o.bots.length; i++) {
      for (let j = i + 1; j < o.bots.length; j++) {
        const blocks = play([o.bots[i]!, o.bots[j]!], 2, i * 31 + j);
        standings.push({ id: o.bots[i]!, versus: o.bots[j]!, blocks: o.deals, ...summarize(blocks[0]!) });
      }
    }
  } else {
    const blocks = play(o.bots, o.seats, 1);
    // Several entries can share an id: merge them by block.
    const byId = new Map<string, { net: number; hands: number }[]>();
    o.bots.forEach((id, e) => {
      const into = byId.get(id) ?? Array.from({ length: o.deals }, () => ({ net: 0, hands: 0 }));
      blocks[e]!.forEach((b, d) => { into[d]!.net += b.net; into[d]!.hands += b.hands; });
      byId.set(id, into);
    });
    for (const [id, b] of byId) standings.push({ id, blocks: o.deals, ...summarize(b) });
  }

  for (const [id, s] of c.stats) {
    const t = [...c.times.get(id)!].sort((a, b) => a - b);
    s.medianMs = percentile(t, 0.5);
    s.p99Ms = percentile(t, 0.99);
    s.maxMs = t.at(-1) ?? 0;
  }

  const game = o.dealersChoice ? `dealer's choice of ${o.dealersChoice.join(', ')}` : o.variants.join(', ');
  return {
    mode: o.seats === 2 ? 'heads-up' : 'multiway',
    seats: o.seats,
    deals: o.deals,
    hands,
    standings,
    bots: [...c.stats.values()],
    rules: `${game}, ${o.betting}, ${o.wild && o.wild.kind !== 'none' ? `${o.wild.kind} wild` : 'nothing wild'}; `
      + `blinds ${BIG_BLIND / 2}/${BIG_BLIND}; every hand starts with every seat at ${o.stackBB} big blinds and the button in the same seat; `
      + `each deal played once per seating (${o.seats} seatings), one block per deal.`,
  };
}
