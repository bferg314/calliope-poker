// Checks a table that plays its games in turn, at real tables in a real browser.
// Scripted players fold every hand of HORSE while a person watches on a phone
// and a desktop: the strip names the game, the hands left and what is next,
// is never cut short, and never moves the table. Then the host changes the
// settings under a hand, eight players skip a game that seats six, the host
// builds a list in the settings, and solo deals HORSE.
//
// Needs a server in test mode (CALLIOPE_TEST_MODE=1), and changes nothing on it
// but its own tables.
//   BASE=http://127.0.0.1:3100 OUT=./shots [EXE=/path/to/chrome] node e2e/rotation.mjs
import { chromium } from 'playwright';
import path from 'node:path';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3100';
const OUT = process.env.OUT ?? '.';
const SIZES = [{ width: 360, height: 640 }, { width: 390, height: 844 }, { width: 844, height: 390 }, { width: 1280, height: 800 }];
const NAMES = ['Bryony', 'Ann', 'Bob', 'Cid', 'Dot', 'Eve', 'Fay', 'Gus'];
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
let failures = 0;
const check = (label, ok, detail = '') => {
  if (!ok || process.env.VERBOSE) log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

const limit = (variantId) => ({ variantId, betting: 'fixed-limit' });
const HORSE = [limit('holdem'), limit('omaha8'), limit('razz'), limit('stud7'), limit('stud8')];
const EIGHT = [limit('draw27'), ...HORSE, { variantId: 'holdem', betting: 'no-limit' }, { variantId: 'omaha', betting: 'pot-limit' }];
const TITLE = { holdem: "Texas Hold'em", omaha8: 'Omaha Hi-Lo', razz: 'Razz', stud7: 'Seven-card Stud', stud8: 'Stud Hi-Lo' };

async function api(method, url, token, body) {
  const res = await fetch(BASE + url, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${await res.text()}`);
  return res.json();
}

async function player(name, code, token) {
  const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/ws/rooms/${code}?token=${token}`);
  const p = { name, token, room: null, send: (m) => ws.send(JSON.stringify(m)), close: () => ws.close() };
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(String(data));
    if (m.type === 'snapshot') p.room = m.room;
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

const browser = await chromium.launch({
  channel: process.env.EXE ? undefined : process.env.CHANNEL || undefined, executablePath: process.env.EXE || undefined, headless: true,
});

async function pageFor(token, size, where) {
  const ctx = await browser.newContext({ viewport: size, deviceScaleFactor: 2 });
  await ctx.addCookies([{ name: 'calliope_session', value: token, url: BASE }]);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => check(`${where}: no page errors`, false, e.message));
  return page;
}

async function table(count, settings) {
  const users = [];
  for (const name of NAMES.slice(0, count)) users.push({ name, ...(await api('POST', '/api/auth/new', null, { name })) });
  const made = await api('POST', '/api/rooms', users[0].token, { settings: { autoDeal: false, settleSeconds: 2, actionSeconds: 600, ...settings } });
  const code = made.code ?? made.room?.code;
  const players = [];
  for (const [i, u] of users.entries()) {
    if (i > 0) await api('POST', `/api/rooms/${code}/join`, u.token, {});
    const p = await player(u.name, code, u.token);
    players.push(p);
    await until('a snapshot', () => p.room);
    if (p.room.table.seats[i]?.playerId !== u.user.id) p.send({ type: 'sit', seat: i });
    await until(`${p.name}'s seat`, () => p.room.table.seats.some((s) => s?.playerId === u.user.id));
  }
  return { code, players, host: players[0] };
}

const set = (t, settings) => t.host.send({ type: 'host', command: { kind: 'set-settings', settings } });

async function deal(t) {
  await until('the last hand to clear', () => !t.host.room.table.hand);
  t.host.send({ type: 'host', command: { kind: 'deal' } });
  return until('the deal', () => { const h = t.host.room.table.hand; return h && h.stage !== 'settled' ? h : null; });
}

async function foldOut(t) {
  while (t.host.room.table.hand && t.host.room.table.hand.stage !== 'settled') {
    const h = t.host.room.table.hand;
    t.players[h.round.actor].send({ type: 'action', action: { type: 'fold' } });
    await until('the fold', () => t.host.room.table.hand?.log.length !== h.log.length);
  }
}

/** The strip as the page draws it: its words, anything cut short, and where the table starts under it. */
const strip = () => {
  const el = document.querySelector('.game-strip');
  const cut = [...el.querySelectorAll('.game-name, .game-sub, .game-rotation')].filter((x) => x.scrollWidth > x.clientWidth + 1).map((x) => x.textContent);
  const area = document.querySelector('.table-main')?.getBoundingClientRect();
  // The own seat's note ("Waiting for Ann") sits on the strip's rule on a phone's side.
  const text = document.querySelector('.rotation-left')?.getBoundingClientRect();
  for (const note of document.querySelectorAll('.own-note *')) {
    const b = note.getBoundingClientRect();
    if (text && b.width > 2 && Math.min(b.right, text.right) - Math.max(b.left, text.left) > 1 && Math.min(b.bottom, text.bottom) - Math.max(b.top, text.top) > 1) cut.push(`"${note.textContent}" is over it`);
  }
  return {
    title: el.querySelector('.game-name').textContent,
    sub: el.querySelector('.game-sub')?.textContent ?? '',
    left: el.querySelector('.rotation-left')?.textContent ?? '',
    cut, top: area ? Math.round(area.top) : null, wide: document.documentElement.scrollWidth > innerWidth || el.scrollWidth > el.clientWidth + 1,
  };
};

async function horse() {
  const t = await table(2, { variantMode: { kind: 'rotation', games: HORSE, every: 'orbit' }, ante: 1 });
  const pages = [];
  for (const size of SIZES) {
    const page = await pageFor(t.host.token, size, `HORSE @${size.width}`);
    await page.goto(`${BASE}/r/${t.code}`);
    pages.push({ size, page, tops: new Set() });
  }
  for (const { page, size } of pages) {
    await page.waitForSelector('.game-strip');
    check(`lobby @${size.width}: the strip says HORSE`, (await page.evaluate(strip)).title === 'HORSE');
  }
  t.host.send({ type: 'host', command: { kind: 'start' } });
  await until('the start', () => t.host.room.phase === 'playing');
  for (let n = 0; n < 11; n++) {
    const hand = await deal(t);
    const at = Math.floor(n / 2) % 5;
    const game = HORSE[at].variantId;
    const next = TITLE[HORSE[(at + 1) % 5].variantId].replace('Texas ', '');
    const left = n % 2 === 0 ? `2 hands left, then ${next}` : `last hand, then ${next}`;
    check(`hand ${n + 1}: deals ${game}`, hand.variantId === game && hand.betting === 'fixed-limit', `${hand.variantId} ${hand.betting}`);
    for (const { page, size, tops } of pages) {
      const where = `hand ${n + 1} @${size.width}`;
      await page.waitForFunction((title) => document.querySelector('.game-strip .game-name')?.textContent === title, TITLE[game], { timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(60);
      const s = await page.evaluate(strip);
      check(`${where}: the strip names the game`, s.title === TITLE[game], s.title);
      check(`${where}: and the hands left and the next game`, s.left === left, `${s.left} / ${left}`);
      check(`${where}: nothing is cut short`, s.cut.length === 0 && !s.wide, s.cut.join(' | '));
      tops.add(s.top);
      if (n < 10 && n % 2 === 0) await page.screenshot({ path: path.join(OUT, `rotation-${game}-${size.width}.png`) });
    }
    await foldOut(t);
    await until('the table to clear', () => !t.host.room.table.hand);
    for (const { page, tops } of pages) { await page.waitForTimeout(40); tops.add((await page.evaluate(strip)).top); }
  }
  for (const { size, tops } of pages) check(`HORSE @${size.width}: the strip never moves the table`, tops.size === 1, [...tops].join(', '));

  // The host changes everything under a hand; the hand plays on as it was dealt.
  const hand = await deal(t);
  set(t, { variantMode: { kind: 'locked', variantId: 'badugi' }, betting: 'no-limit', ante: 9 });
  await until('the settings', () => t.host.room.settings.variantMode.kind === 'locked');
  const now = t.host.room.table.hand;
  check('settings under a hand: the hand is as it was', now.number === hand.number && now.variantId === hand.variantId && now.betting === hand.betting && now.stakes.ante === hand.stakes.ante);
  for (const { page, size } of pages) {
    await page.waitForFunction(() => !document.querySelector('.game-rotation'));
    const s = await page.evaluate(strip);
    check(`settings under a hand @${size.width}: the strip still names it`, s.title === TITLE[hand.variantId] && s.sub === 'fixed limit', `${s.title}, ${s.sub}`);
    await page.screenshot({ path: path.join(OUT, `rotation-changed-${size.width}.png`) });
  }
  await foldOut(t);
  check('settings under a hand: the next one is the new game', (await deal(t)).variantId === 'badugi');
  for (const { page } of pages) await page.context().close();
  for (const p of t.players) p.close();
  log('HORSE done');
}

async function skipping() {
  const t = await table(8, { variantMode: { kind: 'rotation', games: EIGHT, every: 8 } });
  const pages = [];
  for (const size of SIZES) {
    const page = await pageFor(t.host.token, size, `skip @${size.width}`);
    await page.goto(`${BASE}/r/${t.code}`);
    await page.waitForSelector('.game-strip');
    pages.push({ size, page });
  }
  t.host.send({ type: 'host', command: { kind: 'start' } });
  await until('the start', () => t.host.room.phase === 'playing');
  const hand = await deal(t);
  check('eight players: 2-7 Triple Draw is skipped', hand.variantId === 'holdem' && hand.betting === 'fixed-limit', hand.variantId);
  for (const { page, size } of pages) {
    await page.waitForFunction(() => document.querySelector('.game-name')?.textContent === "Texas Hold'em");
    await page.waitForTimeout(1500);
    const s = await page.evaluate(strip);
    check(`skip @${size.width}: the table says which`, s.sub === '2-7 Triple Draw skipped', s.sub);
    check(`skip @${size.width}: nothing is cut short`, s.cut.length === 0 && !s.wide, s.cut.join(' | '));
    await page.screenshot({ path: path.join(OUT, `rotation-skip-${size.width}.png`) });
  }
  // The longest names there are, then a list where nothing fits.
  await foldOut(t);
  set(t, { variantMode: { kind: 'rotation', games: [limit('holdem'), { variantId: 'holdem', betting: 'pot-limit' }], every: 8 } });
  await deal(t);
  for (const { page, size } of pages) {
    await page.waitForFunction(() => /Pot-limit Hold'em$/.test(document.querySelector('.rotation-left')?.textContent ?? ''));
    const s = await page.evaluate(strip);
    check(`long names @${size.width}: nothing is cut short`, s.cut.length === 0 && !s.wide, s.cut.join(' | '));
  }
  await foldOut(t);
  await until('the table to clear', () => !t.host.room.table.hand);
  set(t, { variantMode: { kind: 'rotation', games: [limit('draw27'), limit('badugi')], every: 8 } });
  for (const { page, size } of pages) {
    const said = await page.waitForSelector('.seat-block', { timeout: 4000 }).then((x) => x.textContent(), () => '');
    check(`nothing fits @${size.width}: the table waits and says why`, said === 'These games seat six at most; two players need to sit out.', said);
    await page.screenshot({ path: path.join(OUT, `rotation-blocked-${size.width}.png`) });
    await page.context().close();
  }
  for (const p of t.players) p.close();
  log('skipping done');
}

async function settings() {
  for (const size of [SIZES[0], SIZES[3]]) {
    const where = `settings @${size.width}`;
    const t = await table(1, {});
    const page = await pageFor(t.host.token, size, where);
    await page.goto(`${BASE}/r/${t.code}`);
    await page.getByLabel('Games in turn').check();
    check(`${where}: starts from HORSE`, (await page.locator('.rotation-list li').count()) === 5);
    await page.getByRole('button', { name: '8-game', exact: true }).click();
    check(`${where}: 8-game lists eight`, (await page.locator('.rotation-list li').count()) === 8);
    await page.locator('.rotation-editor').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(OUT, `rotation-settings-${size.width}.png`), fullPage: true });
    const wide = await page.evaluate(() => {
      const out = [...document.querySelectorAll('.rotation-list select')].filter((x) => x.getBoundingClientRect().width < 90).length;
      return { sideways: document.documentElement.scrollWidth > innerWidth, narrow: out };
    });
    check(`${where}: fits`, !wide.sideways && wide.narrow === 0, JSON.stringify(wide));
    await page.getByRole('button', { name: 'HORSE', exact: true }).click();
    await page.getByRole('button', { name: 'Move Razz up' }).click();
    await page.getByRole('button', { name: 'Remove Seven-card Stud' }).click();
    await page.getByLabel('Betting for game 1').selectOption('no-limit');
    await page.getByRole('button', { name: '+ game' }).click();
    await page.getByLabel('Game 5', { exact: true }).selectOption('omaha');
    await page.getByLabel('Eight hands each').check();
    await page.getByRole('button', { name: /^Save/ }).first().click();
    const want = { kind: 'rotation', every: 8, games: [{ variantId: 'holdem', betting: 'no-limit' }, limit('razz'), limit('omaha8'), limit('stud8'), { variantId: 'omaha', betting: 'pot-limit' }] };
    await until('the save', () => t.host.room.settings.variantMode.kind === 'rotation').catch(() => {});
    check(`${where}: a host's own list is saved`, JSON.stringify(Object.entries(t.host.room.settings.variantMode).sort()) === JSON.stringify(Object.entries(want).sort()), JSON.stringify(t.host.room.settings.variantMode));
    await page.waitForFunction(() => document.querySelector('.game-strip .game-name')?.textContent === 'Rotation of 5', null, { timeout: 4000 }).catch(() => {});
    check(`${where}: the strip names the list`, (await page.evaluate(strip)).title === 'Rotation of 5');
    await page.context().close();
    t.host.close();
  }
  log('settings done');
}

async function solo() {
  for (const size of [SIZES[0], SIZES[3]]) {
    const where = `solo @${size.width}`;
    const u = await api('POST', '/api/auth/new', null, { name: 'Solo' });
    const page = await pageFor(u.token, size, where);
    await page.goto(BASE);
    await page.getByRole('button', { name: 'Custom Solo' }).click();
    await page.locator('[data-game="eight-game"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(OUT, `rotation-solo-picker-${size.width}.png`) });
    await page.locator('[data-game="horse"]').click();
    await page.waitForSelector('.table-screen .game-rotation', { timeout: 10_000 });
    const s = await page.evaluate(strip);
    check(`${where}: deals HORSE`, s.title === "Texas Hold'em" && s.left === '6 hands left, then Omaha Hi-Lo', `${s.title}, ${s.left}`);
    const code = page.url().split('/r/')[1];
    const p = await player('Solo', code, u.token);
    await until('a snapshot', () => p.room);
    p.send({ type: 'host', command: { kind: 'end-night' } });
    await until('the end', () => ['ended', 'final-hand'].includes(p.room.phase)).catch((e) => { throw new Error(`${e.message}; ${code} is ${p.room.phase}`); });
    p.close();
    await page.goto(BASE);
    check(`${where}: the button remembers it`, (await page.locator('.play-alone-btn').first().innerText()).includes('HORSE'));
    await page.context().close();
  }
  log('solo done');
}

await Promise.all([horse(), skipping(), settings(), solo()].map((p) => p.catch((e) => check('ran to the end', false, e.stack))));
await browser.close();
log(failures ? `${failures} failure(s)` : 'all good');
process.exit(failures ? 1 : 0);
