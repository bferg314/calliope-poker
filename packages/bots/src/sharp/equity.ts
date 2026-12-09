/**
 * Equity by simulation: deal the unknown cards many times over, with each
 * opponent's hole cards drawn from a range, and count the share of the pot
 * the bot's hand would win.
 */
import type { Random } from '../bot.js';
import { evaluate, type CardId } from './eval7.js';
import { PAIR_PERCENTILE } from './preflop.js';

/**
 * What one opponent is taken to hold. Preflop: hands in the best `top` share
 * of all hands, plus a thin tail (`tail`, a weight from 0 to 1) of
 * everything else, since nobody plays a chart exactly. After the flop each
 * holding is weighed again by what it makes on the board (see `bucket`).
 */
export interface Range {
  top: number;
  tail: number;
  /** Weight for buckets 0 (nothing) to 3 (two pair or better), or null for no reweighing. */
  board: readonly [number, number, number, number] | null;
}

const BOARD_RANKS = new Uint8Array(13);

/**
 * What two hole cards make with the board, roughly as a player would see
 * it: 3 for two pair or better that uses a hole card, 2 for top pair or an
 * overpair, 1 for a smaller pair, a draw or two overcards, 0 for nothing.
 * The board has three to five cards.
 */
export function bucket(h1: CardId, h2: CardId, board: ArrayLike<CardId>, nb: number, scratch: Int32Array): number {
  let top = 0;
  let boardMask = 0;
  for (let i = 0; i < nb; i++) {
    const r = board[i]! >> 2;
    BOARD_RANKS[r]!++;
    boardMask |= 1 << r;
    if (r > top) top = r;
  }
  const r1 = h1 >> 2;
  const r2 = h2 >> 2;
  const hit1 = BOARD_RANKS[r1]!;
  const hit2 = r1 === r2 ? 0 : BOARD_RANKS[r2]!;
  for (let i = 0; i < nb; i++) BOARD_RANKS[board[i]! >> 2] = 0;

  scratch[0] = h1;
  scratch[1] = h2;
  for (let i = 0; i < nb; i++) scratch[2 + i] = board[i]!;
  const cat = Math.floor(evaluate(scratch, nb + 2) / 759_375); // 15 ** 5
  const pocket = r1 === r2;
  // The highest rank of the bot's own that pairs, or -1.
  const own = Math.max(hit1 ? r1 : -1, hit2 ? r2 : -1, pocket ? r1 : -1);
  const pairLevel = (r: number): number => (r >= top ? 2 : 1);
  if (cat >= 4) return 3;
  if (cat === 3) return hit1 || hit2 || pocket ? 3 : 0; // or trips on the board
  if (cat === 2) {
    if (hit1 && hit2) return 3;
    if (own >= 0) return pairLevel(own); // one pair of its own beside a pair on the board
  } else if (cat === 1 && own >= 0) {
    return pairLevel(own);
  }
  if (nb < 5) {
    // A flush draw that uses a hole card.
    let n1 = 0;
    let n2 = 0;
    const s1 = h1 & 3;
    const s2 = h2 & 3;
    for (let i = 0; i < nb; i++) {
      if ((board[i]! & 3) === s1) n1++;
      if ((board[i]! & 3) === s2) n2++;
    }
    if (s1 === s2 ? n1 >= 2 : n1 >= 3 || n2 >= 3) return 1;
    // Four to an open straight that uses a hole card.
    const mask = boardMask | (1 << r1) | (1 << r2);
    for (let lo = 0; lo <= 9; lo++) {
      const w = (mask >> lo) & 15;
      if (w === 15 && (((1 << r1) | (1 << r2)) & (15 << lo))) return 1;
    }
    if (nb === 3 && r1 > top && r2 > top) return 1;
  }
  return 0;
}

export interface EquityQuery {
  hole: readonly [CardId, CardId];
  board: readonly CardId[];
  ranges: readonly Range[];
  /** Simulated deals. */
  trials: number;
}

const pool = new Int32Array(52);
const hand = new Int32Array(7);
const opp = new Int32Array(10);
const scratch = new Int32Array(7);
const fullBoard = new Int32Array(5);

/** The bot's share of the pot at a showdown against every range, 0 to 1. */
export function equity(q: EquityQuery, rng: Random): number {
  const nOpp = q.ranges.length;
  if (nOpp === 0) return 1;
  const used = new Uint8Array(52);
  used[q.hole[0]] = 1;
  used[q.hole[1]] = 1;
  for (const c of q.board) used[c] = 1;
  let n = 0;
  for (let c = 0; c < 52; c++) if (!used[c]) pool[n++] = c;
  const nb = q.board.length;
  for (let i = 0; i < nb; i++) fullBoard[i] = q.board[i]!;

  let share = 0;
  for (let t = 0; t < q.trials; t++) {
    let k = 0;
    const draw = (): number => {
      const j = k + Math.floor(rng() * (n - k));
      const x = pool[j]!;
      pool[j] = pool[k]!;
      pool[k++] = x;
      return x;
    };
    for (let o = 0; o < nOpp; o++) {
      const range = q.ranges[o]!;
      // Draw until a holding passes the range's weights; give up after a while and keep the last.
      for (let tries = 0; ; tries++) {
        const a = draw();
        const b = draw();
        let w = PAIR_PERCENTILE[a * 52 + b]! <= range.top ? 1 : range.tail;
        if (w > 0 && range.board && nb >= 3) w *= range.board[bucket(a, b, q.board, nb, scratch)]!;
        if (tries >= 40 || w >= 1 || rng() < w) {
          opp[o * 2] = a;
          opp[o * 2 + 1] = b;
          break;
        }
        k -= 2; // put them back
      }
    }
    for (let i = nb; i < 5; i++) fullBoard[i] = draw();
    for (let i = 0; i < 5; i++) hand[2 + i] = fullBoard[i]!;
    hand[0] = q.hole[0];
    hand[1] = q.hole[1];
    const mine = evaluate(hand, 7);
    let ties = 0;
    let lost = false;
    for (let o = 0; o < nOpp; o++) {
      hand[0] = opp[o * 2]!;
      hand[1] = opp[o * 2 + 1]!;
      const v = evaluate(hand, 7);
      if (v > mine) { lost = true; break; }
      if (v === mine) ties++;
    }
    if (!lost) share += 1 / (ties + 1);
  }
  return share / q.trials;
}
