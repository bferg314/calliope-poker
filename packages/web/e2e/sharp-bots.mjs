// Checks seating sharp, the stronger hold'em bot, from the lobby:
//   1. the bot menu offers sharp at a no-limit hold'em table, and the seat says so
//   2. a settings change that stops suiting sharp turns it classic, with a notice
//   3. the menu stops offering sharp at that table, and offers it again when it suits
//   4. a table with a sharp bot deals and plays hands
//   BASE=http://localhost:3000 OUT=./shots EXE=/path/to/chrome node e2e/sharp-bots.mjs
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
const page = await (await browser.newContext({ viewport: { width: 1000, height: 900 } })).newPage();
page.on('pageerror', (e) => { log('PAGEERROR', e.message); failures++; });

await page.goto(BASE + '/');
await page.getByRole('button', { name: 'Sit down' }).click();
await page.waitForSelector('.ticket');
await page.getByRole('button', { name: 'Got it' }).click();
await page.getByRole('button', { name: 'Deal a new table' }).click();
await page.getByRole('button', { name: 'Open the table' }).click();
await page.waitForSelector('.seat-grid');
log('room', page.url().split('/r/')[1]);

const openMenu = async () => {
  await page.getByRole('button', { name: '+ bot' }).first().click();
  await page.waitForSelector('.seat-grid .menu');
};
const sharpOffered = async () => (await page.locator('.seat-grid .menu').getByRole('button', { name: /^sharp, / }).count()) === 4;
const save = async () => {
  await page.getByRole('button', { name: 'Save settings' }).click();
  await page.waitForTimeout(600);
};

// ---- 1. seating sharp ----
await openMenu();
check('the menu offers sharp in all four styles at no-limit hold\'em', await sharpOffered());
await page.screenshot({ path: path.join(OUT, 'sharp-menu.png') });
await page.getByRole('button', { name: 'sharp, tight', exact: true }).click();
await page.waitForTimeout(400);
check('the seat says it is a sharp bot', (await page.locator('.seat-slot').getByText('sharp bot', { exact: true }).count()) === 1);
await openMenu();
await page.getByRole('button', { name: 'calling station', exact: true }).click();
await page.waitForTimeout(400);
check('a classic bot is still just a bot', (await page.locator('.seat-slot').getByText('bot', { exact: true }).count()) === 1);

// ---- 2. a change that stops suiting sharp ----
await page.getByLabel('betting').selectOption('pot-limit');
await save();
const toast = page.locator('.toast');
check('the table is told sharp plays as classic now', (await toast.count()) === 1 && /plays as a classic bot now/.test(await toast.innerText()),
  (await toast.count()) ? await toast.innerText() : 'no toast');
await page.screenshot({ path: path.join(OUT, 'sharp-to-classic.png') });
check('and the seat is a classic bot', (await page.locator('.seat-slot').getByText('sharp bot', { exact: true }).count()) === 0
  && (await page.locator('.seat-slot').getByText('bot', { exact: true }).count()) === 2);

// ---- 3. the menu follows the table ----
await openMenu();
check('pot limit offers no sharp', !(await sharpOffered()) && (await page.locator('.seat-grid .menu').getByRole('button', { name: 'tight', exact: true }).count()) === 1);
await page.getByRole('button', { name: '+ bot' }).first().click();
await page.getByLabel('betting').selectOption('fixed-limit');
await save();
await openMenu();
check('fixed limit offers sharp again', await sharpOffered());
await page.getByRole('button', { name: 'sharp, aggressive', exact: true }).click();
await page.waitForTimeout(400);

// ---- 4. it plays ----
await page.getByRole('button', { name: 'Deal the first hand' }).click();
await page.waitForSelector('.table-area');
const seconds = Number(process.env.SECONDS ?? 25);
await page.waitForTimeout(seconds * 1000);
const hands = await page.evaluate(async (c) => (await (await fetch(`/api/rooms/${c}/hands`)).json()), page.url().split('/r/')[1]).catch(() => null);
const count = Array.isArray(hands?.hands) ? hands.hands.length : Array.isArray(hands) ? hands.length : -1;
check('hands are dealt and settle with sharp at the table', count >= 1, `${count} hands in ${seconds} s`);
await page.screenshot({ path: path.join(OUT, 'sharp-playing.png') });

await browser.close();
log(failures ? `${failures} failure(s)` : 'all ok');
process.exit(failures ? 1 : 0);
