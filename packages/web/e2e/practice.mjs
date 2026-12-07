// Checks the two practice entries on the landing page, solo and trainer:
//   1. "Play solo" is one click into a dealing hold'em table against five bots,
//      with nothing to share (no invite, no join link on the code)
//   2. a double click lands on one table, not two
//   3. someone else opening the table's address is told there is no such table,
//      and cannot read its hands or report either
//   4. "Trainer" is one click into a trainer table, also on a server where only
//      hosts may open friends' tables (run with a HOST_KEY server for that)
//   BASE=http://localhost:3000 OUT=./shots EXE=/path/to/chrome node e2e/practice.mjs
import { chromium } from 'playwright';
import path from 'node:path';

const BASE = process.env.BASE ?? 'http://localhost:3000';
const OUT = process.env.OUT ?? '.';
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
let failures = 0;
const check = (label, ok, detail = '') => {
  log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

const browser = await chromium.launch({
  channel: process.env.CHANNEL || undefined,
  executablePath: process.env.EXE || undefined,
  headless: true,
});

async function newPlayer(viewport = { width: 1280, height: 860 }) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  page.on('pageerror', (e) => { log('PAGEERROR', e.message); failures++; });
  await page.goto(BASE + '/');
  await page.getByRole('button', { name: 'Sit down' }).click();
  await page.waitForSelector('.ticket');
  await page.getByRole('button', { name: 'Got it' }).click();
  await page.getByRole('button', { name: 'Play solo' }).waitFor();
  return { context, page };
}

const codeOf = (page) => page.url().split('/r/')[1];

// ---- 1. play solo ----
const { page } = await newPlayer();
check('the landing page offers Play solo and Trainer', (await page.getByRole('button', { name: 'Trainer', exact: true }).count()) === 1);
await page.screenshot({ path: path.join(OUT, 'practice-landing.png') });
await page.getByRole('button', { name: 'Play solo' }).click();
await page.waitForSelector('.table-screen');
const solo = codeOf(page);
log('solo table', solo);
check('it goes straight to the table, with five bots', (await page.locator('.seat').count()) === 5);
check('the top bar says solo, not a code to share', (await page.locator('.room-code').innerText()).toLowerCase() === 'solo'
  && (await page.locator('.room-code-button').count()) === 0);
await page.locator('.menu-wrap > button').click();
check('the menu has no invite', (await page.getByRole('button', { name: 'Invite someone' }).count()) === 0);
await page.locator('.menu-wrap > button').click();
await page.waitForFunction(() => document.querySelectorAll('.own-seat .cards .card-pick').length === 2, null, { timeout: 20_000 });
check('a hand is dealt without anyone pressing deal', true);
await page.screenshot({ path: path.join(OUT, 'practice-solo.png') });

// ---- 2. a double click ----
{
  const { context, page: p2 } = await newPlayer();
  await p2.getByRole('button', { name: 'Play solo' }).dblclick();
  await p2.waitForSelector('.table-screen');
  const rooms = await p2.evaluate(async () => (await (await fetch('/api/me/rooms')).json()).rooms);
  check('a double click opens one table', rooms.length === 1, `${rooms.length} open`);
  await context.close();
}

// ---- 3. nobody else gets in ----
{
  const { context, page: stranger } = await newPlayer();
  await stranger.goto(`${BASE}/r/${solo}`);
  await stranger.getByRole('heading', { name: 'No table here' }).waitFor({ timeout: 10_000 });
  check('someone else at the address is told there is no table', true);
  const status = await stranger.evaluate(async (code) => {
    const get = async (p) => (await fetch(p)).status;
    const hands = await (await fetch(`/api/rooms/${code}/hands`)).json();
    return { info: await get(`/api/rooms/${code}`), hand: await get(`/api/rooms/${code}/hands/1`), report: await get(`/api/rooms/${code}/report`), hands: hands.length };
  }, solo);
  check('nor can they read its hands or report', status.info === 404 && status.hand === 404 && status.report === 404 && status.hands === 0, JSON.stringify(status));
  await context.close();
}

// ---- 4. trainer ----
await page.goto(BASE + '/');
await page.getByRole('button', { name: 'Trainer', exact: true }).click();
await page.waitForSelector('.table-screen');
log('trainer table', codeOf(page));
check('Trainer goes straight to a table, with five bots', (await page.locator('.seat').count()) === 5);
check('the top bar says trainer', (await page.locator('.room-code').innerText()).toLowerCase() === 'trainer');

await browser.close();
log(failures ? `${failures} failure(s)` : 'all good');
process.exit(failures ? 1 : 0);
