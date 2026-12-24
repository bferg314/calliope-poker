// Decks end to end: the starter deck draws the table sharp at every size, a deck imports from the single-file .cards.json and from the .zip, a
// deck that is not french-52 is refused, and removing an imported copy of the starter
// brings the starter back. Classic is the default; Polyhymnia, picked, draws the board, colours
// the index tiles in its four suit colours, and is still chosen after a reload.
// Needs the server running with WEB_DIST pointing at packages/web/dist (see README).
//   BASE=http://localhost:3000 OUT=./shots EMBEDDED=deck.cards.json ZIP=deck.cards.zip BAD=other.cards.json node e2e/decks.mjs
// EMBEDDED must have deckId test-embedded-1 (PNG or SVG pictures, as data: URIs); ZIP may be the starter's own export.
// TWO_COLOUR=1 says EMBEDDED is a two-colour deck, whose tiles must stay as they are.
// CHANNEL picks an installed browser (chrome, msedge); EXE gives a browser path outright.
// DPR sets the device pixel ratio (default 2); DPR=1 shows what a standard desktop screen gets.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE ?? 'http://localhost:3000';
const OUT = process.env.OUT ?? '.';
const out = (n) => path.join(OUT, n);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const browser = await chromium.launch({
  channel: process.env.EXE ? undefined : process.env.CHANNEL || undefined,
  executablePath: process.env.EXE || undefined,
  headless: true,
});
const ctx = await browser.newContext({ viewport: { width: 400, height: 780 }, deviceScaleFactor: Number(process.env.DPR ?? 2) });
const page = await ctx.newPage();
const problems = [];
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
// The session check before Sit down answers 401 by design.
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('401')) problems.push(`console: ${m.text().slice(0, 200)}`); });

await page.goto(BASE + '/');
await page.getByRole('button', { name: 'Sit down' }).click();
await page.getByRole('button', { name: 'Got it' }).click();
await page.getByRole('button', { name: 'Open a table' }).click();
await page.getByRole('button', { name: 'Open the table' }).click();
await page.waitForURL(/\/r\/[A-Z0-9]+/);
const room = page.url();
await page.getByRole('button', { name: 'sit here' }).first().click();
await page.waitForTimeout(300);
for (const p of ['aggressive', 'calling station']) {
  await page.getByRole('button', { name: '+ bot' }).first().click();
  await page.getByRole('button', { name: p, exact: true }).click();
  await page.waitForTimeout(300);
}
await page.getByRole('button', { name: 'Deal the first hand' }).click();
await page.waitForSelector('.own-seat .card-art img');
await page.waitForTimeout(2000);

// The default deck is the first starter, classic; read its id rather than pin it, so swapping the deck needs no edit here.
const STARTER = JSON.parse(readFileSync(new URL('../public/decks/classic/deck.json', import.meta.url), 'utf8')).deckId;
// Every folder under public/decks is a starter deck.
const STARTERS = readdirSync(new URL('../public/decks/', import.meta.url), { withFileTypes: true }).filter((d) => d.isDirectory()).length;
const own = page.locator('.own-seat .card-art').first();
assert.equal(await own.getAttribute('data-deck'), STARTER, 'own card drawn from the starter deck');
const backs = page.locator('.seat .card-art.card-back');
if (await backs.count()) assert.equal(await backs.first().getAttribute('data-deck'), STARTER, 'face-down seat cards use the deck back');

/**
 * Every deck card draws sharp: an SVG as it is, a PNG from a rendition at exactly its
 * on-screen device-pixel size.
 */
async function assertCrisp(label) {
  const exact = () =>
    [...document.querySelectorAll('.card-art img')].every((i) => {
      if (!i.complete || !i.naturalWidth) return false;
      return i.parentElement.dataset.picture === 'vector' || i.naturalWidth === Math.round(i.getBoundingClientRect().width * devicePixelRatio);
    });
  await page.waitForFunction(exact, undefined, { timeout: 5000 }).catch(() => {});
  const cards = await page.$$eval('.card-art img', (imgs) =>
    imgs.map((i) => ({
      picture: i.parentElement.dataset.picture,
      natural: i.naturalWidth,
      drawn: Math.round(i.getBoundingClientRect().width * devicePixelRatio),
    })),
  );
  const off = cards.filter((c) => !c.natural || (c.picture === 'png' && c.natural !== c.drawn));
  assert.equal(off.length, 0, `${label}: every card drawn sharp (${JSON.stringify(off.slice(0, 3))})`);
  const vectors = cards.filter((c) => c.picture === 'vector').length;
  log(`${label}: ${cards.length} cards, ${vectors} from SVG, ${cards.length - vectors} from exact-size PNG renditions`);
  return { vectors, total: cards.length };
}
const table = await assertCrisp('phone table');
assert.equal(table.vectors, table.total, 'the starter deck draws from its SVGs');
await page.screenshot({ path: out('decks-01-table-phone.png') });
log('phone table: drawn from the starter deck');

/**
 * Call along until the flop, and only the flop, is out and it is our turn, so the table holds still.
 * A hand that gets past the flop first is played on to the next one. Buys back in when out of chips. Running out of time is a failure.
 */
async function playToFlop(label) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const rebuy = page.getByRole('button', { name: /^Re-buy [\d,]+ chips$/ });
    if (await rebuy.count()) {
      await rebuy.first().click().catch(() => {});
      await page.locator('dialog.modal[open]').getByRole('button', { name: 'Re-buy', exact: true }).click({ timeout: 3000 }).catch(() => {});
    }
    // Our turn and the board, read in one look, so neither can change in between.
    const board = await page.evaluate(() => (document.querySelector('.action-bar .btn-ink:not([disabled])')
      ? document.querySelectorAll('.board .card:not(.card-back)').length
      : null));
    if (board === 3) return;
    if (board !== null) {
      const call = page.locator('.action-bar .btn-ink:not([disabled])');
      await call.first().click().catch(() => {});
    }
    await page.waitForTimeout(300);
  }
  assert.fail(`${label}: no flop on our turn within 90 seconds`);
}

/**
 * The board is a flop: exactly three face-up cards, each a decoded picture from this deck's own
 * folder. Returns their URLs.
 */
async function assertFlopFrom(folder, deckId, label) {
  await page.waitForFunction(() => document.querySelectorAll('.board .card-art img').length >= 3, undefined, { timeout: 10_000 });
  const board = await page.$$eval('.board .card:not(.card-back)', (els) => Promise.all(els.map(async (el) => {
    const img = el.querySelector('img');
    if (!img) return { deck: null, src: '', decoded: false }; // an index tile, not a picture
    const decoded = await img.decode().then(() => img.naturalWidth > 0, () => false);
    return { deck: el.dataset.deck, src: img.currentSrc, decoded };
  })));
  assert.equal(board.length, 3, `${label}: exactly three face-up board cards`);
  const from = new URL(`/decks/${folder}/cards/`, BASE).href;
  assert.ok(board.every((c) => c.src.startsWith(from)), `${label}: every board picture's URL is under ${from} (${JSON.stringify(board)})`);
  assert.ok(board.every((c) => c.deck === deckId && c.decoded), `${label}: every board picture decoded, from the chosen deck (${JSON.stringify(board)})`);
  log(`${label}: ${board.length} board pictures decoded, from ${from}`);
  return board.map((c) => c.src);
}

/** The computed colour of the index tiles in the rules' hand chart, which shows every suit. */
async function tileColours() {
  await page.locator('.game-strip .game-help').click();
  await page.waitForSelector('.game-guide-ranks .card-tile');
  const seen = await page.$$eval('.game-guide-ranks .card-tile', (els) => {
    const out = {};
    for (const el of els) {
      const suit = /of (\w+)/.exec(el.getAttribute('aria-label'))?.[1] ?? 'joker';
      const inks = [getComputedStyle(el).color, getComputedStyle(el.querySelector('.pip')).fill];
      out[suit] = [...new Set([...(out[suit] ?? []), ...inks])];
    }
    return out;
  });
  await page.locator('dialog.modal[open]').getByRole('button', { name: 'Done' }).click();
  return seen;
}
const INK = ['rgb(27, 26, 23)'];
const RED = ['rgb(179, 38, 30)'];
const TWO_INKS = { spades: INK, clubs: INK, hearts: RED, diamonds: RED };

// Board cards are the smallest face-up cards on a phone.
await playToFlop('phone flop');
await assertFlopFrom('classic', STARTER, 'phone flop');
await page.waitForTimeout(800);
await assertCrisp('phone flop');
await page.screenshot({ path: out('decks-01b-flop-phone.png') });

await page.setViewportSize({ width: 1280, height: 820 });
await page.waitForTimeout(800);
await assertCrisp('wide table');
await page.screenshot({ path: out('decks-02-table-wide.png') });
await page.setViewportSize({ width: 400, height: 780 });

assert.deepEqual(await tileColours(), TWO_INKS, 'tiles keep their two inks under Classic');

// Polyhymnia, picked: its board, its four suit colours on the tiles, and all of it again after a reload.
const POLYHYMNIA = JSON.parse(readFileSync(new URL('../public/decks/polyhymnia/deck.json', import.meta.url), 'utf8')).deckId;
const pick = async (name) => {
  await page.goto(BASE + '/me');
  await page.getByRole('radiogroup', { name: 'Deck' }).getByRole('radio', { name }).click();
  await page.waitForFunction((n) => document.querySelector('.deck-swatch.on .name')?.textContent === n, name);
};
await page.goto(BASE + '/me');
await page.waitForSelector('.deck-grid .deck-swatch.on');
assert.equal(await page.locator('.deck-swatch.on .name').textContent(), await page.locator('.deck-swatch').first().locator('.name').textContent(), 'a new player has the first deck');
assert.equal(await page.locator('.deck-swatch').last().locator('.name').textContent(), 'Polyhymnia', 'Polyhymnia is listed last');
await pick('Polyhymnia');
await page.goto(room);
await playToFlop('Polyhymnia flop');
const flop = await assertFlopFrom('polyhymnia', POLYHYMNIA, 'Polyhymnia flop');
await page.waitForTimeout(800);
await page.screenshot({ path: out('decks-06-polyhymnia-flop.png') });
await page.reload();
assert.deepEqual(await assertFlopFrom('polyhymnia', POLYHYMNIA, 'Polyhymnia flop after a reload'), flop, 'the same three pictures after a reload');
assert.equal(await own.getAttribute('data-deck'), POLYHYMNIA, 'own cards from Polyhymnia after a reload');
await assertCrisp('Polyhymnia');
assert.deepEqual(
  await tileColours(),
  { spades: INK, hearts: ['rgb(168, 35, 28)'], diamonds: ['rgb(31, 90, 166)'], clubs: ['rgb(46, 122, 58)'] },
  "tiles take Polyhymnia's suit colours",
);
await page.goto(BASE + '/me');
await page.waitForSelector('.deck-grid .deck-swatch.on');
await page.locator('.deck-grid').scrollIntoViewIfNeeded();
await page.screenshot({ path: out('decks-07-picker-polyhymnia.png') });
// Back to the default, which is where a player who never chose stands.
await pick(await page.locator('.deck-swatch').first().locator('.name').textContent());
await page.goto(room);
await page.waitForSelector(`.own-seat .card-art[data-deck="${STARTER}"]`);
assert.deepEqual(await tileColours(), TWO_INKS, 'tiles go back to two inks with Classic');

// The picker, and imports.
await page.goto(BASE + '/me');
await page.waitForSelector('.deck-grid .deck-swatch.on');
await page.locator('.deck-grid').scrollIntoViewIfNeeded();
await page.screenshot({ path: out('decks-03-picker.png') });
assert.equal(await page.locator('.deck-swatch').count(), STARTERS, 'every starter deck listed');

const input = page.locator('input[type=file]');
if (process.env.BAD) {
  await input.setInputFiles(process.env.BAD);
  await page.waitForSelector('.error[role=alert]');
  log('refused:', await page.locator('.error[role=alert]').textContent());
}
if (process.env.EMBEDDED) {
  await input.setInputFiles(process.env.EMBEDDED);
  await page.waitForSelector('[role=status]');
  log('embedded:', await page.locator('[role=status]').first().textContent());
  assert.equal(await page.locator('.deck-swatch').count(), STARTERS + 1, 'imported deck listed after the starters');
  assert.equal(await page.locator('.deck-swatch.on .name').textContent(), await page.locator('.deck-swatch').nth(STARTERS).locator('.name').textContent(), 'imported deck becomes active');
  await page.screenshot({ path: out('decks-04-imported.png') });
  await page.goto(room);
  await page.waitForSelector('.own-seat .card-art img');
  assert.equal(await page.locator('.own-seat .card-art').first().getAttribute('data-deck'), 'test-embedded-1', 'table draws the imported deck');
  log('table draws the imported deck');
  if (process.env.TWO_COLOUR) assert.deepEqual(await tileColours(), TWO_INKS, 'an imported two-colour deck leaves the tiles alone');
  // It survives a reload.
  await page.reload();
  await page.waitForSelector('.own-seat .card-art[data-deck="test-embedded-1"]', { timeout: 5000 });
  await assertCrisp('imported deck');
  log('imported deck still chosen after reload');
  await page.goto(BASE + '/me');
  await page.waitForSelector('.deck-swatch.on');
}
if (process.env.ZIP) {
  const before = await page.locator('.deck-swatch').count();
  await input.setInputFiles(process.env.ZIP);
  await page.waitForFunction(() => document.querySelector('[role=status]')?.textContent?.includes('Classic'));
  log('zip:', await page.locator('[role=status]').first().textContent());
  assert.equal(await page.locator('.deck-swatch').count(), before, 'an imported copy of the starter stands in for it');
  await page.screenshot({ path: out('decks-05-zip.png') });
  // Remove the copy: the starter comes back and is chosen again.
  await page.locator('.deck-swatch.on .deck-remove').click();
  await page.locator('dialog.modal .modal-actions .btn').filter({ hasText: 'Remove' }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('.deck-swatch.on .deck-foot')].every((f) => !f.textContent.includes('remove')));
  log('removed the copy; starter chosen again');
}

await browser.close();
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
log('ok');
