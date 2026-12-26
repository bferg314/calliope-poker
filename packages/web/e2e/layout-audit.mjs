// Layout audit: plays every game at several table sizes and checks the table
// at every screen size, so a layout change cannot quietly break a game it was
// not looked at in. See docs/design.md §4.
//
// For each game × player count it opens a table, plays to a late street
// (a four-card board, sixth street, after the draw), stops on the player's own
// turn so the table holds still, and then resizes through every viewport. At
// each one it checks that:
//
//   - no two seats overlap, and no seat covers the board, the pot, the player's
//     own seat, the action bar or the strips above the table;
//   - every seat stays inside the table area, and the whole table inside the window;
//   - the "your turn" stamp and the result line cover no seat and not the pot;
//   - the page never scrolls sideways;
//   - every control can be hit anywhere within a 44px square around its middle;
//   - cards are big enough to read (own, board, and opponents' face-up cards);
//   - the table does not jump between hands.
//
// It also walks the landing page (with the solo picker open, too), lobby, profile and night report for overflow
// and tap targets, and checks the landing page's art: the right image each side
// of 560px, fitting the width, at most 48px under the top bar, with "Open a table" in view (and, on a host-only
// server, the guest's landing before the audit unlocks, with the code field and
// Join in view). Screenshots of everything go to OUT. Exits 1 on any failure.
//
// Needs the server running with WEB_DIST pointing at packages/web/dist (see README),
// without a HOST_KEY (or with HOST_KEY set here too).
//   BASE=http://localhost:3000 OUT=./shots EXE="C:/Program Files/Google/Chrome/Application/chrome.exe" node e2e/layout-audit.mjs
// SEED=calliope deals every table from a seed, on a server in test mode
// (CALLIOPE_TEST_MODE=1), so a run is repeatable; deals.json records what each
// table showed. CHANNEL picks an installed browser instead of EXE. Narrow the run with
// VARIANTS=holdem,stud7 COUNTS=8 VIEWPORTS=360x640,844x390; VIEWPORTS also takes
// the presets phones, tablet, desktop and all (VIEWPORTS=phones,1280x800).
// DECK=polyhymnia plays with that starter deck (a folder under public/decks)
// instead of the default. ROTATION=1 deals each game as the first of a rotation, for the longer strip.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE ?? 'http://localhost:3000';
const OUT = process.env.OUT ?? './layout-shots';
fs.mkdirSync(OUT, { recursive: true });
const out = (n) => path.join(OUT, n);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const list = (v, d) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : d);

const MAX_PLAYERS = { holdem: 8, omaha: 8, omaha8: 8, pineapple: 8, atomic: 8, cincinnati: 8, stud5: 8, stud7: 8, stud8: 8, razz: 8, draw5: 6, draw27: 6, badugi: 6, three: 8, draw3: 8, bluff: 8 };
const VARIANTS = list(process.env.VARIANTS, ['holdem', 'omaha', 'omaha8', 'pineapple', 'atomic', 'cincinnati', 'stud5', 'stud7', 'stud8', 'razz', 'draw5', 'draw27', 'badugi', 'three', 'draw3', 'bluff']);
const COUNTS = list(process.env.COUNTS, ['3', '6', '8']).map(Number);
// VIEWPORTS takes sizes and presets, mixed: `phones`, `tablet`, `desktop`, `all`.
const VIEWPORT_PRESETS = {
  phones: ['360x640', '390x844', '412x915', '844x390'],
  tablet: ['768x1024'],
  desktop: ['1280x800', '1440x900', '1920x1080'],
};
VIEWPORT_PRESETS.all = ['360x640', '390x844', '412x915', '768x1024', '844x390', '1280x800', '1440x900', '1920x1080'];
function viewportOf(s) {
  const [width, height] = s.split('x').map(Number);
  if (!(width > 0 && height > 0)) throw new Error(`VIEWPORTS: "${s}" is neither WIDTHxHEIGHT nor one of ${Object.keys(VIEWPORT_PRESETS).join(', ')}`);
  return { width, height, tag: s };
}
const VIEWPORTS = [...new Set(list(process.env.VIEWPORTS, ['all']).flatMap((v) => VIEWPORT_PRESETS[v] ?? [v]))].map(viewportOf);
// SHARDS and SHARD split the games x table sizes across parallel runs (see
// e2e/layout-shards.mjs). Each job keeps its place in the full grid, and jobs are
// dealt out longest first (more seats, and atomic and Cincinnati, take longer),
// each to the shard with the least work so far. Shard 0 also checks the landing
// page, lobby, themes, profile and night report.
const SHARDS = Math.max(1, Number(process.env.SHARDS ?? 1) || 1);
const SHARD = Number(process.env.SHARD ?? 0) || 0;
const JOBS = (() => {
  const all = [];
  VARIANTS.forEach((variant, vi) => COUNTS.forEach((players, ci) => {
    if (players <= MAX_PLAYERS[variant]) all.push({ variant, players, index: vi * COUNTS.length + ci });
  }));
  const cost = (j) => j.players * (j.variant === 'atomic' || j.variant === 'cincinnati' ? 2 : 1);
  const load = Array(SHARDS).fill(0);
  const mine = [];
  for (const j of [...all].sort((a, b) => cost(b) - cost(a) || a.index - b.index)) {
    const k = load.indexOf(Math.min(...load));
    load[k] += cost(j);
    if (k === SHARD) mine.push(j);
  }
  return mine.sort((a, b) => a.index - b.index);
})();
const MAIN_SHARD = SHARD === 0;
// SEED deals every table from `${SEED}:${variant}:${count}` (a server in test mode
// only), and takes a fixed name, so a run plays the same hands every time.
const SEED = process.env.SEED || '';
// What each table showed at the audited street, to tell whether two seeded runs played the same.
const deals = [];
const THEMES = ['Felt', 'Paper & ink', 'Midnight', 'Noir', 'Oxblood', 'Lido', 'Royale'];

const browser = await chromium.launch({
  channel: process.env.EXE ? undefined : process.env.CHANNEL || undefined,
  executablePath: process.env.EXE || undefined,
  headless: true,
});
const ctx = await browser.newContext({ viewport: { width: 400, height: 780 }, deviceScaleFactor: 1 });
// DECK: chosen as a player's saved choice is, before the first page loads.
const DECK_ID = process.env.DECK
  ? JSON.parse(fs.readFileSync(new URL(`../public/decks/${process.env.DECK}/deck.json`, import.meta.url), 'utf8')).deckId
  : null;
if (DECK_ID) await ctx.addInitScript((id) => localStorage.setItem('calliope.deck', id), DECK_ID);
const page = await ctx.newPage();
// The last table state the server sent, so a stuck wait can say whether the
// server went quiet or the page stopped showing what it was sent.
let lastSnapshot = null;
page.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => {
  try {
    const msg = JSON.parse(String(payload));
    if (msg.type !== 'snapshot') return;
    const h = msg.room.table.hand;
    lastSnapshot = { at: Date.now(), hand: h ? `hand ${h.number} ${h.stage} street ${h.streetIndex} actor ${h.round?.actor}` : 'no hand' };
  } catch { /* not ours */ }
}));
page.on('pageerror', (e) => failures.push(`page error: ${e.message}`));
page.on('dialog', (d) => d.accept());

const failures = [];
const fail = (where, what) => { failures.push(`${where}: ${what}`); };

/**
 * Everything the audit checks on one screen, run in the page. Returns a list of
 * problems, each one sentence.
 */
function probe({ table }) {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const problems = [];
  const rect = (el) => el.getBoundingClientRect();
  const shown = (el) => {
    if (!el) return false;
    // Catches what a box model misses, such as the inside of a closed <details>.
    if (el.checkVisibility && !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
    const r = rect(el);
    if (r.width < 1 || r.height < 1) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05;
  };
  const overlap = (a, b) =>
    Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
  const inside = (a, b) => a.left >= b.left - 1 && a.right <= b.right + 1 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1;
  const view = { left: 0, top: 0, right: W, bottom: H };
  const label = (el) =>
    (el.getAttribute('aria-label') || el.textContent || el.className || el.tagName).toString().replace(/\s+/g, ' ').trim().slice(0, 30);

  const overflowX = document.documentElement.scrollWidth - W;
  if (overflowX > 0) problems.push(`page scrolls sideways by ${overflowX}px`);

  // Tap targets: the middle and four points 21px out from it must all land on the control.
  const controls = document.querySelectorAll('button, a[href], input:not([type=hidden]), select, summary, [role=button], [role=radio]');
  for (const el of controls) {
    if (!shown(el) || el.disabled) continue;
    if (el.closest('[inert], dialog:not([open])')) continue;
    // With a modal up, only what is in it can be pressed.
    const modal = document.querySelector('dialog[open]');
    if (modal && !modal.contains(el)) continue;
    // A label wrapping a checkbox or radio is its hit area.
    const target = el.matches('input[type=checkbox], input[type=radio]') ? el.closest('label') ?? el : el;
    const r = rect(target);
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    // Scrolled away; checked when scrolled to. The window's last pixel counts as
    // away too: elementFromPoint rounds a point there onto the edge and finds nothing.
    if (cx < 0 || cy < 0 || cx > W - 1 || cy > H - 1) continue;
    const hits = [[0, 0], [-21, 0], [21, 0], [0, -21], [0, 21]].every(([dx, dy]) => {
      const x = cx + dx;
      const y = cy + dy;
      if (x < 0 || y < 0 || x > W - 1 || y > H - 1) return true;
      const hit = document.elementFromPoint(x, y);
      return !!hit && target.contains(hit);
    });
    if (!hits) problems.push(`tap target under 44px: "${label(el)}" (${Math.round(r.width)}×${Math.round(r.height)})`);
  }

  if (!table) return problems;

  const area = document.querySelector('.table-area');
  if (!area) return [...problems, 'no table area'];
  const areaR = rect(area);
  const seats = [...document.querySelectorAll('.table-area .seat-card')].filter(shown);
  const named = (el) => el.querySelector('.name')?.textContent?.trim() || 'open seat';
  const fixed = [
    ['board', document.querySelector('.board .cards')],
    ['pot', document.querySelector('.middle .pot')],
    ['own seat', document.querySelector('.own-seat')],
    ['action bar', document.querySelector('.action-bar, .draw-bar')],
    ['game strip', document.querySelector('.game-strip')],
    ['top bar', document.querySelector('.table-top')],
  ].filter(([, el]) => shown(el));

  for (let i = 0; i < seats.length; i++) {
    const a = rect(seats[i]);
    if (!inside(a, areaR)) problems.push(`seat "${named(seats[i])}" leaves the table area`);
    if (!inside(a, view)) problems.push(`seat "${named(seats[i])}" leaves the window`);
    for (let j = i + 1; j < seats.length; j++) {
      if (overlap(a, rect(seats[j]))) problems.push(`seats "${named(seats[i])}" and "${named(seats[j])}" overlap`);
    }
    for (const [what, el] of fixed) if (overlap(a, rect(el))) problems.push(`seat "${named(seats[i])}" covers the ${what}`);
    // A seat's own cards and chips must stay inside it.
    for (const bit of seats[i].querySelectorAll('.card, .card-tile, .chip-stack')) {
      if (!inside(rect(bit), a)) { problems.push(`seat "${named(seats[i])}" spills its cards or chips`); break; }
    }
  }
  for (const [what, el] of fixed) {
    if (!inside(rect(el), view)) problems.push(`the ${what} leaves the window`);
  }
  const board = document.querySelector('.board .cards');
  if (shown(board) && !inside(rect(board), areaR)) problems.push('the board leaves the table area');

  const pot = document.querySelector('.middle .pot');
  for (const [what, sel] of [['turn stamp', '.turn-pop .plate'], ['result line', '.result-line']]) {
    const el = document.querySelector(sel);
    if (!shown(el)) continue;
    const r = rect(el);
    for (const s of seats) if (overlap(r, rect(s))) problems.push(`the ${what} covers seat "${named(s)}"`);
    if (shown(pot) && overlap(r, rect(pot))) problems.push(`the ${what} covers the pot`);
    if (board && shown(board) && overlap(r, rect(board))) problems.push(`the ${what} covers the board`);
    if (!inside(r, view)) problems.push(`the ${what} leaves the window`);
  }

  // Cards big enough to read.
  const phone = W < 900;
  const own = [...document.querySelectorAll('.own-seat .card')].filter(shown).map(rect).sort((a, b) => a.left - b.left);
  if (own.length) {
    // The seat is sized for the most cards the game deals, so that is what the minimum follows.
    const most = Number(document.querySelector('.own-seat')?.getAttribute('data-max-cards')) || own.length;
    const widest = Math.max(...own.map((r) => r.width));
    const min = phone ? (most <= 3 ? 72 : 64) : most <= 3 ? 100 : 72;
    if (widest < min - 0.5) problems.push(`own cards drawn at ${Math.round(widest)}px (want ≥${min} in a ${most}-card game)`);
    for (let i = 0; i < own.length - 1; i++) {
      const showing = own[i + 1].left - own[i].left;
      if (showing < 28) { problems.push(`own cards overlap so only ${Math.round(showing)}px of a card shows`); break; }
    }
  }
  const boardCards = [...document.querySelectorAll('.board .card, .board .slot')].filter(shown);
  if (boardCards.length) {
    const w = Math.min(...boardCards.map((el) => rect(el).width));
    if (w < 47.5) problems.push(`board cards drawn at ${Math.round(w)}px (want ≥48)`);
  }
  for (const s of seats) {
    for (const el of s.querySelectorAll('.card-face, .card-tile')) {
      if (!shown(el)) continue;
      if (el.classList.contains('card-tile')) {
        const rank = el.querySelector('.rank');
        const px = rank ? parseFloat(getComputedStyle(rank).fontSize) : 0;
        if (px < 12) { problems.push(`seat "${named(s)}" face-up tile rank at ${px}px (want ≥12)`); break; }
      } else if (rect(el).width < 60) {
        problems.push(`seat "${named(s)}" face-up card drawn at ${Math.round(rect(el).width)}px, too small to read`);
        break;
      }
    }
  }
  return problems;
}

async function check(where, { table = false, shot = null } = {}) {
  // Cards in flight from the deck are scaled and away from their seat, so let
  // them land first. A deal takes under a second, well inside the turn stamp.
  await page.evaluate(() => Promise.race([
    Promise.all(document.getAnimations()
      .filter((a) => ['deal-in', 'flip-in', 'chip-place'].includes(a.animationName))
      .map((a) => a.finished.catch(() => {}))),
    new Promise((r) => setTimeout(r, 1200)),
  ]));
  const problems = await page.evaluate(probe, { table });
  for (const p of new Set(problems)) fail(where, p);
  if (shot) await page.screenshot({ path: out(shot) });
  return problems.length;
}

/**
 * The landing page's plate, at the current size: what is wrong with it, if
 * anything. `main` is the button whose bottom edge must be in view, or null.
 */
async function landingArt(main) {
  try {
    await page.waitForFunction(() => {
      const i = document.querySelector('.landing-art img');
      return !!i && i.complete && i.naturalWidth > 0 && !!i.currentSrc;
    }, null, { timeout: 10000 });
  } catch {
    return ['the landing art did not load'];
  }
  // After a resize the browser picks the other image in its own time: give it a moment.
  await page.waitForFunction(() => {
    const i = document.querySelector('.landing-art img');
    return i.complete && i.currentSrc.split('/').pop().startsWith(innerWidth >= 560 ? 'landing-crows-' : 'landing-rook-');
  }, null, { timeout: 5000 }).catch(() => {});
  return page.evaluate((mainName) => {
    const out = [];
    const img = document.querySelector('.landing-art img');
    const b = img.getBoundingClientRect();
    const wide = innerWidth >= 560;
    const file = img.currentSrc.split('/').pop();
    if (!file.startsWith(wide ? 'landing-crows-' : 'landing-rook-')) out.push(`the landing art is ${file}, not the ${wide ? 'four crows' : 'rook'}`);
    if (b.left < 0 || b.right > innerWidth + 0.5) out.push(`the landing art runs off the side (${Math.round(b.left)} to ${Math.round(b.right)} of ${innerWidth})`);
    if (document.documentElement.scrollWidth > innerWidth) out.push('the landing page scrolls sideways');
    const ratio = b.width / b.height;
    const natural = img.naturalWidth / img.naturalHeight;
    if (Math.abs(ratio - natural) > 0.02) out.push(`the landing art is stretched (${ratio.toFixed(2)}, drawn at ${natural.toFixed(2)})`);
    // The plate sits a fixed step under the top bar, not centred in a tall window.
    const bar = document.querySelector('.topbar')?.getBoundingClientRect();
    if (bar && !document.querySelector('.resume-banner, .resume')) {
      const gap = Math.round(b.top - bar.bottom);
      if (gap > 48) out.push(`the landing art floats ${gap}px under the top bar (at most 48)`);
    }
    if (mainName) {
      const btn = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === mainName);
      const r = btn?.getBoundingClientRect();
      if (!r) out.push(`"${mainName}" is missing`);
      else if (r.bottom > innerHeight) out.push(`"${mainName}" is below the fold (bottom ${Math.round(r.bottom)} of ${innerHeight})`);
    }
    return out;
  }, main);
}

async function unlockIfNeeded() {
  const restricted = await page.evaluate(async (b) => (await (await fetch(b + '/api/instance')).json()).restricted, BASE);
  if (!restricted) return;
  // A guest on a host-only server sees the plate over the explanation, before the
  // audit unlocks: it must fit, and Join, Solo and Trainer must still be there.
  if (MAIN_SHARD) {
    for (const vp of [viewportOf('360x640'), viewportOf('390x664'), viewportOf('1280x800')]) {
      await page.setViewportSize(vp);
      const where = `landing art, host-only guest @${vp.tag}`;
      for (const p of await landingArt(null)) fail(where, p);
      for (const name of ['Join', 'Solo', 'Trainer']) {
        if (!(await page.getByRole('button', { name, exact: true }).count())) fail(where, `no ${name} button`);
      }
      // A guest's way in is a code: the field and Join must be in view without scrolling.
      const join = await page.evaluate(() => {
        const field = document.querySelector('.code-input')?.getBoundingClientRect();
        const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Join')?.getBoundingClientRect();
        return field && btn ? Math.round(Math.max(field.bottom, btn.bottom)) : null;
      });
      if (join === null) fail(where, 'no code field');
      else if (join > vp.height) fail(where, `the code field and Join are below the fold (bottom ${join} of ${vp.height})`);
      await page.screenshot({ path: out(`landing-guest-${vp.tag}.png`) });
    }
  }
  const key = process.env.HOST_KEY;
  if (!key) throw new Error('This server is host-only. Set HOST_KEY to run the audit.');
  await page.evaluate(async ([b, k]) => fetch(b + '/api/auth/claim-host', {
    method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ key: k }),
  }), [BASE, key]);
  await page.reload();
}

async function openTable(variant, players, checkLobby) {
  await page.setViewportSize({ width: 400, height: 780 });
  await page.goto(BASE + '/');
  await page.getByRole('button', { name: 'Open a table' }).click();
  await page.getByRole('button', { name: 'Open the table' }).click();
  await page.waitForSelector('.seat-grid');
  if (SEED) {
    // Before any bot sits, so names, seats, deals and the bots' play all follow from it.
    const code = page.url().split('/r/')[1];
    const seed = `${SEED}:${variant}:${players}`;
    const res = await page.evaluate(async ([base, c, s]) => {
      const r = await fetch(`${base}/api/test/rooms/${c}/seed`, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ seed: s }) });
      return `${r.status} ${await r.text()}`;
    }, [BASE, code, seed]);
    if (!res.startsWith('200')) throw new Error(`SEED: the server would not seed ${code} (${res}). Is it in test mode (CALLIOPE_TEST_MODE=1)?`);
  }
  if (process.env.ROTATION) {
    // The same game, dealt as the first of a rotation, whose strip says more.
    await page.getByLabel('Games in turn').check();
    await page.getByLabel('Game 1', { exact: true }).selectOption(variant);
    await page.getByLabel('Eight hands each').check();
  } else {
    await page.locator('select.select').first().selectOption(variant);
  }
  // Long enough that the table holds still while the audit resizes it.
  await page.getByLabel('seconds to act').fill('180');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await page.waitForTimeout(400);
  await page.getByRole('button', { name: 'sit here' }).first().click();
  await page.waitForTimeout(250);
  for (let i = 1; i < players; i++) {
    await page.getByRole('button', { name: '+ bot' }).first().click();
    await page.getByRole('button', { name: 'calling station', exact: true }).click();
    await page.waitForTimeout(200);
  }
  if (checkLobby) {
    for (const vp of VIEWPORTS) {
      await page.setViewportSize(vp);
      await check(`lobby @${vp.tag}`, { shot: `lobby-${vp.tag}.png` });
    }
    await page.setViewportSize({ width: 400, height: 780 });
  }
  await page.getByRole('button', { name: 'Deal the first hand' }).click();
  await page.waitForSelector('.table-area');
}

/** Has the hand got far enough to show the table at its fullest? */
async function lateEnough(variant) {
  return page.evaluate((v) => {
    const board = document.querySelectorAll('.board .card-face, .board .card-tile').length;
    const own = document.querySelectorAll('.own-seat .card').length;
    const drew = /drew \d/.test(document.querySelector('.own-seat')?.textContent ?? '');
    if (v === 'stud7' || v === 'stud8' || v === 'razz') return own >= 6;
    if (v === 'stud5') return own >= 4;
    if (v === 'draw5' || v === 'draw3' || v === 'draw27' || v === 'badugi') return drew;
    if (v === 'three') return own >= 3;
    if (v === 'bluff') return own >= 1;
    return board >= 4;
  }, variant);
}

/**
 * Call along (and throw away the first card when asked) until the hand is late
 * enough and it is our turn, checking the turn stamp each time it lands.
 */
async function playToLateStreet(where, variant) {
  // Eight-handed atomic or Cincinnati is fifty-odd bot moves a hand, over a
  // minute and a half, and after an all-in it can take two hands to get here.
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    if (await page.locator('.turn-pop .plate').count()) await check(`${where} (turn stamp)`, { table: true });
    const draw = page.locator('.draw-buttons .draw-go');
    const call = page.locator('.action-bar .btn-ink:not([disabled])');
    const myTurn = (await draw.count()) > 0 || (await call.count()) > 0;
    if (myTurn && (await lateEnough(variant))) return true;
    await page.waitForTimeout((await actOnce()) ? 300 : 200);
  }
  return false;
}

/**
 * Take one turn if it is ours: throw away the first card when asked, otherwise
 * check or call. Calling everything sometimes calls a bot's all-in and loses,
 * so buy back in when out of chips, or no turn would ever come again.
 */
/**
 * Wait for the button just pressed to go, so the move has landed before the next
 * look: otherwise a second press can land on the next street's button, play a
 * street more than meant, and a seeded run would stop at another moment.
 */
async function gone(sel) {
  await page.waitForFunction((q) => !document.querySelector(q), sel, { timeout: 3000 }).catch(() => {});
}

async function actOnce() {
  const rebuy = page.getByRole('button', { name: /^Re-buy [\d,]+ chips$/ });
  if (await rebuy.count()) {
    await rebuy.first().click().catch(() => {});
    await page.locator('dialog.modal[open]').getByRole('button', { name: 'Re-buy', exact: true }).click({ timeout: 3000 }).catch(() => {});
    return true;
  }
  const draw = page.locator('.draw-buttons .draw-go');
  if (await draw.count()) {
    const picks = page.locator('.card-pick:not([disabled])');
    if (!(await page.locator('.card-pick.tossed').count())) await picks.first().click().catch(() => {});
    await draw.first().click().catch(() => {});
    await gone('.draw-buttons .draw-go');
    return true;
  }
  const call = page.locator('.action-bar .btn-ink:not([disabled])');
  if (await call.count()) {
    await call.first().click().catch(() => {});
    await gone('.action-bar .btn-ink:not([disabled])');
    return true;
  }
  return false;
}

/** Where the table was when a wait ran out: a screenshot, and what our seat and the strip said. */
async function stuckAt(shot) {
  await page.screenshot({ path: path.join(OUT, shot) }).catch(() => {});
  return page.evaluate(() => {
    const text = (sel) => document.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim() ?? '-';
    return `strip: ${text('.game-strip')}; own: ${text('.own-seat')}; bar: ${text('.action-bar, .draw-bar')}`;
  }).then((shown) => `${shown}; last snapshot ${lastSnapshot ? `${Math.round((Date.now() - lastSnapshot.at) / 1000)}s ago, ${lastSnapshot.hand}` : 'never'}`);
}

async function tableRect() {
  return page.evaluate(() => {
    const r = document.querySelector('.table-area')?.getBoundingClientRect();
    const h = (sel) => Math.round(document.querySelector(sel)?.getBoundingClientRect().height ?? 0);
    return r ? { top: r.top, left: r.left, width: r.width, height: r.height, parts: `strip ${h('.game-strip')}, own ${h('.own-seat')}, bar ${h('.action-bar')}` } : null;
  });
}

// ---- Identity and landing ----
await page.goto(BASE + '/');
await page.getByRole('button', { name: 'Sit down' }).click();
await page.waitForSelector('.ticket');
await page.getByRole('button', { name: 'Got it' }).click();
await unlockIfNeeded();
if (SEED) {
  // The same name every run, since a name's width is part of the layout.
  const res = await page.evaluate(async (base) => (await fetch(`${base}/api/me`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ name: 'Audit Quill' }),
  })).status, BASE);
  if (res !== 200) throw new Error(`SEED: could not take a fixed name (HTTP ${res})`);
  await page.reload();
}
await page.waitForSelector('text=Open a table');
for (const vp of MAIN_SHARD ? VIEWPORTS : []) {
  await page.setViewportSize(vp);
  await check(`landing @${vp.tag}`, { shot: `landing-${vp.tag}.png` });
}
// The landing plate: each viewport, plus the short phone 390x664 and both sides of
// the switch at 560px. The art must have loaded the right image for its side, fit
// the width, and leave "Open a table" in view on a clean landing.
if (MAIN_SHARD) {
  const sizes = [...VIEWPORTS];
  for (const t of ['390x664', '559x800', '560x800']) if (!sizes.some((v) => v.tag === t)) sizes.push(viewportOf(t));
  for (const vp of sizes) {
    await page.setViewportSize(vp);
    const where = `landing art @${vp.tag}`;
    for (const p of await landingArt('Open a table')) fail(where, p);
  }
}
// The solo picker, opened in place on the landing page, at every viewport.
if (MAIN_SHARD) {
  await page.getByRole('button', { name: 'Custom Solo' }).click();
  await page.locator('.game-tile').first().waitFor({ timeout: 10_000 });
  for (const vp of VIEWPORTS) {
    await page.setViewportSize(vp);
    await check(`landing, solo picker open @${vp.tag}`, { shot: `landing-picker-${vp.tag}.png` });
  }
  await page.getByRole('button', { name: 'Custom Solo' }).click();
}

// ---- Every game at every table size ----
let lastCode = null;
if (SHARDS > 1) log(`shard ${SHARD + 1} of ${SHARDS}: ${JOBS.map((j) => `${j.variant} ×${j.players}`).join(', ')}`);
for (const { variant, players, index } of JOBS) {
  {
    const where = `${variant} ×${players}`;
    log(where);
    await openTable(variant, players, MAIN_SHARD && index === JOBS[0].index);
    lastCode = page.url().split('/r/')[1];
    // Play at a different window size each time, so the turn stamp is checked at all of them.
    const playAt = VIEWPORTS[index % VIEWPORTS.length];
    await page.setViewportSize(playAt);
    if (!(await playToLateStreet(`${where} @${playAt.tag}`, variant))) fail(where, `never reached a late street on our turn (${await stuckAt(`stuck-${variant}-${players}.png`)})`);
    await page.waitForTimeout(1800); // let the stamp lift
    deals.push({ table: where, index, ...(await page.evaluate(() => {
      const labels = (sel) => [...document.querySelectorAll(sel)].map((el) => el.getAttribute('aria-label') ?? '?');
      return {
        own: labels('.own-seat .card'),
        board: labels('.board .card'),
        // The name's own text, without the dealer button, which can still be on its way in.
        seats: [...document.querySelectorAll('.table-area .seat-card')].map((el) => el.querySelector('.name > span')?.textContent?.trim() ?? 'open'),
        pot: document.querySelector('.middle .pot .amount')?.textContent?.trim() ?? '',
        hand: /hand (\d+)/.exec(document.body.textContent ?? '')?.[1] ?? '?',
      };
    })) });
    if (DECK_ID) {
      const drawn = await page.$$eval('.own-seat .card-art', (els) => els.map((el) => el.dataset.deck));
      if (!drawn.length || drawn.some((id) => id !== DECK_ID)) fail(where, `own cards not drawn from the ${process.env.DECK} deck`);
    }
    for (const vp of VIEWPORTS) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(250);
      await check(`${where} @${vp.tag}`, { table: true, shot: `table-${variant}-${players}-${vp.tag}.png` });
    }

    // Showdown: call to the end, check the result line, then watch the table
    // between hands for any jump.
    const phone = VIEWPORTS[0];
    await page.setViewportSize(phone);
    await page.waitForTimeout(250);

    // The bet panel, opened, and with its keypad: it may lie over the table,
    // but must not squeeze it, and every control in it is a finger wide and tall.
    // On a phone upright (also at the heights Safari leaves an iPhone with its
    // bars showing) it covers neither the board, the pot nor your own seat; with
    // the keypad out on a short phone it may lie over the pot, as it says the
    // pot itself. Seats it lies over, and the line under the pot ("140 on the
    // table"), are reported, not failed. On its side too.
    const raise = page.locator('.action-bar .btn-red:not([disabled])[aria-expanded]');
    const iphones = [{ width: 390, height: 664, tag: '390x664' }, { width: 430, height: 746, tag: '430x746' }, { width: 390, height: 844, tag: '390x844' }];
    const phoneRun = VIEWPORTS.some((v) => v.width < 500);
    const slipViews = !phoneRun ? [] : [phone, ...iphones.filter((v) => !VIEWPORTS.some((w) => w.tag === v.tag)), ...VIEWPORTS.filter((v) => v.tag === '390x844'), VIEWPORTS.find((v) => v.width > v.height && v.height < 520)].filter(Boolean);
    const slipCovers = () => page.evaluate(() => {
      const r = (el) => el.getBoundingClientRect();
      const shown = (el) => !!el && r(el).height > 0 && r(el).width > 0;
      const hit = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
      const slip = document.querySelector('.bet-panel');
      if (!slip) return null;
      const s = r(slip);
      // The pot is its label and amount; the line under it ("140 on the table") is reported, not failed.
      const over = (sel) => [...document.querySelectorAll(sel)].some((el) => shown(el) && hit(s, r(el)));
      const parts = [['board', '.board .cards'], ['pot', '.middle .pot > .label, .middle .pot .pot-line'], ['own seat', '.own-seat'], ['action bar', '.action-bar']]
        .filter(([, sel]) => over(sel)).map(([n]) => n);
      if (over('.middle .pot .side')) parts.push('pot side line');
      // How far the slip's top edge reaches into the pot's amount, for the accepted clip below.
      const amount = document.querySelector('.middle .pot .pot-line .amount');
      const clip = shown(amount) && hit(s, r(amount)) ? Math.round(r(amount).bottom - s.top) : 0;
      const labelHit = over('.middle .pot > .label');
      const seats = [...document.querySelectorAll('.table-area .seat-card')].filter((el) => shown(el) && hit(s, r(el)))
        .map((el) => el.querySelector('.name')?.textContent?.trim() || 'open seat');
      return { layout: document.querySelector('.table-screen')?.getAttribute('data-layout'), parts, seats, saysPot: !!slip.querySelector('.slip-pot'), clip, labelHit };
    });
    // The most the slip may clip off the bottom of the pot's amount before that fails.
    // Accepted (Bryan, 2026-12-08): on a 360x640 phone at a full table the slip may
    // cover up to 30px of it; every other size keeps 8px.
    const POT_CLIP_PX = 8;
    const POT_CLIP_SMALL_PX = 30;
    const potClipLimit = () => {
      const v = page.viewportSize();
      return v && v.width === 360 && v.height === 640 ? POT_CLIP_SMALL_PX : POT_CLIP_PX;
    };
    const judgeSlip = async (at, keypad) => {
      const c = await slipCovers();
      if (!c) return;
      if (c.seats.length) console.log(`  note: ${at} lies over ${c.seats.join(', ')}`);
      if (c.layout !== 'phone') return;
      for (const part of c.parts) {
        if (part === 'pot side line') { console.log(`  note: ${at} lies over the line under the pot`); continue; }
        if (part === 'pot' && keypad && c.saysPot) continue;
        // Accepted (Bryan, 2026-12-08): on a short phone at a full table the slip may clip the
        // bottom of the pot's amount, since the slip says the pot itself, as long as the label is clear.
        const limit = potClipLimit();
        if (part === 'pot' && c.saysPot && !c.labelHit && c.clip > 0 && c.clip <= limit) {
          console.log(`  note: ${at} clips the pot's amount by ${c.clip}px (accepted up to ${limit}px; the slip says the pot)`);
          continue;
        }
        if (part === 'pot') console.log(`  note: ${at} pot cover: amount clipped ${c.clip}px, label ${c.labelHit ? 'covered' : 'clear'}`);
        fail(at, `the bet slip covers the ${part}`);
      }
    };
    for (const vp of slipViews) {
      if (!(await raise.count())) break;
      await page.setViewportSize(vp);
      await page.waitForTimeout(250);
      await raise.first().click();
      await page.waitForTimeout(300);
      if (!(await page.locator('.bet-panel').count())) continue;
      await check(`${where} bet panel @${vp.tag}`, { table: true, shot: `bet-${variant}-${players}-${vp.tag}.png` });
      await judgeSlip(`${where} bet panel @${vp.tag}`, false);
      await page.locator('.bet-panel .amount-toggle').click();
      await page.waitForTimeout(200);
      await check(`${where} bet keypad @${vp.tag}`, { table: true, shot: `bet-keypad-${variant}-${players}-${vp.tag}.png` });
      await judgeSlip(`${where} bet keypad @${vp.tag}`, true);
      const small = await page.evaluate(() => [...document.querySelectorAll('.bet-panel button, .bet-panel [role=spinbutton], .bet-foot button')]
        .map((el) => [el.getAttribute('aria-label') || el.textContent.trim(), el.getBoundingClientRect()])
        .filter(([, r]) => r.width > 0 && (r.width < 43.5 || r.height < 43.5))
        .map(([n, r]) => `${n} ${Math.round(r.width)}×${Math.round(r.height)}`));
      for (const sm of small) fail(`${where} bet slip @${vp.tag}`, `under a finger's size: ${sm}`);
      await page.locator('.bet-cancel').click();
      await page.waitForTimeout(200);
    }
    await page.setViewportSize(phone);
    await page.waitForTimeout(250);
    const during = await tableRect();
    const until = Date.now() + 120_000;
    while (Date.now() < until && !(await page.locator('.result-line').count())) {
      await actOnce();
      await page.waitForTimeout(200);
    }
    if (await page.locator('.result-line').count()) {
      await check(`${where} settled @${phone.tag}`, { table: true, shot: `settled-${variant}-${players}-${phone.tag}.png` });
      let worst = 0;
      let worstParts = '';
      const watchUntil = Date.now() + 9000;
      while (Date.now() < watchUntil) {
        const r = await tableRect();
        const d = r && during ? Math.max(Math.abs(r.top - during.top), Math.abs(r.height - during.height), Math.abs(r.width - during.width)) : 0;
        if (d > worst) { worst = d; worstParts = `${during.parts} → ${r.parts}`; }
        await page.waitForTimeout(150);
      }
      if (worst > 1) fail(`${where} @${phone.tag}`, `the table moves ${Math.round(worst)}px between hands (${worstParts})`);
    } else {
      fail(where, `never saw the hand settle (${await stuckAt(`unsettled-${variant}-${players}.png`)})`);
    }
  }
}

// ---- Themes, on the last table ----
if (lastCode && MAIN_SHARD) {
  for (const theme of THEMES) {
    await page.setViewportSize({ width: 400, height: 780 });
    await page.goto(`${BASE}/me`);
    await page.waitForSelector('.theme-grid');
    await page.getByRole('radio', { name: new RegExp(`^${theme.replace('&', '\\&')}`) }).click();
    await page.goto(`${BASE}/r/${lastCode}`);
    await page.waitForSelector('.table-area');
    await page.waitForTimeout(800);
    await page.screenshot({ path: out(`theme-${theme.toLowerCase().replace(/[^a-z]+/g, '-')}.png`) });
  }
  await page.goto(`${BASE}/me`);
  await page.getByRole('radio', { name: /^Felt/ }).click();
}

// ---- Profile ----
if (MAIN_SHARD) await page.goto(`${BASE}/me`);
if (MAIN_SHARD) await page.waitForSelector('text=your profile');
for (const vp of MAIN_SHARD ? VIEWPORTS : []) {
  await page.setViewportSize(vp);
  await check(`profile @${vp.tag}`, { shot: `profile-${vp.tag}.png` });
}

// ---- Night report, from the last table ----
if (lastCode && MAIN_SHARD) {
  await page.setViewportSize({ width: 400, height: 780 });
  await page.goto(`${BASE}/r/${lastCode}`);
  await page.waitForSelector('.table-area');
  await page.locator('.menu-wrap button').first().click();
  await page.getByRole('button', { name: 'End the session' }).click();
  await page.waitForSelector('dialog.modal[open]');
  await check('end-night dialog @400x780', { shot: 'dialog-400x780.png' });
  await page.locator('dialog.modal .modal-actions .btn').filter({ hasText: 'End the session' }).click();
  const endBy = Date.now() + 90_000;
  while (Date.now() < endBy && (await page.locator('.report-hero').count()) === 0) {
    await actOnce();
    await page.waitForTimeout(250);
  }
  if (await page.locator('.report-hero').count()) {
    for (const vp of VIEWPORTS) {
      await page.setViewportSize(vp);
      await check(`report @${vp.tag}`, { shot: `report-${vp.tag}.png` });
    }
  } else {
    fail('report', 'the session never ended');
  }
}

await browser.close();

// ---- Summary ----
const byProblem = new Map();
for (const f of failures) {
  const [where, ...rest] = f.split(': ');
  const what = rest.join(': ');
  if (!byProblem.has(what)) byProblem.set(what, []);
  byProblem.get(what).push(where);
}
fs.writeFileSync(out('layout-audit.json'), JSON.stringify(failures, null, 2));
fs.writeFileSync(out('deals.json'), JSON.stringify(deals, null, 2));
if (failures.length === 0) {
  log('layout audit passed');
} else {
  log(`${failures.length} problems (${byProblem.size} distinct):`);
  for (const [what, wheres] of [...byProblem].sort((a, b) => b[1].length - a[1].length)) {
    console.log(`  ${what}  ×${wheres.length}  e.g. ${wheres.slice(0, 3).join('; ')}`);
  }
  process.exitCode = 1;
}
