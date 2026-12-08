// Runs the layout audit (layout-audit.mjs) in SHARDS parallel parts against one
// server, then merges what they found into one summary, in the full grid's order.
// Each part writes its screenshots and log to OUT/shard-N; the merged failures
// go to OUT/layout-audit.json. Exits 1 if any part found a problem or did not
// finish. VARIANTS, COUNTS, VIEWPORTS, BASE, EXE and CHANNEL pass through.
//
// Use a throwaway server in test mode (CALLIOPE_TEST_MODE=1, HOST=127.0.0.1;
// see AGENTS.md), keyless, so parallel parts are not refused new names.
//   BASE=http://localhost:3100 OUT=./shots SHARDS=3 node e2e/layout-shards.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(process.env.OUT ?? './layout-shots');
// One Chromium and its share of the server per part: leave a core to the server.
const SHARDS = Math.max(1, Number(process.env.SHARDS) || Math.max(1, os.cpus().length - 1));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const started = Date.now();
log(`layout audit in ${SHARDS} parts`);
const parts = Array.from({ length: SHARDS }, (_, k) => {
  const dir = path.join(OUT, `shard-${k}`);
  // A part that dies must not leave an older run's results to be merged.
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const logFile = fs.openSync(path.join(dir, 'audit.log'), 'w');
  const child = spawn(process.execPath, [path.join(here, 'layout-audit.mjs')], {
    env: { ...process.env, SHARDS: String(SHARDS), SHARD: String(k), OUT: dir },
    stdio: ['ignore', logFile, logFile],
  });
  return new Promise((resolve) => child.on('exit', (code) => {
    fs.closeSync(logFile);
    log(`part ${k + 1} finished (exit ${code}) after ${Math.round((Date.now() - started) / 1000)}s`);
    resolve({ k, code, dir });
  }));
});
const done = await Promise.all(parts);

// Merge, in the order a single run would have found things: pages first, then
// the games in the grid's order.
const failures = [];
for (const { k, code, dir } of done) {
  const file = path.join(dir, 'layout-audit.json');
  if (!fs.existsSync(file)) {
    failures.push(`part ${k + 1}: did not finish (exit ${code}); see ${path.join(dir, 'audit.log')}`);
    continue;
  }
  failures.push(...JSON.parse(fs.readFileSync(file, 'utf8')));
}
const VARIANTS = (process.env.VARIANTS ?? 'holdem,omaha,pineapple,atomic,cincinnati,stud5,stud7,razz,draw5,draw27,badugi,three,draw3,bluff').split(',');
const COUNTS = (process.env.COUNTS ?? '3,6,8').split(',').map(Number);
const order = (f) => {
  const m = /^(\w+) ×(\d+)/.exec(f);
  if (!m) return -1;
  return VARIANTS.indexOf(m[1]) * COUNTS.length + COUNTS.indexOf(Number(m[2]));
};
failures.sort((a, b) => order(a) - order(b));
fs.writeFileSync(path.join(OUT, 'layout-audit.json'), JSON.stringify(failures, null, 2));

const byProblem = new Map();
for (const f of failures) {
  const [where, ...rest] = f.split(': ');
  const what = rest.join(': ');
  if (!byProblem.has(what)) byProblem.set(what, []);
  byProblem.get(what).push(where);
}
const took = Math.round((Date.now() - started) / 1000);
if (failures.length === 0) {
  log(`layout audit passed, in ${Math.floor(took / 60)}m${took % 60}s`);
} else {
  log(`${failures.length} problems (${byProblem.size} distinct), in ${Math.floor(took / 60)}m${took % 60}s:`);
  for (const [what, wheres] of [...byProblem].sort((a, b) => b[1].length - a[1].length)) {
    console.log(`  ${what}  ×${wheres.length}  e.g. ${wheres.slice(0, 3).join('; ')}`);
  }
  process.exitCode = 1;
}
