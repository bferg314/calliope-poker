/**
 * The gate a sharp preset must clear before it ships: against each classic
 * personality, heads-up and six-handed (one sharp, five of the classic), at
 * no-limit and fixed limit, its 95% interval in big blinds per 100 hands must
 * sit above zero, with no errors, no illegal decisions, no decision handed to
 * a fallback, and decision times inside SHARP_BUDGET_MS. Exits non-zero if
 * any line fails.
 *
 *   npm run gate --workspace @calliope/bots -- [--presets tight,...] [--deals n] [--seed n] [--stack n]
 *     [--betting no-limit,fixed-limit] [--seats 2,6] [--classics tight,...]
 *
 * Narrowing it is for tuning; the gate itself is every line.
 */
import { performance } from 'node:perf_hooks';
import type { BettingStructure } from '@calliope/engine';
import { BOT_PERSONALITIES } from '@calliope/shared';
import { runMatch, SHARP_BUDGET_MS, type MatchResult } from '../src/index.js';

function args(argv: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) out.set(argv[i]!.replace(/^--/, ''), argv[i + 1] ?? '');
  return out;
}

const a = args(process.argv.slice(2));
const presets = (a.get('presets') ?? BOT_PERSONALITIES.join(',')).split(',');
const deals = Number(a.get('deals') ?? 4000);
const seed = Number(a.get('seed') ?? 1);
const stackBB = Number(a.get('stack') ?? 100);
const classics = (a.get('classics') ?? BOT_PERSONALITIES.join(',')).split(',');
const seatsList = (a.get('seats') ?? '2,6').split(',').map(Number);
const bettings = (a.get('betting') ?? 'no-limit,fixed-limit').split(',') as BettingStructure[];

const fmt = (x: number): string => (x >= 0 ? '+' : '') + x.toFixed(1);
let failed = 0;
const times: number[] = [];
let worst = 0;
console.log(`Gate: ${deals} duplicate deals a line, seed ${seed}, ${stackBB} big blinds, budget p99 ${SHARP_BUDGET_MS.p99} ms and worst ${SHARP_BUDGET_MS.max} ms.`);
console.log('');
console.log('preset            betting      table  vs                  hands   bb/100   95% interval      median  p99    worst  result');
for (const preset of presets) {
  const id = `sharp:${preset}`;
  for (const betting of bettings) {
    for (const seats of seatsList) {
      for (const classic of classics) {
        const other = `classic:${classic}`;
        const started = performance.now();
        const r: MatchResult = runMatch({
          bots: seats === 2 ? [id, other] : [id, ...Array(seats - 1).fill(other)],
          variants: ['holdem'], betting, deals, seats, stackBB, seed, now: () => performance.now(),
        });
        const s = r.standings.find((x) => x.id === id)!;
        const b = r.bots.find((x) => x.id === id)!;
        const total = b.decisions.bet + b.decisions.draw + b.decisions.choose;
        const native = b.native.bet + b.native.draw + b.native.choose;
        const lo = s.bbPer100 - s.ci95;
        const why: string[] = [];
        if (lo <= 0) why.push('interval reaches zero');
        if (b.errors) why.push(`${b.errors} errors`);
        if (b.illegal) why.push(`${b.illegal} illegal`);
        if (native !== total) why.push(`${total - native} by fallback`);
        if (b.p99Ms > SHARP_BUDGET_MS.p99) why.push('p99 over budget');
        if (b.maxMs > SHARP_BUDGET_MS.max) why.push('worst over budget');
        if (why.length) failed++;
        times.push(b.medianMs);
        worst = Math.max(worst, b.maxMs);
        console.log(`${id.padEnd(17)} ${betting.padEnd(12)} ${(seats === 2 ? 'HU' : `${seats}-max`).padEnd(6)} ${other.padEnd(19)} ${String(s.hands).padStart(6)} ${fmt(s.bbPer100).padStart(8)}   [${fmt(lo)}, ${fmt(s.bbPer100 + s.ci95)}]`.padEnd(103)
          + ` ${b.medianMs.toFixed(2).padStart(5)} ${b.p99Ms.toFixed(2).padStart(6)} ${b.maxMs.toFixed(1).padStart(6)}  ${why.length ? `FAIL: ${why.join(', ')}` : 'pass'}  (${((performance.now() - started) / 1000).toFixed(0)} s)`);
      }
    }
  }
}
console.log('');
console.log(failed ? `${failed} line(s) failed.` : 'Every line passed.');
process.exit(failed ? 1 : 0);
