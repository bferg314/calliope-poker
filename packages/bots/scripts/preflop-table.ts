/**
 * Writes src/sharp/preflop-table.ts: each of the 169 starting hands' equity
 * against one to five random hands, by simulation with the fast evaluator.
 * Seeded, so it writes the same file every time.
 *
 *   npx tsx packages/bots/scripts/preflop-table.ts [trials]
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { mulberry32 } from '@calliope/engine';
import { evaluate } from '../src/sharp/eval7.js';

const trials = Number(process.argv[2] ?? 20_000);
const rng = mulberry32(169);
const out: number[][] = [];
const hand = new Int32Array(7);
const pool = new Int32Array(52);
for (let opp = 1; opp <= 5; opp++) {
  const row: number[] = [];
  for (let idx = 0; idx < 169; idx++) {
    const a = Math.floor(idx / 13);
    const b = idx % 13;
    // Grid: suited above the diagonal (row > column), offsuit below, pairs on it.
    const hi = Math.max(a, b);
    const lo = Math.min(a, b);
    const suited = a > b;
    const c1 = hi * 4;
    const c2 = lo * 4 + (suited ? 0 : 1);
    let n = 0;
    for (let c = 0; c < 52; c++) if (c !== c1 && c !== c2) pool[n++] = c;
    let share = 0;
    for (let t = 0; t < trials; t++) {
      let k = 0;
      const draw = (): number => {
        const j = k + rng(n - k);
        const x = pool[j]!;
        pool[j] = pool[k]!;
        pool[k++] = x;
        return x;
      };
      for (let i = 0; i < 5; i++) hand[2 + i] = draw();
      hand[0] = c1; hand[1] = c2;
      const mine = evaluate(hand, 7);
      let best = true;
      let ties = 0;
      for (let o = 0; o < opp && best; o++) {
        hand[0] = draw(); hand[1] = draw();
        const v = evaluate(hand, 7);
        if (v > mine) best = false;
        else if (v === mine) ties++;
      }
      if (best) share += 1 / (ties + 1);
    }
    row.push(Math.round((share / trials) * 1000) / 1000);
  }
  out.push(row);
  console.log(`against ${opp}: done`);
}

const file = fileURLToPath(new URL('../src/sharp/preflop-table.ts', import.meta.url));
const lines = [
  '/**',
  ' * Each starting hand\'s equity against one to five random hands. Written by',
  ` * scripts/preflop-table.ts (${trials.toLocaleString('en')} deals a hand, seeded); do not edit by hand.`,
  ' * Row k is against k + 1 opponents; index `row * 13 + column` on the grid',
  ' * of `preflop.ts`, ranks 0 (deuce) to 12 (ace).',
  ' */',
  'export const PREFLOP_EQUITY: readonly (readonly number[])[] = [',
  ...out.map((row) => `  [${row.join(', ')}],`),
  '];',
  '',
];
writeFileSync(file, lines.join('\n'));
console.log(`wrote ${file}`);
