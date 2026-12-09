/**
 * A fast hand evaluator for hold'em simulations: no wild cards, five to seven
 * natural cards, each an integer. It gives the same `value` the engine's
 * `bestHand` gives for the same cards, so the two can be compared directly;
 * the engine stays the authority at the table, and this is only for a bot
 * running thousands of simulated showdowns. Checked against `bestHand` in
 * `test/eval7.test.ts`.
 *
 * A card is `rank * 4 + suit`, rank 0 (a deuce) to 12 (an ace), suit 0 to 3.
 */
import { RANK_CHARS, SUITS, type Card } from '@calliope/engine';

export type CardId = number;

const SUIT_INDEX: Record<string, number> = { c: 0, d: 1, h: 2, s: 3 };

/** The integer for an engine card. Throws on a joker or anything else that is not a natural card. */
export function cardId(card: Card): CardId {
  const r = RANK_CHARS.indexOf(card.charAt(0));
  const s = SUIT_INDEX[card.charAt(1)];
  if (r < 0 || s === undefined || card.length !== 2) throw new Error(`Not a natural card: ${card}`);
  return r * 4 + s;
}

export function cardName(id: CardId): Card {
  return `${RANK_CHARS.charAt(id >> 2)}${SUITS[id & 3]}`;
}

/** For a 13-bit rank mask: the high card of its best straight as a rank value (5 to 14), or 0. */
const STRAIGHT = new Uint8Array(8192);
/** For a 13-bit rank mask: its highest set bit, or -1. */
const TOP = new Int8Array(8192);
for (let m = 1; m < 8192; m++) {
  TOP[m] = 31 - Math.clz32(m);
  for (let top = 12; top >= 4; top--) {
    if (((m >> (top - 4)) & 31) === 31) { STRAIGHT[m] = top + 2; break; }
  }
  if (STRAIGHT[m] === 0 && (m & 0b1000000001111) === 0b1000000001111) STRAIGHT[m] = 5;
}

/** The engine's encoding: category, then five tiebreak ranks in base 15. */
function enc(cat: number, a = 0, b = 0, c = 0, d = 0, e = 0): number {
  return ((((cat * 15 + a) * 15 + b) * 15 + c) * 15 + d) * 15 + e;
}

/** The top `n` ranks (as values 2..14) of a mask, packed into the encoding after `cat`. */
function topRanks(cat: number, mask: number, n: number, lead: number[] = []): number {
  const r = lead.slice();
  let m = mask;
  while (r.length < lead.length + n && m) {
    const t = TOP[m]!;
    r.push(t + 2);
    m &= ~(1 << t);
  }
  return enc(cat, r[0], r[1], r[2], r[3], r[4]);
}

const counts = new Uint8Array(13);

/**
 * The value of the best five-card hand among `n` cards of `cards` (5 to 7),
 * equal to `bestHand(...).value` in the engine. Higher wins.
 */
export function evaluate(cards: ArrayLike<CardId>, n = cards.length): number {
  let all = 0;
  let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
  let n0 = 0, n1 = 0, n2 = 0, n3 = 0;
  for (let i = 0; i < n; i++) {
    const c = cards[i]!;
    const r = c >> 2;
    const bit = 1 << r;
    counts[r]!++;
    all |= bit;
    switch (c & 3) {
      case 0: s0 |= bit; n0++; break;
      case 1: s1 |= bit; n1++; break;
      case 2: s2 |= bit; n2++; break;
      default: s3 |= bit; n3++;
    }
  }
  const flushMask = n0 >= 5 ? s0 : n1 >= 5 ? s1 : n2 >= 5 ? s2 : n3 >= 5 ? s3 : 0;
  let quad = -1, trip1 = -1, trip2 = -1, pair1 = -1, pair2 = -1, pair3 = -1;
  let singles = 0;
  for (let r = 12; r >= 0; r--) {
    const k = counts[r]!;
    if (k === 0) continue;
    counts[r] = 0;
    if (k === 4) quad = r;
    else if (k === 3) { if (trip1 < 0) trip1 = r; else trip2 = r; }
    else if (k === 2) { if (pair1 < 0) pair1 = r; else if (pair2 < 0) pair2 = r; else pair3 = r; }
    else singles |= 1 << r;
  }
  if (flushMask) {
    const sf = STRAIGHT[flushMask]!;
    if (sf) return enc(8, sf);
  }
  if (quad >= 0) {
    const kick = TOP[all & ~(1 << quad)]!;
    return enc(7, quad + 2, kick >= 0 ? kick + 2 : 0);
  }
  if (trip1 >= 0 && (trip2 >= 0 || pair1 >= 0)) return enc(6, trip1 + 2, Math.max(trip2, pair1) + 2);
  if (flushMask) return topRanks(5, flushMask, 5);
  const st = STRAIGHT[all]!;
  if (st) return enc(4, st);
  if (trip1 >= 0) return topRanks(3, singles, 2, [trip1 + 2]);
  if (pair2 >= 0) {
    // A third pair can be the kicker.
    const rest = (singles | (pair3 >= 0 ? 1 << pair3 : 0));
    return topRanks(2, rest, 1, [pair1 + 2, pair2 + 2]);
  }
  if (pair1 >= 0) return topRanks(1, singles, 3, [pair1 + 2]);
  return topRanks(0, singles, 5);
}
