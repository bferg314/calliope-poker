import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connect, Db, migrate, type Sql } from '../src/db.js';

/**
 * The paging query against a real Postgres. It needs a throwaway database, so
 * it runs only when CALLIOPE_TEST_DATABASE_URL names one (never the live app's:
 * it writes rooms and players under its own prefix and removes them after).
 */
const url = process.env.CALLIOPE_TEST_DATABASE_URL;
const PREFIX = `pg${Date.now().toString(36)}`;
const ANN = `${PREFIX}-ann`;
const BEN = `${PREFIX}-ben`;
const DAY = 86_400_000;
const START = Date.UTC(2026, 0, 1);

describe.skipIf(!url)('lifetime stats paging in the database', () => {
  let sql: Sql;
  let db: Db;

  /** A finished night for one player, `day` days after the start. */
  async function night(code: string, user: string, day: number, net: number, mode = 'friends'): Promise<void> {
    const at = new Date(START + day * DAY);
    await sql`INSERT INTO rooms (code, name, mode, host_id, created_at, started_at, ended_at, settings)
      VALUES (${code}, ${`night ${day}`}, ${mode}, ${user}, ${at}, ${at}, ${at}, ${sql.json({})})`;
    await sql`INSERT INTO room_players (room_code, user_id, name, kind, buy_ins, rebuys, total_in, final_stack, net,
        hands_played, hands_won, showdowns_seen, showdowns_won, vpip_hands, biggest_pot_won)
      VALUES (${code}, ${user}, ${user}, 'human', 1, 0, 100, ${100 + net}, ${net}, 10, 2, 3, 1, 4, ${day})`;
  }

  beforeAll(async () => {
    sql = connect(url!);
    await migrate(sql);
    db = new Db(sql);
    // Ann: 23 friends' nights, one a day, net +1 each; 2 solo nights; Ben: one night.
    for (let d = 0; d < 23; d++) await night(`${PREFIX}f${String(d).padStart(2, '0')}`, ANN, d, 1);
    for (let d = 0; d < 2; d++) await night(`${PREFIX}s${d}`, ANN, d, -5, 'solo');
    await night(`${PREFIX}b0`, BEN, 30, 9);
    // A night still being played does not count.
    await sql`INSERT INTO rooms (code, name, mode, host_id, created_at, settings) VALUES (${`${PREFIX}open`}, 'open', 'friends', ${ANN}, now(), ${sql.json({})})`;
    await sql`INSERT INTO room_players (room_code, user_id, name, kind, buy_ins, rebuys, total_in, final_stack, net,
        hands_played, hands_won, showdowns_seen, showdowns_won, vpip_hands, biggest_pot_won)
      VALUES (${`${PREFIX}open`}, ${ANN}, 'ann', 'human', 1, 0, 100, 100, 0, 1, 0, 0, 0, 0, 0)`;
  });

  afterAll(async () => {
    if (!sql) return;
    await sql`DELETE FROM rooms WHERE code LIKE ${`${PREFIX}%`}`;
    await sql.end();
  });

  it('gives one page of nights, newest first, with totals over every night', async () => {
    const first = await db.lifetimeStats(ANN, 'friends', { limit: 10, offset: 0 });
    expect(first.nights.map((n) => n.name)).toEqual(Array.from({ length: 10 }, (_, i) => `night ${22 - i}`));
    expect(first.totals).toMatchObject({ nights: 23, net: 23, handsPlayed: 230, biggestPotWon: 22 });
  });

  it('walks the whole history without repeating or skipping a night', async () => {
    const seen: string[] = [];
    for (let offset = 0; offset < 23; offset += 10) {
      const page = await db.lifetimeStats(ANN, 'friends', { limit: 10, offset });
      expect(page.totals.nights).toBe(23);
      seen.push(...page.nights.map((n) => n.code));
    }
    expect(seen).toHaveLength(23);
    expect(new Set(seen).size).toBe(23);
    const last = await db.lifetimeStats(ANN, 'friends', { limit: 10, offset: 20 });
    expect(last.nights.map((n) => n.name)).toEqual(['night 2', 'night 1', 'night 0']);
  });

  it('reaches the oldest night and nothing past it', async () => {
    const old = await db.lifetimeStats(ANN, 'friends', { limit: 5, offset: 22 });
    expect(old.nights.map((n) => n.name)).toEqual(['night 0']);
    expect((await db.lifetimeStats(ANN, 'friends', { limit: 5, offset: 23 })).nights).toEqual([]);
  });

  it('keeps each kind of table and each player apart', async () => {
    const solo = await db.lifetimeStats(ANN, 'solo', { limit: 10, offset: 0 });
    expect(solo.totals).toMatchObject({ nights: 2, net: -10 });
    expect(solo.nights).toHaveLength(2);
    const ben = await db.lifetimeStats(BEN, 'friends', { limit: 10, offset: 0 });
    expect(ben.totals.nights).toBe(1);
    expect(ben.nights.map((n) => n.net)).toEqual([9]);
  });
});
