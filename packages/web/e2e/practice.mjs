// Checks the two practice entries on the landing page, solo and trainer:
//   1. "Solo" is one click into a dealing hold'em table against five bots,
//      with nothing to share (no invite, no join link on the code)
//   2. a double click lands on one table, not two
//   3. someone else opening the table's address is told there is no such table,
//      and cannot read its hands or report either
//   4. "Trainer" is one click into a trainer table, also on a server where only
//      hosts may open friends' tables (run with a HOST_KEY server for that)
//   4b. at a trainer table, a folded hand log can be brought back whether
//      the coach is open or not
//   5. the trainer's coach: a panel under the game strip with advice at your
//      turn, folded away and back, and the review after a hand; set to advise
//      after you act, it gives nothing away at your turn and shows sharp's
//      answer beside yours once you have acted
//   6. on a phone (360x640), "Custom Solo" opens the picker in place, with no
//      sideways scroll; a game tile deals that game at the chosen length (the
//      request carries one of the listed lengths), the top bar counts the
//      hands, Solo deals the same next time, and with the cap lowered through
//      the host's settings command the session plays to its report
//   BASE=http://localhost:3000 OUT=./shots EXE=/path/to/chrome node e2e/practice.mjs
import { chromium } from 'playwright';
import path from 'node:path';

const BASE = process.env.BASE ?? 'http://localhost:3000';
const OUT = process.env.OUT ?? '.';
const SECONDS = Number(process.env.SECONDS ?? 90);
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
  await page.getByRole('button', { name: 'Solo', exact: true }).waitFor();
  return { context, page };
}

const codeOf = (page) => page.url().split('/r/')[1];

/** End the practice table this page is at, so repeated runs do not fill the practice quota. */
async function endNight(page) {
  await page.locator('.menu-wrap > button').click();
  await page.locator('.menu').getByRole('button', { name: 'End the session' }).click();
  await page.locator('dialog').getByRole('button', { name: 'End the session' }).click();
}

// ---- 1. play solo ----
const { page } = await newPlayer();
check('the landing page offers Solo and Trainer', (await page.getByRole('button', { name: 'Trainer', exact: true }).count()) === 1);
{
  // Each named by its title alone, with the line about its game as the description.
  const described = await page.evaluate(() => [...document.querySelectorAll('.play-alone-btn')].map((b) => {
    const line = document.getElementById(b.getAttribute('aria-describedby') ?? '')?.textContent ?? '';
    const name = document.getElementById(b.getAttribute('aria-labelledby') ?? '')?.textContent ?? '';
    return `${name}: ${line}`;
  }));
  check('each says what it deals', described.join(' | ') === "Solo: Hold'em against five bots. | Trainer: Hold'em, with notes on every decision.", described.join(' | '));
}
await page.screenshot({ path: path.join(OUT, 'practice-landing.png') });
await page.getByRole('button', { name: 'Solo', exact: true }).click();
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
check('there is no coach at a solo table', (await page.locator('.coach').count()) === 0);
await page.screenshot({ path: path.join(OUT, 'practice-solo.png') });

// ---- 2. a double click ----
{
  const { context, page: p2 } = await newPlayer();
  await p2.getByRole('button', { name: 'Solo', exact: true }).dblclick();
  await p2.waitForSelector('.table-screen');
  const rooms = await p2.evaluate(async () => (await (await fetch('/api/me/rooms')).json()).rooms);
  check('a double click opens one table', rooms.length === 1, `${rooms.length} open`);
  await endNight(p2);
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
await page.goto(`${BASE}/r/${solo}`);
await page.waitForSelector('.table-screen');
await endNight(page);
await page.goto(BASE + '/');
await page.getByRole('button', { name: 'Trainer', exact: true }).click();
await page.waitForSelector('.table-screen');
log('trainer table', codeOf(page));
check('Trainer goes straight to a table, with five bots', (await page.locator('.seat').count()) === 5);
check('the top bar says trainer', (await page.locator('.room-code').innerText()).toLowerCase() === 'trainer');

// ---- 4b. the hand log beside the coach ----
// At a trainer table the head is two rows, the strip and the coach's line. The
// button that brings a folded log back once sat across the two, half under the
// coach's line, and could not be pressed while the coach was open: the coach was
// left alone in the rail with no way back to the log.
await page.locator('.coach-line .label').waitFor({ timeout: 10_000 });
{
  const coachIs = async (open) => {
    if ((await page.locator('.coach').getAttribute('data-open')) !== String(open)) await page.locator('.coach-toggle').click();
  };
  /** Whether the log's button is wholly inside the strip's row and on top at its middle. */
  const logButtonClear = () => page.evaluate(() => {
    const btn = document.querySelector('.log-open');
    const strip = document.querySelector('.game-strip');
    if (!btn || !strip) return 'missing';
    const b = btn.getBoundingClientRect();
    const s = strip.getBoundingClientRect();
    if (b.top < s.top - 1 || b.bottom > s.bottom + 1) return `outside the strip's row (${Math.round(b.top)}-${Math.round(b.bottom)} vs ${Math.round(s.top)}-${Math.round(s.bottom)})`;
    const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    return hit && btn.contains(hit) ? 'ok' : `covered by ${hit?.className}`;
  });
  for (const coachOpen of [true, false]) {
    await coachIs(coachOpen);
    const hidden = await page.getByRole('button', { name: 'Hide the hand log' }).click({ timeout: 3000 }).then(() => true, () => false);
    if (!hidden) { check('the log is there to fold', false); break; }
    const clear = await logButtonClear();
    check(`with the coach ${coachOpen ? 'open' : 'folded'}, a folded log's button sits clear in the strip's row`, clear === 'ok', clear);
    if (coachOpen) check('and the coach keeps the rail', (await page.locator('.coach-side .coach-body').count()) === 1);
    await page.getByRole('button', { name: 'Show the hand log' }).click({ timeout: 3000 }).catch(() => {});
    check(`and it brings the log back${coachOpen ? ', under the coach' : ''}`, (await page.locator('.rail-head').innerText().catch(() => '')).toLowerCase().includes('this hand'));
    if (coachOpen) check('with the coach still at the top of the rail', (await page.locator('.rail-body > .coach-side .coach-body').count()) === 1);
  }
  await coachIs(false);
}

// ---- 5. the coach ----
const coach = page.locator('.coach');
// The panel's own line, not the placeholder that holds its place while its chunk loads.
await page.locator('.coach-line .label').waitFor({ timeout: 10_000 });
check('the trainer table has a coach', (await coach.count()) === 1);
const open = async () => { if ((await coach.getAttribute('data-open')) !== 'true') await page.locator('.coach-toggle').click(); };
const fold = async () => { if ((await coach.getAttribute('data-open')) === 'true') await page.locator('.coach-toggle').click(); };
await open();
// Play by the coach's word for a while: check or call whenever it is our turn.
const deadline = Date.now() + SECONDS * 1000;
let advised = 0;
let reviewed = false;
let differed = false;
let hands = 0;
let lastHand = null;
while (Date.now() < deadline && !(advised >= 2 && reviewed)) {
  const turn = await page.locator('.action-bar .btn').filter({ hasText: /^(check|call)/i }).first();
  if ((await page.locator('.coach-advice').count()) === 1 && (await turn.isEnabled().catch(() => false))) {
    const text = await page.locator('.coach-advice').innerText();
    if (/sharp would/i.test(text)) {
      advised++;
      if (advised === 1) {
        check('the coach gives equity, the price and what sharp would do', /equity/i.test(text) && /sharp would/i.test(text), text.replace(/\s+/g, ' ').slice(0, 160));
        check('and claims nothing about chips lost', !/lose|lost|ev\b|value lost/i.test(text));
        await page.screenshot({ path: path.join(OUT, 'practice-trainer-open.png') });
      }
      // Fold when sharp would not, so the review has a difference to list.
      const foldButton = page.locator('.action-bar').getByRole('button', { name: 'Fold', exact: true });
      if (!differed && /sharp would (call|raise|bet)/i.test(text) && (await foldButton.count())) {
        await foldButton.click();
        differed = true;
      } else {
        await turn.click();
      }
      await page.waitForTimeout(400);
      continue;
    }
  }
  const n = await page.locator('.hand-count').innerText().catch(() => '');
  if (n !== lastHand) { hands++; lastHand = n; }
  if ((await page.locator('.coach-review').count()) === 1) reviewed = true;
  await page.waitForTimeout(250);
}
check('the coach advised at our turns', advised >= 2, `${advised} decisions`);
check('the review after a hand shows', reviewed);
// The opened coach's body is in the rail on a wide screen, under its line on a phone.
check('the review says a refresh loses it', reviewed && (await page.locator('.coach-body').innerText()).includes('refresh'));
{
  const r = await page.evaluate(() => {
    const box = (el) => el.getBoundingClientRect();
    const hit = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    const body = document.querySelector('.coach-body');
    if (!body) return { covered: ['no coach body'] };
    const covered = [...document.querySelectorAll('.seat, .board, .pot, .own-seat, .action-bar')].filter((e) => hit(box(body), box(e))).map((e) => e.className);
    return { covered };
  });
  check('on a desktop the opened coach covers no seat, the board or the pot', r.covered.length === 0, JSON.stringify(r.covered));
}
await page.screenshot({ path: path.join(OUT, 'practice-trainer-review.png') });
await fold();
check('the coach folds away to one line', (await page.locator('.coach-body').count()) === 0);
await page.screenshot({ path: path.join(OUT, 'practice-trainer-folded.png') });
await page.reload();
await page.locator('.coach-line .label').waitFor();
check('and stays folded on this device', (await coach.getAttribute('data-open')) !== 'true');
await open();

// Advice after you act: nothing at your turn gives sharp's answer away; once
// you have acted, what sharp would have done shows beside what you did.
await page.getByRole('radio', { name: 'after I act' }).click();
await page.reload();
await page.locator('.coach-line .label').waitFor();
await open();
check('the choice of advice after you act stays on this device', (await page.getByRole('radio', { name: 'after I act' }).getAttribute('aria-checked')) === 'true');
{
  let held = 0;
  let revealed = '';
  const until = Date.now() + SECONDS * 1000;
  while (Date.now() < until && !(held >= 1 && revealed)) {
    // Our turn, not a choice made ahead of it: check or call is the ink button then.
    const turn = page.locator('.action-bar .btn-ink:not([disabled])').filter({ hasText: /^(check|call)/i }).first();
    if (await turn.count()) {
      // Give the worker time to answer: it must still say nothing.
      await page.waitForTimeout(600);
      const line = await page.locator('.coach-summary').innerText();
      const body = await page.locator('.coach-body').innerText();
      if (++held === 1) {
        check('at your turn the coach line gives nothing away', line.trim() === 'your call', line);
        check('nor does its body', !/sharp would|equity|price|\d+%/i.test(body), body.replace(/\s+/g, ' ').slice(0, 160));
        await page.screenshot({ path: path.join(OUT, 'practice-trainer-held.png') });
      }
      await turn.click();
      try {
        await page.locator('.coach-reveal').waitFor({ timeout: 1500 });
        revealed = await page.locator('.coach-summary').innerText();
        check('once you act, sharp\'s answer shows beside yours', /^you (checked|called)/.test(revealed) && /sharp would/.test(revealed), revealed);
        check('with the reason and the figures', /equity/i.test(await page.locator('.coach-reveal').innerText()));
        await page.screenshot({ path: path.join(OUT, 'practice-trainer-revealed.png') });
      } catch { /* the call ended the hand: the review has it, try the next decision */ }
      continue;
    }
    await page.waitForTimeout(250);
  }
  check('the coach held its advice at our turn', held >= 1, `${held} decisions`);
  check('and showed it after we acted', !!revealed);
}
await page.getByRole('radio', { name: 'before I act' }).click();
await endNight(page);

// ---- 6. the picker, on a phone ----
{
  const LENGTHS = ['open', 'm10', 'm20', 'h12', 'h30', 'h48'];
  const lengthKey = (l) => (l?.kind === 'minutes' ? `m${l.minutes}` : l?.kind === 'hands' ? `h${l.hands}` : l?.kind);
  const { context, page: phone } = await newPlayer({ width: 360, height: 640 });
  await phone.getByRole('button', { name: 'Custom Solo' }).click();
  await phone.locator('.game-tile[data-game="razz"]').waitFor({ timeout: 10_000 });
  check('the picker lists every game, dealer\'s choice and the rotations', (await phone.locator('.game-tile').count()) === 19);
  const wide = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check('and fits a phone with no sideways scroll', wide <= 0, `${wide}px over`);
  await phone.screenshot({ path: path.join(OUT, 'practice-picker-phone.png'), fullPage: true });
  await phone.keyboard.press('Escape');
  check('Escape folds it away', (await phone.locator('.practice-picker').count()) === 0);
  await phone.getByRole('button', { name: 'Custom Solo' }).click();
  await phone.getByRole('radio', { name: '12 hands' }).click();
  const asked = phone.waitForRequest((r) => r.url().endsWith('/api/rooms') && r.method() === 'POST');
  await phone.locator('.game-tile[data-game="razz"]').click();
  const body = (await asked).postDataJSON();
  check('a tile asks for its game at a listed length', body.mode === 'solo' && body.practice?.game === 'razz' && LENGTHS.includes(lengthKey(body.practice?.length)) && lengthKey(body.practice.length) === 'h12', JSON.stringify(body));
  await phone.waitForSelector('.table-screen');
  const code = codeOf(phone);
  check('it deals razz against five bots', (await phone.locator('.seat').count()) === 5
    && /razz/i.test(await phone.locator('.game-strip').innerText().catch(() => '')));
  await phone.locator('[data-hands]').waitFor({ timeout: 10_000 });
  check('the top bar counts the hands', /^hand \d+ of 12$/.test(await phone.locator('[data-hands]').innerText()), await phone.locator('[data-hands]').innerText());
  await phone.screenshot({ path: path.join(OUT, 'practice-razz-phone.png') });

  // Lower the cap to one hand, as the host's own settings command does.
  // Only once the server has answered: it drops what arrives before it knows who is asking.
  const sent = await phone.evaluate((c) => new Promise((resolve) => {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/rooms/${c}`);
    ws.onmessage = () => { ws.onmessage = null; ws.send(JSON.stringify({ type: 'host', command: { kind: 'set-settings', settings: { end: { kind: 'hands', hands: 1 } } } })); setTimeout(() => { ws.close(); resolve(true); }, 500); };
    ws.onerror = () => resolve(false);
  }), code);
  check('the host lowers the cap to one hand', sent);
  // Play it out: check or call, discard nothing to think about (razz has no draw).
  const until = Date.now() + SECONDS * 1000;
  while (Date.now() < until && (await phone.locator('.report-hero').count()) === 0) {
    const act = phone.locator('.action-bar .btn-ink:not([disabled])').filter({ hasText: /^(check|call)/i }).first();
    if (await act.count()) await act.click().catch(() => {});
    else await phone.waitForTimeout(300);
  }
  check('the session plays to its report', (await phone.locator('.report-hero').count()) === 1);
  await phone.screenshot({ path: path.join(OUT, 'practice-razz-report.png') });

  await phone.goto(BASE + '/');
  const line = await phone.locator('.play-alone-btn').first().locator('.play-alone-line').innerText();
  check('Solo now deals the same game and length', line === 'Razz against five bots, 12 hands.', line);

  // Every length on both pickers, and a setup saved when the lengths were 10, 25 and 50.
  await phone.evaluate(() => {
    localStorage.setItem('calliope.solo', JSON.stringify({ game: 'omaha', name: 'Omaha', length: { kind: 'hands', hands: 25 } }));
    localStorage.setItem('calliope.trainer', JSON.stringify({ kind: 'hands', hands: 50 }));
  });
  await phone.reload();
  await phone.locator('.play-alone-line').first().waitFor();
  const lines = await phone.locator('.play-alone-line').allInnerTexts();
  check('an old saved setup keeps its game at the new length', lines[0] === 'Omaha against five bots, 30 hands.' && /^Hold'em for 48 hands/.test(lines[1] ?? ''), JSON.stringify(lines));
  for (const [size, width, height] of [['phone', 360, 640], ['desktop', 1280, 800]]) {
    await phone.setViewportSize({ width, height });
    for (const [name, chosen] of [['Solo', '30 hands'], ['Trainer', '48 hands']]) {
      await phone.getByRole('button', { name: `Custom ${name}` }).click();
      const radios = phone.locator('.practice-picker').getByRole('radio');
      await radios.first().waitFor();
      if (name === 'Solo') await phone.locator('.game-tile').first().waitFor();
      const offered = await radios.allInnerTexts();
      check(`${name}'s picker offers the new lengths, ${size}`, offered.join() === 'Open,10 min,20 min,12 hands,30 hands,48 hands', offered.join());
      check(`with ${chosen} chosen`, await phone.locator('.practice-picker').getByRole('radio', { name: chosen }).isChecked());
      const over = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check('and no sideways scroll', over <= 0, `${over}px over`);
      await phone.screenshot({ path: path.join(OUT, `practice-lengths-${name.toLowerCase()}-${size}.png`), fullPage: true });
      await phone.keyboard.press('Escape');
    }
  }
  await context.close();
}

await browser.close();
log(failures ? `${failures} failure(s)` : 'all good');
process.exit(failures ? 1 : 0);
