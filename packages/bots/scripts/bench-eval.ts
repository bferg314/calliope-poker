/**
 * Times the engine's `bestHand` against the bots' fast evaluator on the same
 * random seven-card hands, and checks that they agree.
 *
 *   npx tsx packages/bots/scripts/bench-eval.ts [hands]
 */
import { performance } from 'node:perf_hooks';
import { bestHand, fullDeck, mulberry32, shuffle } from '@calliope/engine';
import { cardId, evaluate } from '../src/sharp/eval7.js';

const n = Number(process.argv[2] ?? 50_000);
const r = mulberry32(7);
const hands = Array.from({ length: n }, () => shuffle(fullDeck(0), r).slice(0, 7));
const ids = hands.map((h) => h.map(cardId));

const time = (label: string, f: (i: number) => number): number => {
  let best = Infinity;
  for (let k = 0; k < 3; k++) {
    const t = performance.now();
    let x = 0;
    for (let i = 0; i < n; i++) x += f(i);
    best = Math.min(best, (performance.now() - t) / n);
    if (x === -1) console.log(x);
  }
  console.log(`${label.padEnd(10)} ${(best * 1000).toFixed(3)} us per seven-card hand`);
  return best;
};

const slow = time('bestHand', (i) => bestHand(hands[i]!).value);
const fast = time('evaluate', (i) => evaluate(ids[i]!));
let bad = 0;
for (let i = 0; i < n; i++) if (bestHand(hands[i]!).value !== evaluate(ids[i]!)) bad++;
console.log(`agree on ${n - bad} of ${n}; ${(slow / fast).toFixed(0)}x faster`);
// The simulation budget sharp was sized for: 1,000 showdowns, against five opponents at most.
for (const opp of [1, 5]) {
  const evals = 1000 * (opp + 1);
  console.log(`1,000 showdowns against ${opp}: bestHand ${(evals * slow).toFixed(1)} ms, evaluate ${(evals * fast).toFixed(2)} ms`);
}
