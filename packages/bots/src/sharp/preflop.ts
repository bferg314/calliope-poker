import type { CardId } from './eval7.js';
import { PREFLOP_EQUITY } from './preflop-table.js';

/**
 * The 169 starting hands on a 13 by 13 grid: pairs on the diagonal, suited
 * hands above it (row the higher rank), offsuit below (column the higher).
 */
export function handClass(a: CardId, b: CardId): number {
  const ra = a >> 2;
  const rb = b >> 2;
  const hi = Math.max(ra, rb);
  const lo = Math.min(ra, rb);
  if (hi === lo) return hi * 13 + hi;
  return (a & 3) === (b & 3) ? hi * 13 + lo : lo * 13 + hi;
}

/** A starting hand's equity against `opponents` random hands (1 to 5; more are read as 5). */
export function equityVsRandom(cls: number, opponents: number): number {
  const row = PREFLOP_EQUITY[Math.max(1, Math.min(5, opponents)) - 1]!;
  return row[cls]!;
}

/** How many of the 1,326 two-card hands each class stands for. */
function combos(cls: number): number {
  const r = Math.floor(cls / 13);
  const c = cls % 13;
  return r === c ? 6 : r > c ? 4 : 12;
}

/**
 * Each class's place in the order of starting hands, as the share of all
 * hands at least as good (0 is aces, 1 the worst). Ordered by heads-up
 * equity against a random hand, which is how ranges are read here.
 */
const PERCENTILE = new Float64Array(169);
{
  const order = Array.from({ length: 169 }, (_, i) => i).sort((x, y) => equityVsRandom(y, 1) - equityVsRandom(x, 1));
  let seen = 0;
  for (const cls of order) {
    seen += combos(cls);
    PERCENTILE[cls] = seen / 1326;
  }
}

/** Where a starting hand ranks among all of them: 0.005 for aces, 1 for the worst. */
export function percentile(a: CardId, b: CardId): number {
  return PERCENTILE[handClass(a, b)]!;
}

/** The same, read from a table indexed by both cards, for the simulation's inner loop. */
export const PAIR_PERCENTILE = new Float64Array(52 * 52);
for (let a = 0; a < 52; a++) for (let b = 0; b < 52; b++) if (a !== b) PAIR_PERCENTILE[a * 52 + b] = percentile(a, b);
