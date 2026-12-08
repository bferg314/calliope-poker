// Checks the bet slip at a solo practice table, where sharp bots bet and raise:
//   1. on a phone (touch), opening the slip focuses no text field, so no
//      keyboard comes up; place-the-bet and cancel take Fold, Call and Raise's
//      places, with cancel where Raise was, so a double tap on Raise never bets;
//      the slip says the pot; − and + step a big blind; the keypad types an
//      amount and the bet placed is that amount
//   2. from a keyboard: a held raise key does nothing; R opens the slip on the
//      amount; arrows, Page Up, Home and End move it; digits type it (the
//      first replaces); Escape closes it and puts focus back on Raise; R, up,
//      up, R raises two big blinds over the minimum; Enter on cancel cancels
//   BASE=http://localhost:3000 OUT=./shots EXE=/path/to/chrome node e2e/bet-slip.mjs
import { chromium } from 'playwright';
import path from 'node:path';

const BASE = process.env.BASE ?? 'http://localhost:3000';
const OUT = process.env.OUT ?? '.';
const BB = 10; // a practice table's big blind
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

async function soloTable(viewport, touch) {
  const context = await browser.newContext({ viewport, isMobile: touch, hasTouch: touch, deviceScaleFactor: touch ? 2 : 1 });
  const page = await context.newPage();
  page.on('pageerror', (e) => { log('PAGEERROR', e.message); failures++; });
  await page.goto(BASE + '/');
  await page.getByRole('button', { name: 'Sit down' }).click();
  await page.getByRole('button', { name: 'Got it' }).click();
  await page.getByRole('button', { name: 'Solo', exact: true }).click();
  await page.waitForSelector('.table-screen');
  return { context, page };
}

async function endNight(page) {
  await page.locator('.menu-wrap > button').click();
  await page.locator('.menu').getByRole('button', { name: 'End the session' }).click();
  await page.locator('dialog').getByRole('button', { name: 'End the session' }).click();
}

const raiseButton = (page) => page.locator('.action-bar .btn-red[aria-expanded]:not([disabled])');
const amount = (page) => page.locator('.bet-panel .amount');
const now = async (page) => Number(await amount(page).getAttribute('aria-valuenow'));
const bound = async (page, which) => Number(await amount(page).getAttribute(`aria-value${which}`));
const fmt = (n) => n.toLocaleString('en-US');

/**
 * Play on until it is our turn with a bet slip to open (checking or calling
 * through turns where there is none), and return true; false if it never came.
 */
async function slipTurn(page, seconds = 90) {
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until) {
    if (await raiseButton(page).count()) {
      await page.waitForTimeout(1500); // let the "your turn" stamp go by
      if (await raiseButton(page).count()) return true;
    }
    const call = page.locator('.action-bar .btn-ink:not([disabled])');
    if (await call.count()) await call.click().catch(() => {});
    await page.waitForTimeout(250);
  }
  return false;
}

/** Our own bet on this street, as our seat shows it. */
const ownBet = (page) => page.evaluate(() => Number((document.querySelector('.own-seat .bet')?.textContent ?? '').replace(/[^0-9]/g, '') || 0));

async function placed(page, to) {
  try {
    await page.waitForFunction((n) => Number((document.querySelector('.own-seat .bet')?.textContent ?? '').replace(/[^0-9]/g, '')) === n, to, { timeout: 2500 });
    return true;
  } catch {
    return false;
  }
}

// ---- 1. a phone ----
{
  const { context, page } = await soloTable({ width: 390, height: 844 }, true);
  check('a turn with a bet slip came', await slipTurn(page));
  await raiseButton(page).tap();
  await page.locator('.bet-panel').waitFor();
  const focused = await page.evaluate(() => {
    const a = document.activeElement;
    const typing = (a instanceof HTMLInputElement && !['range', 'checkbox', 'radio', 'button'].includes(a.type)) || a instanceof HTMLTextAreaElement || !!a?.isContentEditable;
    return { role: a?.getAttribute('role'), typing };
  });
  check('opening the slip focuses no text field, so no keyboard comes up', !focused.typing && focused.role === 'spinbutton', JSON.stringify(focused));
  check('the slip has no text field at all', (await page.locator('.bet-panel input:not([type=range])').count()) === 0);
  check('the slip says the pot', /pot\s*[0-9]/i.test(await page.locator('.bet-panel .slip-pot').innerText().catch(() => '')));
  const bar = await page.evaluate(() => [...document.querySelectorAll('.action-bar .buttons button')].map((b) => b.className));
  check('place-the-bet and cancel take the bar, with no Fold or Call under them', bar.length === 2 && bar[0].includes('bet-confirm') && bar[1].includes('bet-cancel'), JSON.stringify(bar));
  const min = await bound(page, 'min');
  const max = await bound(page, 'max');
  await page.locator('.bet-panel .step-up').tap();
  check('+ steps a big blind', (await now(page)) === Math.min(max, min + BB), `${min} → ${await now(page)}`);
  await page.locator('.bet-panel .step-down').tap();
  check('− steps it back', (await now(page)) === min);
  await page.screenshot({ path: path.join(OUT, 'bet-slip-phone.png') });

  await amount(page).tap();
  check('tapping the amount opens the keypad', (await page.locator('.bet-panel .keypad').count()) === 1);
  const target = Math.min(max, min + 7 * BB);
  for (const d of String(target)) await page.locator('.bet-panel .keypad').getByRole('button', { name: d, exact: true }).tap();
  check('the keypad types the amount', (await now(page)) === target, `${await now(page)} for ${target}`);
  check('and the confirm button says it', (await page.locator('.bet-confirm').innerText()).replace(/\s+/g, ' ').toLowerCase().includes(fmt(target)));
  await page.screenshot({ path: path.join(OUT, 'bet-slip-phone-keypad.png') });
  await page.locator('.bet-panel .keypad-done').tap();
  check('Done puts the keypad away, back to the presets', (await page.locator('.bet-panel .keypad').count()) === 0 && (await page.locator('.bet-panel .presets').count()) === 1);
  await page.locator('.bet-confirm').tap();
  check('the bet placed is the amount typed', await placed(page, target), `bet ${await ownBet(page)}`);
  check('and the slip closed', (await page.locator('.bet-panel').count()) === 0);

  // Two quick taps on Raise, at one spot: the second lands on cancel.
  check('another turn with a bet slip came', await slipTurn(page));
  const before = await ownBet(page);
  const box = await raiseButton(page).boundingBox();
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.touchscreen.tap(at.x, at.y);
  await page.waitForTimeout(120);
  const opened = (await page.locator('.bet-panel').count()) === 1;
  await page.touchscreen.tap(at.x, at.y);
  await page.waitForTimeout(400);
  check('a double tap on Raise opens the slip and cancels it, and bets nothing', opened && (await page.locator('.bet-panel').count()) === 0 && (await ownBet(page)) === before && (await raiseButton(page).count()) === 1, `bet ${before} → ${await ownBet(page)}`);
  await endNight(page);
  await context.close();
}

// ---- 2. a keyboard ----
{
  const { context, page } = await soloTable({ width: 1280, height: 860 }, false);
  check('a turn with a bet slip came', await slipTurn(page));
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', repeat: true, bubbles: true, cancelable: true })));
  await page.waitForTimeout(300);
  check('a held raise key opens nothing', (await page.locator('.bet-panel').count()) === 0);

  await page.keyboard.press('r');
  await page.locator('.bet-panel').waitFor();
  check('R opens the slip on the amount', (await page.evaluate(() => document.activeElement?.getAttribute('role'))) === 'spinbutton');
  const min = await bound(page, 'min');
  const max = await bound(page, 'max');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  check('the arrows step a big blind', (await now(page)) === Math.min(max, min + 2 * BB));
  await page.keyboard.press('PageUp');
  check('Page Up steps ten', (await now(page)) === Math.min(max, min + 12 * BB));
  await page.keyboard.press('End');
  check('End is all in, or the most allowed', (await now(page)) === max);
  await page.keyboard.press('Home');
  check('Home is the minimum', (await now(page)) === min);

  const typed = Math.min(max, min + 3 * BB);
  for (const d of String(typed)) await page.keyboard.press(d);
  check('digits type the amount, the first replacing it', (await now(page)) === typed, `${await now(page)} for ${typed}`);
  await page.keyboard.press('Backspace');
  check('Backspace takes a digit off', (await amount(page).getAttribute('aria-invalid')) === 'true' || (await now(page)) === Math.floor(typed / 10));

  await page.keyboard.press('Escape');
  check('Escape closes the slip', (await page.locator('.bet-panel').count()) === 0);
  check('and puts focus back on Raise', await page.evaluate(() => document.activeElement?.matches('.action-bar .btn-red') ?? false));

  await page.keyboard.press('r');
  await page.locator('.bet-panel').waitFor();
  await page.locator('.bet-cancel').focus();
  const before = await ownBet(page);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  check('Enter on cancel cancels rather than bets', (await page.locator('.bet-panel').count()) === 0 && (await ownBet(page)) === before && (await raiseButton(page).count()) === 1);

  await page.keyboard.press('r');
  await page.locator('.bet-panel').waitFor();
  const min2 = await bound(page, 'min');
  const max2 = await bound(page, 'max');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await page.screenshot({ path: path.join(OUT, 'bet-slip-desktop.png') });
  await page.keyboard.press('r');
  const want = Math.min(max2, min2 + 2 * BB);
  check('R, up, up, R raises two big blinds over the minimum', await placed(page, want), `bet ${await ownBet(page)}, wanted ${want}`);
  await endNight(page);
  await context.close();
}

await browser.close();
log(failures ? `${failures} failure(s)` : 'all good');
process.exit(failures ? 1 : 0);
