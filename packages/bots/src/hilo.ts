/**
 * How the classic bot rates a hand when the pot is split between the best high
 * and the best low of eight or under (Omaha Hi-Lo, Stud Hi-Lo).
 *
 * The high side is the estimate every other game uses. The low side is worked
 * out from the cards the seat can see: over every way the rest of the cards
 * can fall, how often anyone has a low, how often this seat's is the best, and
 * how often it is tied and so paid half as much. From those comes a share of
 * the pot, with the three cases kept apart: when nobody can make a low the
 * high plays for all of it; when others can but this seat cannot, for half, or
 * all if none of them gets there; otherwise both halves count.
 */
import { getVariant, isJoker, playersInHand, rankOf, wildTest, type Card, type TableView, type WildTest } from '@calliope/engine';

/** The numbers the harness settled. See docs/bots.md. */
export interface HiLoParams {
  /** Added for a hand good both ways, since a scoop is where the profit is. */
  scoop: number;
  /** Taken from a low with little high to go with it, for each opponent past the first. */
  bareLow: number;
  /** How much harder to bet early, when a bet can still win the pot unopposed. */
  early: number;
  /** The same on the last street: below zero, since whoever is still in has more than a random hand. */
  late: number;
}

export const HI_LO: Record<'omaha8' | 'stud8', HiLoParams> = {
  omaha8: { scoop: 0.3, bareLow: 0.05, early: 0.9, late: -0.6 },
  stud8: { scoop: 0, bareLow: 0, early: 0.9, late: -0.6 },
};

/** Low ranks as bits: ace is bit 0, eight is bit 7. A low is five bits, and the smaller number is the better hand. */
const LOW_RANKS = 8;
const FULL = (1 << LOW_RANKS) - 1;
const NO_LOW = Infinity;

const lowBit = (c: Card): number => {
  const r = rankOf(c) === 14 ? 1 : rankOf(c);
  return r <= LOW_RANKS ? 1 << (r - 1) : 0;
};

const bits = (mask: number): number => {
  let n = 0;
  for (let m = mask; m; m &= m - 1) n++;
  return n;
};
const BITS = Array.from({ length: FULL + 1 }, (_, m) => bits(m));

interface Cards {
  mask: number;
  wilds: number;
}

function read(cards: readonly Card[], isWild: WildTest | undefined): Cards {
  let mask = 0;
  let wilds = 0;
  for (const c of cards) {
    if (isJoker(c) || isWild?.(c)) wilds++;
    else mask |= lowBit(c);
  }
  return { mask, wilds };
}

/** Add `need` ranks to `held`, lowest first, from `from` or a wild card. NO_LOW when they run out. */
function fill(held: number, from: number, wilds: number, need: number): number {
  let out = held;
  let spare = wilds;
  for (let i = 0; i < LOW_RANKS && need > 0; i++) {
    const b = 1 << i;
    if (out & b) continue;
    if (from & b) { out |= b; need--; } else if (spare > 0) { out |= b; spare--; need--; }
  }
  return need > 0 ? NO_LOW : out;
}

/** How many cards of each low rank the seat has not seen, and of all other cards together. */
interface Unseen {
  low: number[];
  total: number;
}

function unseen(seen: readonly Card[]): Unseen {
  const low = Array<number>(LOW_RANKS).fill(4);
  for (const c of seen) {
    if (isJoker(c)) continue;
    const b = lowBit(c);
    if (b) low[Math.log2(b)]!--;
  }
  return { low, total: 52 - seen.length };
}

/** The chance of each set of low ranks after `draws` more cards on top of `start`. */
function spread(start: number, draws: number, left: Unseen): Float64Array {
  const p = left.low.map((n) => n / left.total);
  let now = new Float64Array(FULL + 1);
  now[start] = 1;
  for (let d = 0; d < draws; d++) {
    const next = new Float64Array(FULL + 1);
    for (let m = 0; m <= FULL; m++) {
      const at = now[m]!;
      if (at === 0) continue;
      let moved = 0;
      for (let i = 0; i < LOW_RANKS; i++) {
        if (m & (1 << i)) continue;
        next[m | (1 << i)]! += at * p[i]!;
        moved += p[i]!;
      }
      next[m]! += at * (1 - moved);
    }
    now = next;
  }
  return now;
}

export interface LowOdds {
  /** The chance somebody still in, this seat included, ends with a low. */
  any: number;
  /** The chance this seat ends with one. */
  make: number;
  /** The part of the low half this seat can expect: winning it, less what ties give away. */
  share: number;
}

const PAIRS = Array.from({ length: LOW_RANKS }, (_, a) => Array.from({ length: LOW_RANKS - a - 1 }, (__, k) => [a, a + k + 1] as const)).flat();

/** Omaha: a low needs two different low cards from the hole and three from the board. */
export function omahaLowOdds(hole: readonly Card[], board: readonly Card[], toCome: number, opponents: number, isWild?: WildTest): LowOdds {
  const left = unseen([...hole, ...board]);
  const mine = read(hole, isWild);
  const shared = read(board, isWild);
  const holds: number[] = [];
  for (const [a, b] of PAIRS) if (mine.mask & (1 << a) && mine.mask & (1 << b)) holds.push((1 << a) | (1 << b));
  if (mine.wilds > 0) for (let i = 0; i < LOW_RANKS; i++) if (mine.mask & (1 << i)) for (let j = 0; j < LOW_RANKS; j++) if (j !== i) holds.push((1 << i) | (1 << j));
  if (mine.wilds > 1) for (const [a, b] of PAIRS) holds.push((1 << a) | (1 << b));

  // The chance an opponent's hole cards include at least one of each of two ranks.
  const size = hole.length;
  const none = (n: number): number => {
    let p = 1;
    for (let i = 0; i < size; i++) p *= Math.max(0, left.total - n - i) / Math.max(1, left.total - i);
    return p;
  };
  const theirs = PAIRS.map(([a, b]) => ({
    pair: (1 << a) | (1 << b),
    p: Math.max(0, 1 - none(left.low[a]!) - none(left.low[b]!) + none(left.low[a]! + left.low[b]!)),
  }));

  const odds: LowOdds = { any: 0, make: 0, share: 0 };
  const ends = spread(shared.mask, toCome, left);
  for (let m = 0; m <= FULL; m++) {
    const at = ends[m]!;
    if (at === 0 || BITS[m]! + shared.wilds < 3) continue;
    let best = NO_LOW;
    for (const pair of holds) best = Math.min(best, fill(pair, m & ~pair, shared.wilds, 3));
    // Each opponent, on this board: no better low, no equal one, none at all.
    let notBetter = 1;
    let notEqual = 1;
    let without = 1;
    for (const o of theirs) {
      const low = fill(o.pair, m & ~o.pair, shared.wilds, 3);
      if (low === NO_LOW) continue;
      without *= 1 - o.p;
      if (low < best) notBetter *= 1 - o.p;
      else if (low === best) notEqual *= 1 - o.p;
    }
    if (best === NO_LOW) {
      odds.any += at * (1 - without ** opponents);
      continue;
    }
    odds.any += at;
    odds.make += at;
    odds.share += at * notBetter ** opponents * (0.5 + 0.5 * notEqual ** opponents);
  }
  return odds;
}

/** Stud: a low is any five of seven cards, and what the others show says how likely theirs are. */
export function studLowOdds(
  hole: readonly Card[], board: readonly Card[], toCome: number, others: readonly { up: readonly Card[]; hidden: number }[], isWild?: WildTest,
): LowOdds {
  const left = unseen([...hole, ...board, ...others.flatMap((o) => o.up)]);
  /** The chance of each low a hand can end with; what is missing from 1 is no low at all. */
  const lows = (cards: readonly Card[], draws: number): Map<number, number> => {
    const held = read([...cards, ...board], isWild);
    const out = new Map<number, number>();
    spread(held.mask, draws, left).forEach((at, m) => {
      if (at === 0) return;
      const low = fill(0, m, held.wilds, 5);
      if (low !== NO_LOW) out.set(low, (out.get(low) ?? 0) + at);
    });
    return out;
  };
  const mine = lows(hole, toCome);
  const rest = others.map((o) => lows(o.up, o.hidden + toCome));
  const total = (m: Map<number, number>): number => [...m.values()].reduce((a, b) => a + b, 0);
  const make = total(mine);
  const odds: LowOdds = { any: 1 - (1 - make) * rest.reduce((a, o) => a * (1 - total(o)), 1), make, share: 0 };
  for (const [low, at] of mine) {
    let notBetter = 1;
    let notEqual = 1;
    for (const o of rest) {
      let better = 0;
      for (const [theirs, p] of o) if (theirs < low) better += p;
      notBetter *= 1 - better;
      notEqual *= 1 - (o.get(low) ?? 0);
    }
    odds.share += at * notBetter * (0.5 + 0.5 * notEqual);
  }
  return odds;
}

/** The low side of the seat's hand, from what it can see. */
export function lowOdds(table: TableView, seat: number): LowOdds {
  const h = table.hand!;
  const p = h.players[seat]!;
  const v = getVariant(h.variantId);
  const isWild = wildTest(h.wild);
  const seen = (cards: readonly (Card | null)[]): Card[] => cards.filter((c): c is Card => c !== null);
  const hole = seen([...p.holeDown, ...p.holeUp]);
  const others = playersInHand(h).filter((o) => o.seat !== seat);
  const later = v.streets.slice(h.streetIndex + 1);
  if (v.holeCardsUsed === 2) {
    return omahaLowOdds(hole, h.board, later.reduce((a, s) => a + (s.deal.community ?? 0), 0), others.length, isWild);
  }
  const toCome = later.reduce((a, s) => a + (s.deal.holeDown ?? 0) + (s.deal.holeUp ?? 0), 0);
  return studLowOdds(hole, h.board, toCome, others.map((o) => ({ up: seen(o.holeUp), hidden: o.holeDown.length })), isWild);
}

/**
 * How often a high estimate really wins, heads-up: on the first street and on
 * the last, measured over thousands of hands played out with no folding
 * (docs/bots.md). The estimate is a rule of thumb, not a chance, so it has to
 * be turned into one before it can be weighed against the low's.
 */
type Curve = readonly (readonly [estimate: number, wins: number])[];
const OMAHA_WINS: [Curve, Curve] = [
  [[0, 0.33], [0.15, 0.45], [0.25, 0.51], [0.35, 0.6], [0.45, 0.72], [0.55, 0.8], [1, 1]],
  [[0, 0.01], [0.1, 0.12], [0.17, 0.25], [0.25, 0.47], [0.42, 0.64], [0.55, 0.82], [0.75, 0.88], [0.85, 0.94], [1, 1]],
];
const STUD_WINS: [Curve, Curve] = [
  [[0, 0.35], [0.15, 0.42], [0.25, 0.45], [0.35, 0.5], [0.45, 0.56], [0.54, 0.65], [0.76, 0.86], [1, 1]],
  [[0, 0.01], [0.22, 0.08], [0.38, 0.25], [0.52, 0.42], [0.64, 0.74], [0.76, 0.86], [0.85, 0.93], [1, 1]],
];

/** Read a curve forwards (estimate to wins) or, with `back`, the other way. */
function along(curve: Curve, x: number, back = false): number {
  const [i, o] = back ? [1, 0] : [0, 1];
  let prev = curve[0]!;
  if (x <= prev[i]!) return prev[o]!;
  for (const at of curve) {
    if (x <= at[i]!) return at[i] === prev[i] ? at[o]! : prev[o]! + ((x - prev[i]!) / (at[i]! - prev[i]!)) * (at[o]! - prev[o]!);
    prev = at;
  }
  return prev[o]!;
}

export interface SplitRead {
  /** The part of the pot the hand can expect, which is what a call is weighed on. */
  share: number;
  /**
   * How good a hand would have to be, in a game with one winner, to expect as
   * much from as many opponents: what betting and raising go by. Half a pot is
   * worth little more than a call against one player, who puts in as much as
   * you do, and worth raising against four.
   */
  strength: number;
}

/** Read a hand in a split pot, given how strong its high is. */
export function readHiLo(table: TableView, seat: number, high: number, params: HiLoParams): SplitRead {
  const h = table.hand;
  if (!h?.players[seat]) return { share: 0, strength: 0 };
  const low = lowOdds(table, seat);
  const v = getVariant(h.variantId);
  const opponents = Math.max(1, playersInHand(h).length - 1);
  const [early, late] = v.holeCardsUsed === 2 ? OMAHA_WINS : STUD_WINS;
  const done = h.streetIndex / (v.streets.length - 1);
  // Beating several players early on is likelier than beating each in turn, since they share the cards to come.
  const field = opponents ** (0.65 + 0.35 * done);
  const wins = ((1 - done) * along(early, high) + done * along(late, high)) ** field;

  // With no low possible for anyone, `any` is zero and the high plays for it all.
  let share = wins * (1 - low.any / 2) + low.share / 2;
  share += params.scoop * wins * low.share;
  share -= params.bareLow * low.share * (1 - wins) * (opponents - 1);
  // Back to a strength on stud's scale, whichever game this is: Omaha's highs are
  // rated low for what they win, and bots that go by that fold far too much.
  share = Math.max(0, Math.min(1, share));
  const each = share ** (1 / field);
  const strength = (1 - done) * along(STUD_WINS[0], each, true) + done * along(STUD_WINS[1], each, true);
  const press = params.early * (1 - done) + params.late * done;
  return { share, strength: Math.max(0, Math.min(1, strength + press * strength * (1 - strength))) };
}
