/**
 * Play bots against each other on the real engine and report how they did.
 *
 *   npm run harness --workspace @calliope/bots -- [options]
 *
 *   --bots a,b,...      bot ids (default: the four classic personalities)
 *   --games g,...       games to deal in turn, or "all" (default: holdem)
 *   --dealers-choice    let the button's bot pick from --games each hand
 *   --betting b         no-limit, pot-limit, fixed-limit or variant-default (default: no-limit)
 *   --wild w            none, jokers, deuces, one-eyed-jacks or rank:N (default: none)
 *   --deals n           duplicate deals per table size (default: 1000)
 *   --seats n,...       table sizes; 2 is heads-up, more is multiway (default: 2,6)
 *   --stack n           starting stack in big blinds, restored every hand (default: 100)
 *   --seed n            (default: 1)
 *   --json              print the results as JSON
 */
import { performance } from 'node:perf_hooks';
import { listVariants, type BettingStructure, type Wild } from '@calliope/engine';
import { BOT_PERSONALITIES } from '@calliope/shared';
import { classicId, runMatch, type MatchResult } from '../src/index.js';

function args(argv: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) throw new Error(`Unexpected argument ${a}`);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out.set(a.slice(2), 'true');
    else { out.set(a.slice(2), next); i++; }
  }
  return out;
}

function parseWild(w: string): Wild {
  if (w.startsWith('rank:')) return { kind: 'rank', rank: Number(w.slice(5)) };
  if (w === 'none' || w === 'jokers' || w === 'deuces' || w === 'one-eyed-jacks') return { kind: w };
  throw new Error(`Unknown wild: ${w}`);
}

const fmt = (x: number, d = 1): string => (x >= 0 ? ' ' : '') + x.toFixed(d);

function report(r: MatchResult): string {
  const lines = [`== ${r.mode}, ${r.seats} seats: ${r.deals} deals, ${r.hands} hands`, r.rules, ''];
  lines.push(r.mode === 'heads-up' ? 'bot                  vs                    hands   bb/100      95% CI' : 'bot                  hands   bb/100      95% CI');
  for (const s of r.standings) {
    const tag = s.versus ? `${s.id.padEnd(20)} ${s.versus.padEnd(20)}` : s.id.padEnd(20);
    const lo = s.bbPer100 - s.ci95;
    const hi = s.bbPer100 + s.ci95;
    const verdict = lo > 0 ? 'ahead' : hi < 0 ? 'behind' : 'level';
    lines.push(`${tag} ${String(s.hands).padStart(5)} ${fmt(s.bbPer100).padStart(7)}  [${fmt(lo)}, ${fmt(hi)}]  ${verdict}`);
  }
  lines.push('', 'bot                  decisions (bet/draw/choose)  fallback  errors  illegal  median ms  p99 ms  max ms');
  for (const b of r.bots) {
    const total = b.decisions.bet + b.decisions.draw + b.decisions.choose;
    const native = b.native.bet + b.native.draw + b.native.choose;
    lines.push(`${b.id.padEnd(20)} ${`${b.decisions.bet}/${b.decisions.draw}/${b.decisions.choose}`.padEnd(28)} ${String(total - native).padStart(8)} `
      + `${String(b.errors).padStart(7)} ${String(b.illegal).padStart(8)} ${b.medianMs.toFixed(3).padStart(10)} ${b.p99Ms.toFixed(3).padStart(7)} ${b.maxMs.toFixed(2).padStart(7)}`);
  }
  return lines.join('\n');
}

const a = args(process.argv.slice(2));
const games = (a.get('games') ?? 'holdem') === 'all' ? listVariants().map((v) => v.id) : (a.get('games') ?? 'holdem').split(',');
const bots = a.get('bots')?.split(',') ?? BOT_PERSONALITIES.map(classicId);
const results: MatchResult[] = [];
for (const seats of (a.get('seats') ?? '2,6').split(',').map(Number)) {
  const started = performance.now();
  const r = runMatch({
    bots,
    variants: games,
    ...(a.has('dealers-choice') ? { dealersChoice: games } : {}),
    betting: (a.get('betting') ?? 'no-limit') as BettingStructure | 'variant-default',
    wild: parseWild(a.get('wild') ?? 'none'),
    deals: Number(a.get('deals') ?? 1000),
    seats,
    stackBB: Number(a.get('stack') ?? 100),
    seed: Number(a.get('seed') ?? 1),
    now: () => performance.now(),
  });
  results.push(r);
  if (!a.has('json')) console.log(`${report(r)}\n(${((performance.now() - started) / 1000).toFixed(1)} s)\n`);
}
if (a.has('json')) console.log(JSON.stringify(results, null, 2));
