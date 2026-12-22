// Checks how a split pot looks, at real tables in a real browser. Scripted
// players call every hand down until each kind of result has come up: a high
// and a low won by two players, a scoop with two different hands, a pot with no
// low, a player quartered, and a side pot that went another way. Each is looked
// at on a phone and a desktop: the winning cards sit in one row or two, clear of
// the board and every seat; the seats say who won what; the review names both
// halves; and the hand list and the report tell it in the same words.
//
// Needs a server in test mode (CALLIOPE_TEST_MODE=1), and changes nothing on it
// but its own tables.
//   BASE=http://127.0.0.1:3100 OUT=./shots [GAMES=omaha8,stud8] [PLAYERS=3,6,8] [EXE=/path/to/chrome] node e2e/hi-lo.mjs
import { chromium } from 'playwright';
import path from 'node:path';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3100';
const OUT = process.env.OUT ?? '.';
const GAMES = (process.env.GAMES ?? 'omaha8,stud8').split(',');
const PLAYERS = (process.env.PLAYERS ?? '3,6,8').split(',').map(Number);
const SEED = process.env.SEED ?? 'hi-lo';
const MAX_HANDS = 80;
const SIZES = [{ width: 360, height: 640 }, { width: 390, height: 844 }, { width: 1280, height: 800 }];
const NAMES = ['Bryony', 'Ann', 'Bob', 'Cid', 'Dot', 'Eve', 'Fay', 'Gus', 'Hal'];
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
let failures = 0;
const check = (label, ok, detail = '') => {
  if (!ok || process.env.VERBOSE) log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

async function api(method, url, token, body) {
  const res = await fetch(BASE + url, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${await res.text()}`);
  return res.json();
}

/** A player with a socket and no browser: it keeps the last snapshot it was sent. */
async function player(name, code, token) {
  const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/ws/rooms/${code}?token=${token}`);
  const p = { name, token, room: null, send: (m) => ws.send(JSON.stringify(m)), close: () => ws.close() };
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(String(data));
    if (m.type === 'snapshot') p.room = m.room;
    if (m.type === 'error') p.refused = true;
  };
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('no socket')); });
  return p;
}

const until = async (what, fn, ms = 10_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const got = fn();
    if (got) return got;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`gave up waiting for ${what}`);
};

/** What kind of result this is, or null for one there is nothing new to see in. */
function kindOf(results) {
  if (!results.showdown) return null;
  const [main, ...sides] = results.pots;
  const one = (s) => s.winners.length === 1;
  const same = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
  if (sides.length > 0) return sides.some((p) => !same(p.winners, main.winners)) ? 'side-pot' : null;
  if (main.sides.length === 1) {
    const [s] = main.sides;
    if (s.side !== 'both') return one(s) ? 'no-low' : null;
    const seat = s.winners[0];
    return one(s) && !same(results.hands[seat].cards, results.seconds[seat].cards) ? 'scoop' : null;
  }
  const [high, low] = main.sides;
  if (one(high) && one(low)) return 'two-winners';
  return low.winners.some((w) => high.winners.includes(w)) ? 'quartered' : null;
}

const browser = await chromium.launch({
  channel: process.env.EXE ? undefined : process.env.CHANNEL || undefined, executablePath: process.env.EXE || undefined, headless: true,
});

/** Anything the result touches that it should not, run in the page. */
function crowding() {
  const box = (el) => el.getBoundingClientRect();
  const over = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
  const out = [];
  const result = document.querySelector('.result-review');
  if (!result) return ['no result'];
  const parts = [...result.querySelectorAll('.result-hand .up-slot, .result-side, .result-line')].filter((el) => box(el).width > 2);
  const others = [...document.querySelectorAll('.table-area .seat-card, .board .cards, .middle .pot, .own-seat, .action-bar, .game-strip')];
  for (const p of parts) for (const o of others) if (over(box(p), box(o))) { out.push(`${p.className} over ${o.className}`); }
  for (const p of parts) if (box(p).left < 0 || box(p).right > innerWidth || box(p).bottom > innerHeight) out.push(`${p.className} off the screen`);
  for (const line of result.querySelectorAll('.result-line')) if (box(line).width > 2 && line.scrollHeight > line.clientHeight + 1) out.push('the result line is cut short');
  for (const row of result.querySelectorAll('.result-hand')) {
    const slots = [...row.querySelectorAll('.up-slot')].map(box);
    for (let i = 1; i < slots.length; i++) if (slots[i].left - slots[i - 1].left < 13) { out.push('winning cards overlap past reading'); break; }
  }
  for (const d of document.querySelectorAll('.seat-card .win-delta')) {
    const seat = d.closest('.seat-card');
    if (box(d).right > box(seat).right + 1 || d.scrollWidth > d.clientWidth + 1) out.push(`"${d.textContent}" spills out of ${seat.getAttribute('aria-label')}`);
    if (box(d).height > 26) out.push(`"${d.textContent}" wraps in ${seat.getAttribute('aria-label')}`);
  }
  const shared = document.querySelector('.shared-card');
  if (shared) for (const o of others) if (!o.contains(shared) && over(box(shared), box(o))) out.push(`the shared card is over ${o.className}`);
  if (document.documentElement.scrollWidth > innerWidth) out.push('the page scrolls sideways');
  return [...new Set(out)];
}

async function table(game, count) {
  const users = [];
  for (const name of NAMES.slice(0, count)) users.push({ name, ...(await api('POST', '/api/auth/new', null, { name })) });
  const host = users[0];
  const made = await api('POST', '/api/rooms', host.token, {
    settings: {
      variantMode: { kind: 'locked', variantId: game }, autoDeal: false, settleSeconds: 2, actionSeconds: 600,
      // Short stacks, so that somebody is all in before long and there are side pots.
      chips: { buyInValue: 0, currency: '$', buyInChips: 400, denominations: [{ value: 5, label: 'red', color: '#c0392b' }, { value: 25, label: 'green', color: '#27ae60' }, { value: 100, label: 'black', color: '#2c3e50' }] },
    },
  });
  const code = made.code ?? made.room?.code;
  await api('POST', `/api/test/rooms/${code}/seed`, host.token, { seed: `${SEED}:${game}:${count}` });
  const players = [];
  for (const u of users) {
    if (u !== host) await api('POST', `/api/rooms/${code}/join`, u.token, {});
    players.push(await player(u.name, code, u.token));
  }
  for (const [i, p] of players.entries()) {
    await until('a snapshot', () => p.room);
    if (p.room.table.seats[i]?.playerId !== users[i].user.id) p.send({ type: 'sit', seat: i });
    await until(`${p.name}'s seat`, () => p.room.table.seats.some((s) => s?.playerId === users[i].user.id));
  }
  return { code, players, host: players[0] };
}

/** Everyone calls; now and then somebody raises, so the stacks drift apart. */
async function playHand(t, n) {
  if (n === 0) {
    t.host.send({ type: 'host', command: { kind: 'start' } });
    await until('the start', () => t.host.room.phase === 'playing');
  }
  await until('the last hand to clear', () => !t.host.room.table.hand);
  t.host.send({ type: 'host', command: { kind: 'deal' } });
  const before = n;
  await until('the deal', () => t.host.room.table.hand && t.host.room.table.hand.number > before && t.host.room.table.hand.stage !== 'settled');
  for (let step = 0; ; step++) {
    const hand = t.host.room.table.hand;
    if (hand.stage === 'settled') return hand;
    const actor = hand.round.actor;
    const p = t.players[actor];
    const moved = (h) => h.stage === 'settled' || h.log.length !== hand.log.length;
    await until('a turn', () => p.room.table.hand?.round?.actor === actor && p.room.table.hand.log.length === hand.log.length);
    const { currentBet } = hand.round;
    const canCheck = hand.players[actor].streetBet >= currentBet;
    const plain = { type: canCheck ? 'check' : 'call' };
    if ((n * 7 + step * 3 + actor) % 4 === 0) {
      // Fixed limit, so there is one size to name. A raise the rules refuse becomes a call.
      const size = hand.streetIndex >= 2 ? 20 : 10;
      p.refused = false;
      p.send({ type: 'action', action: { type: currentBet > 0 ? 'raise' : 'bet', to: currentBet + size } });
      await until('the raise', () => p.refused || moved(t.host.room.table.hand));
      if (!p.refused) continue;
    }
    p.send({ type: 'action', action: plain });
    await until('the action', () => moved(t.host.room.table.hand));
  }
}

// Hands are two seconds apart, so the tables play side by side.
await Promise.all(GAMES.flatMap((game) => PLAYERS.map((count) => audit(game, count))));
await browser.close();
log(failures ? `${failures} failure(s)` : 'all good');
process.exit(failures ? 1 : 0);

async function audit(game, count) {
  {
    const where = `${game}, ${count} players`;
    const t = await table(game, count);
    const ctx = await browser.newContext({ viewport: SIZES[0], deviceScaleFactor: 2 });
    await ctx.addCookies([{ name: 'calliope_session', value: t.host.token, url: BASE }]);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => check(`${where}: no page errors`, false, e.message));
    await page.goto(`${BASE}/r/${t.code}`);
    const seen = new Map();
    const told = new Map();
    const wanted = count > 2 ? 5 : 3;
    for (let n = 0; n < MAX_HANDS && seen.size < wanted; n++) {
      const hand = await playHand(t, n);
      const kind = kindOf(hand.results);
      if (kind && !seen.has(kind)) {
        seen.set(kind, hand.number);
        // Hold the result on the table while it is looked at.
        t.host.send({ type: 'host', command: { kind: 'set-settings', settings: { settleSeconds: 60 } } });
        const at = `${where}, ${kind}`;
        await page.waitForSelector('.result-review');
        for (const size of SIZES) {
          await page.setViewportSize(size);
          // The "+60" fades with time; hold it to be looked at.
          await page.addStyleTag({ content: '.win-delta { animation: none !important; }' });
          await page.waitForTimeout(700);
          for (const p of await page.evaluate(crowding)) check(`${at} @${size.width}`, false, p);
          await page.screenshot({ path: path.join(OUT, `hilo-${game}-${count}-${kind}-${size.width}.png`) });
        }
        const rows = await page.locator('.result-hand').count();
        if (kind === 'two-winners' || kind === 'scoop') check(`${at}: two rows`, rows === 2, `${rows}`);
        if (kind === 'no-low') check(`${at}: one row`, rows === 1, `${rows}`);
        const line = await page.locator('.result-line').first().textContent();
        told.set(hand.number, line);
        const deltas = await page.locator('.win-delta').allInnerTexts();
        check(`${at}: the seats say what was won`, kind === 'side-pot' || kind === 'quartered' || deltas.every((d) => /high|low|scoop/.test(d)), deltas.join(' | '));
        await page.locator('.result-review').click();
        await page.waitForSelector('.hand-review');
        const review = await page.locator('.hand-review').innerText();
        check(`${at}: the review names the halves`, kind === 'side-pot' ? /Main pot \d[\s\S]*Side pot 1 \d/.test(review) && /High|No low/.test(review) : kind === 'no-low' ? /No low, so the high takes it all/.test(review) : kind === 'scoop' ? /High and low \d/.test(review) : /High \d[\s\S]*Low \d/.test(review));
        for (const size of [SIZES[2], SIZES[0]]) {
          await page.setViewportSize(size);
          await page.waitForTimeout(150);
          await page.screenshot({ path: path.join(OUT, `hilo-${game}-${count}-${kind}-review-${size.width}.png`) });
        }
        await page.locator('dialog').getByRole('button', { name: 'Done' }).click();
        t.host.send({ type: 'host', command: { kind: 'set-settings', settings: { settleSeconds: 2 } } });
        log(`${at}: hand ${hand.number}, "${line}", ${deltas.map((d) => d.trim()).join(' | ')}`);
      }
      for (const [i, p] of t.players.entries()) if (t.host.room.table.seats[i].stack === 0) p.send({ type: 'rebuy' });
      await until('the re-buys', () => t.host.room.table.seats.every((s) => !s || s.stack > 0));
    }
    log(`${where}: saw ${[...seen.keys()].join(', ')}`);
    for (const k of ['two-winners', 'scoop', 'no-low']) check(`${where}: a ${k} hand came up`, seen.has(k));

    // The hand list and the report say it in the same words the table did.
    t.host.send({ type: 'host', command: { kind: 'end-night' } });
    await page.goto(`${BASE}/r/${t.code}`).catch(() => {});
    await page.waitForSelector('.hand-history-list', { timeout: 10_000 });
    const more = page.getByRole('button', { name: /^Show all/ });
    if (await more.count()) await more.click();
    for (const [number, line] of told) {
      const row = page.locator('.hand-history-row').filter({ has: page.locator('.num', { hasText: new RegExp(`^Hand ${number}$`) }) });
      const said = await row.locator('.who').innerText();
      check(`${where}: hand ${number} reads the same in the list`, said === line, `${said} / ${line}`);
    }
    await page.screenshot({ path: path.join(OUT, `hilo-${game}-${count}-report-360.png`), fullPage: true });
    for (const p of t.players) p.close();
    await ctx.close();
  }
}
