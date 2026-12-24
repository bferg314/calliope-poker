// Dealer's choice without a mouse: the arrows go through the games (left and
// right in order, up and down between the rows) and Enter deals the one they
// are on; the wild cards list and an open menu keep their own arrows; then a
// controller's D-pad and A do the same. On a phone and a desktop.
//
// Needs the server running with WEB_DIST pointing at packages/web/dist (see README).
//   BASE=http://localhost:3000 OUT=./shots node e2e/choose-keys.mjs
// CHANNEL picks an installed browser; EXE gives a browser path outright.
import { chromium } from 'playwright';
import path from 'node:path';

const BASE = process.env.BASE ?? 'http://localhost:3000';
const OUT = process.env.OUT ?? '.';
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
let failures = 0;
const check = (ok, what) => { log(ok ? '  ok:' : '  FAIL:', what); if (!ok) failures++; };

const browser = await chromium.launch({
  channel: process.env.EXE ? undefined : process.env.CHANNEL || undefined,
  executablePath: process.env.EXE || undefined,
  headless: true,
});

async function run(viewport) {
  const tag = `${viewport.width}x${viewport.height}`;
  const say = (ok, what) => check(ok, `${tag} ${what}`);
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
  page.on('pageerror', (e) => say(false, `page error: ${e.message}`));
  const tap = async (button) => {
    await page.evaluate((i) => { window.__pad.buttons[i] = true; }, button);
    await page.waitForTimeout(70);
    await page.evaluate((i) => { window.__pad.buttons[i] = false; }, button);
    await page.waitForTimeout(90);
  };
  const at = () => page.evaluate(() => [...document.querySelectorAll('.choose-game:enabled')].indexOf(document.activeElement));
  const press = async (key) => { await page.keyboard.press(key); return at(); };
  const nameAt = () => page.evaluate(() => document.activeElement?.querySelector('.choose-name')?.textContent ?? '');

  await page.goto(BASE + '/');
  await page.getByRole('button', { name: 'Sit down' }).click();
  await page.getByRole('button', { name: 'Got it' }).click();
  await page.getByRole('button', { name: 'Open a table' }).click();
  await page.getByRole('button', { name: 'Open the table' }).click();
  await page.waitForSelector('.seat-grid');
  await page.getByRole('radio', { name: "Dealer's choice" }).check();
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await page.getByRole('button', { name: 'Save settings' }).click();
  await page.waitForTimeout(400);
  await page.getByRole('button', { name: 'sit here' }).first().click();
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: '+ bot' }).first().click();
  await page.getByRole('button', { name: 'calling station', exact: true }).click();
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: 'Deal the first hand' }).click();
  await page.waitForSelector('.table-area');

  /** Fold, or stand pat in a draw, until the deal comes round to us. Heads up it is every other hand. */
  const toChoose = async () => {
    const end = Date.now() + 60_000;
    while (Date.now() < end) {
      if (await page.locator('.choose-game:enabled').count()) return;
      const fold = page.locator('.action-bar button:enabled').filter({ hasText: /^Fold/ });
      if (await fold.count()) await fold.first().click({ timeout: 500 }).catch(() => {});
      await page.waitForTimeout(150);
    }
    throw new Error('the choice never came round');
  };
  /** The game on the strip, once one has been dealt. */
  const dealt = async (name) => {
    await page.waitForFunction((n) => !document.querySelector('.choose-panel') && document.querySelector('.strip-row')?.textContent?.includes(n), name, { timeout: 5000 }).catch(() => {});
    return (await page.locator('.strip-row').textContent())?.includes(name) ?? false;
  };

  log(`${tag}, from the keyboard`);
  await toChoose();
  const n = await page.locator('.choose-game:enabled').count();
  const across = await page.evaluate(() => getComputedStyle(document.querySelector('.choose-games')).gridTemplateColumns.split(' ').length);
  say((await press('ArrowDown')) === 0, 'down starts on the first game');
  say((await press('ArrowRight')) === 1, 'right goes to the next');
  say(await page.evaluate(() => document.activeElement.matches(':focus-visible') && getComputedStyle(document.activeElement).outlineStyle !== 'none'), 'and it is ringed');
  say((await press('ArrowDown')) === 1 + across, `down goes to the next row (${across} across)`);
  say((await press('ArrowUp')) === 1, 'up comes back');
  say((await press('ArrowLeft')) === 0 && (await press('ArrowLeft')) === 0, 'left goes back, and stops at the first');
  let i = 0;
  for (let k = 0; k < n + 1; k++) i = await press('ArrowRight');
  say(i === n - 1, `right reaches the last of ${n}, and stops`);
  say(await page.evaluate(() => {
    const p = document.querySelector('.choose-panel').getBoundingClientRect();
    const g = document.activeElement.getBoundingClientRect();
    return g.top >= p.top - 1 && g.bottom <= p.bottom + 1;
  }), 'and the panel scrolls to show it');
  await page.screenshot({ path: path.join(OUT, `choose-keys-${tag}.png`) });

  const wild = page.locator('.choose-panel select');
  const was = await wild.inputValue();
  await wild.focus();
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(100);
  say((await at()) === -1 && (await wild.inputValue()) !== was, 'the wild cards list keeps its own arrows');
  await wild.selectOption(was);
  await wild.evaluate((el) => el.blur());

  const menu = page.locator('.menu-wrap > button');
  await menu.click();
  say((await press('ArrowDown')) === -1, 'an open menu is left alone');
  await menu.click();

  await wild.evaluate(() => document.activeElement?.blur());
  await press('ArrowDown');
  await press('ArrowRight');
  const name = await nameAt();
  await page.keyboard.press('Enter');
  say(name !== '' && await dealt(name), `Enter deals ${name}`);

  log(`${tag}, with a controller`);
  await page.evaluate(() => window.dispatchEvent(new Event('gamepadconnected')));
  await toChoose();
  await page.locator('.choose-game:enabled').first().focus();
  await tap(15);
  say((await at()) === 1, 'the D-pad goes right to the next game');
  await tap(13);
  say((await at()) === 1 + across, 'and down to the next row');
  await tap(12);
  const padName = await nameAt();
  await tap(0);
  say(padName !== '' && await dealt(padName), `A deals ${padName}`);
  await ctx.close();
}

await Promise.all([run({ width: 390, height: 844 }), run({ width: 1280, height: 800 })]).catch((e) => { log('FAIL', e.message); failures++; });
await browser.close();
log(failures ? `${failures} failed` : 'passed');
process.exit(failures ? 1 : 0);
