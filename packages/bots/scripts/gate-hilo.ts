/**
 * The bar the hi-lo rules must clear before they ship: in each split-pot game,
 * heads-up and six-handed, every classic personality must beat a copy of
 * itself that knows only the high hand, with its 95% interval above zero, no
 * errors, no illegal decisions, and 99 decisions in 100 inside 25 ms. The
 * high-only copies are registered here, so no table can seat one.
 *
 *   npm run gate:hilo --workspace @calliope/bots -- [--games omaha8,stud8] [--styles tight,...] [--seats 2,6] [--deals n] [--seed n]
 *     [--scoop x] [--bareLow x] [--early x] [--late x]
 *
 * The last four change the rules' numbers, for tuning. Tune on another seed
 * than the one the gate runs on (1).
 */
import { performance } from 'node:perf_hooks';
import { BOT_PERSONALITIES, type BotPersonality } from '@calliope/shared';
import { decideAction, getBot, HI_LO, oneWinnerStrength, registerBot, runMatch } from '../src/index.js';

const P99_MS = 25;
const a = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) a.set(process.argv[i]!.replace(/^--/, ''), process.argv[i + 1] ?? '');
for (const k of ['scoop', 'bareLow', 'early', 'late'] as const) if (a.has(k)) for (const g of ['omaha8', 'stud8'] as const) HI_LO[g][k] = Number(a.get(k));
const games = (a.get('games') ?? 'omaha8,stud8').split(',');
const styles = (a.get('styles') ?? BOT_PERSONALITIES.join(',')).split(',') as BotPersonality[];
const tables = (a.get('seats') ?? '2,6').split(',').map(Number);
const deals = Number(a.get('deals') ?? 4000);
const seed = Number(a.get('seed') ?? 1);

for (const p of styles) registerBot({ ...getBot(`classic:${p}`), id: `high-only:${p}`, decide: (input, rng) => decideAction(input, p, rng, (table, seat) => ({ strength: oneWinnerStrength(table, seat) })) });

const fmt = (x: number): string => (x >= 0 ? '+' : '') + x.toFixed(1);
let failed = 0;
for (const game of games) {
  for (const seats of tables) {
    for (const p of styles) {
      const started = performance.now();
      const id = `classic:${p}`;
      const r = runMatch({ bots: [id, `high-only:${p}`], variants: [game], betting: 'variant-default', deals, seats, stackBB: 100, seed, now: () => performance.now() });
      const s = r.standings.find((x) => x.id === id)!;
      const b = r.bots.find((x) => x.id === id)!;
      const lo = s.bbPer100 - s.ci95;
      const why = [lo <= 0 && 'interval reaches zero', b.errors && `${b.errors} errors`, b.illegal && `${b.illegal} illegal`, b.p99Ms > P99_MS && 'p99 over budget'].filter(Boolean);
      if (why.length) failed++;
      console.log(`${game} ${seats === 2 ? 'HU   ' : `${seats}-max`} ${id.padEnd(19)} ${fmt(s.bbPer100).padStart(6)} [${fmt(lo)}, ${fmt(s.bbPer100 + s.ci95)}]`.padEnd(62)
        + ` median ${b.medianMs.toFixed(2)} ms, p99 ${b.p99Ms.toFixed(2)} ms  ${why.length ? `FAIL: ${why.join(', ')}` : 'pass'}  (${((performance.now() - started) / 1000).toFixed(0)} s)`);
    }
  }
}
console.log(failed ? `${failed} line(s) failed.` : 'Every line passed.');
process.exit(failed ? 1 : 0);
