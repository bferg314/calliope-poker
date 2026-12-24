// The host sends one chosen bot away in the middle of a hand, from the table
// menu: by mouse on a desktop and by controller on a phone. The others stay,
// the hand plays on, and "Never mind" removes nobody.
//
// Needs the server running with WEB_DIST pointing at packages/web/dist (see README).
//   BASE=http://localhost:3000 OUT=./shots node e2e/remove-bot.mjs
// CHANNEL picks an installed browser; EXE gives a browser path outright.
import { chromium } from 'playwright';
import path from 'node:path';

const BASE = process.env.BASE ?? 'http://localhost:3000';
const OUT = process.env.OUT ?? '.';
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
let failures = 0;

const browser = await chromium.launch({
  channel: process.env.EXE ? undefined : process.env.CHANNEL || undefined,
  executablePath: process.env.EXE || undefined,
  headless: true,
});

async function run(viewport, withPad) {
  const tag = `${viewport.width}x${viewport.height}`;
  const check = (ok, what) => { log(ok ? '  ok:' : '  FAIL:', tag, what); if (!ok) failures++; };
  const ctx = await browser.newContext({ viewport });
  await ctx.addInitScript(() => {
    const pad = { buttons: Array(17).fill(false) };
    window.__pad = pad;
    navigator.getGamepads = () => [{
      index: 0, id: 'Fake pad', connected: true, mapping: 'standard', timestamp: performance.now(),
      buttons: pad.buttons.map((p) => ({ pressed: p, touched: p, value: p ? 1 : 0 })), axes: [0, 0, 0, 0],
    }];
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => check(false, `page error: ${e.message}`));
  const tap = async (button) => {
    await page.evaluate((i) => { window.__pad.buttons[i] = true; }, button);
    await page.waitForTimeout(70);
    await page.evaluate((i) => { window.__pad.buttons[i] = false; }, button);
    await page.waitForTimeout(90);
  };
  const [A, START, UP, DOWN] = [0, 9, 12, 13];
  /** Press a button by its name: a click, or the D-pad down to it and A. */
  const choose = async (name) => {
    if (!withPad) { await page.getByRole('button', { name, exact: true }).click(); return; }
    for (let i = 0; i < 40; i++) {
      if ((await page.evaluate(() => document.activeElement?.textContent)) === name) { await tap(A); return; }
      await tap(DOWN);
    }
    throw new Error(`the D-pad never reached ${name}`);
  };
  const openMenu = async () => { if (withPad) await tap(START); else await page.locator('.menu-wrap > button').click(); };
  const bots = () => page.locator('.seat .name > span:first-child').allTextContents();

  await page.goto(BASE + '/');
  await page.getByRole('button', { name: 'Sit down' }).click();
  await page.getByRole('button', { name: 'Got it' }).click();
  await page.getByRole('button', { name: 'Open a table' }).click();
  await page.getByRole('button', { name: 'Open the table' }).click();
  await page.waitForSelector('.seat-grid');
  await page.getByRole('button', { name: 'sit here' }).first().click();
  await page.waitForTimeout(300);
  for (let i = 0; i < 3; i++) {
    await page.getByRole('button', { name: '+ bot' }).first().click();
    await page.getByRole('button', { name: 'calling station', exact: true }).click();
    await page.waitForTimeout(250);
  }
  await page.getByRole('button', { name: 'Deal the first hand' }).click();
  // Our turn holds the hand still.
  await page.locator('.action-bar .btn-ink:not([disabled])').first().waitFor({ timeout: 30_000 });
  if (withPad) await page.evaluate(() => window.dispatchEvent(new Event('gamepadconnected')));

  const before = await bots();
  // One still in the hand, unless it is the last: with it gone the pot would be ours and the hand over.
  const live = await page.locator('.seat .seat-card:not(.folded) .name > span:first-child').allTextContents();
  const gone = live.length > 1 ? live.at(-1) : before.find((b) => !live.includes(b));
  log(`   ${tag} still in: ${live.join(', ')}; ${gone} is to go`);
  check(before.length === 3, `three bots are seated: ${before.join(', ')}`);

  await openMenu();
  await choose('Remove a bot');
  const listed = await page.locator('.menu-bots .btn').allTextContents();
  check((await page.evaluate(() => document.activeElement?.textContent)) === listed[0], 'and is on the first of them');
  check(listed.length === 3 && before.every((b) => listed.includes(b)), 'the menu lists each bot');
  await page.locator('.menu-bots').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(OUT, `remove-bot-menu-${tag}.png`) });
  await choose(gone);
  await page.waitForSelector('dialog[open]');
  check((await page.locator('dialog[open]').textContent()).includes('stays in the pot'), 'the dialog says what happens to a hand in play');
  await page.screenshot({ path: path.join(OUT, `remove-bot-dialog-${tag}.png`) });
  await choose('Never mind');
  await page.waitForTimeout(300);
  check((await bots()).length === 3, '"Never mind" removes nobody');

  await openMenu();
  await choose('Remove a bot');
  await choose(gone);
  await page.waitForSelector('dialog[open]');
  if (withPad) { await tap(UP); await tap(A); } else await choose('Remove');
  await page.waitForFunction(() => document.querySelectorAll('.seat').length === 2, null, { timeout: 5000 }).catch(() => {});
  const after = await bots();
  check(after.length === 2 && !after.includes(gone), `only ${gone} has gone`);
  check(await page.locator('.action-bar .btn-ink:not([disabled])').count() > 0, 'and it is still our turn in the same hand');
  await page.screenshot({ path: path.join(OUT, `remove-bot-after-${tag}.png`) });

  // Fold, and the hand finishes and the next is dealt to the three left. The
  // counter already reads 2 while hand 1 settles, so look for new cards of ours too.
  await page.locator('.action-bar button:enabled').filter({ hasText: /^Fold/ }).first().click();
  const next = await page.waitForFunction(() => document.querySelector('.hand-count')?.textContent?.trim() === 'hand 2'
    && document.querySelectorAll('.own-seat .cards .card').length === 2, null, { timeout: 60_000 }).then(() => true, () => false);
  check(next && (await bots()).length === 2, 'the hand finishes and the next one is dealt');
  await ctx.close();
}

await Promise.all([run({ width: 1280, height: 800 }, false), run({ width: 390, height: 844 }, true)]).catch((e) => { log('FAIL', e.message); failures++; });
await browser.close();
log(failures ? `${failures} failed` : 'passed');
process.exit(failures ? 1 : 0);
