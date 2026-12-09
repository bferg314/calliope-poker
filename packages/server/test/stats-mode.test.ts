import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { MAX_STATS_PAGE, STATS_PAGE } from '@calliope/shared';
import { registerHttp, type Services } from '../src/http.js';

/** The stats route over a database that records which kind of table it was asked about. */
async function app() {
  const asked: string[] = [];
  const pages: { limit: number; offset: number }[] = [];
  const services = {
    auth: {
      userFrom: async () => ({ id: 'ann' }),
      publicUser: (row: { id: string }) => ({ id: row.id, name: row.id, recovered: false, createdAt: 0, serverRole: null }),
    },
    db: {
      lifetimeStats: async (_user: string, mode: string, page: { limit: number; offset: number }) => {
        asked.push(mode);
        pages.push(page);
        return { nights: [], totals: { nights: mode === 'solo' ? 3 : 1 } };
      },
    },
    manager: { rooms: new Map() },
    policy: {},
    sweep: async () => undefined,
  } as unknown as Services;
  const a = Fastify();
  registerHttp(a, services);
  await a.ready();
  return { a, asked, pages };
}

describe('lifetime stats by kind of table', () => {
  it('counts friends\' tables unless asked for practice', async () => {
    const { a, asked } = await app();
    expect((await a.inject({ method: 'GET', url: '/api/stats/me' })).json()).toMatchObject({ mode: 'friends', totals: { nights: 1 } });
    expect((await a.inject({ method: 'GET', url: '/api/stats/me?mode=solo' })).json()).toMatchObject({ mode: 'solo', totals: { nights: 3 } });
    expect((await a.inject({ method: 'GET', url: '/api/stats/me?mode=trainer' })).statusCode).toBe(200);
    expect(asked).toEqual(['friends', 'solo', 'trainer']);
  });

  it('refuses a mode that does not exist', async () => {
    const { a } = await app();
    expect((await a.inject({ method: 'GET', url: '/api/stats/me?mode=everything' })).statusCode).toBe(400);
  });
});

describe('lifetime stats a page at a time', () => {
  it('starts at the newest page and says how many nights there are in all', async () => {
    const { a, pages } = await app();
    const body = (await a.inject({ method: 'GET', url: '/api/stats/me?mode=solo' })).json();
    expect(body.page).toEqual({ limit: STATS_PAGE, offset: 0, total: 3 });
    expect(pages).toEqual([{ limit: STATS_PAGE, offset: 0 }]);
  });

  it('passes the page asked for through to the query', async () => {
    const { a, pages } = await app();
    const body = (await a.inject({ method: 'GET', url: '/api/stats/me?limit=10&offset=20' })).json();
    expect(body.page).toEqual({ limit: 10, offset: 20, total: 1 });
    expect(pages).toEqual([{ limit: 10, offset: 20 }]);
  });

  it('refuses a page too large, empty or before the start', async () => {
    const { a, pages } = await app();
    for (const q of [`limit=${MAX_STATS_PAGE + 1}`, 'limit=0', 'offset=-1', 'limit=ten', 'offset=1.5']) {
      expect((await a.inject({ method: 'GET', url: `/api/stats/me?${q}` })).statusCode).toBe(400);
    }
    expect(pages).toEqual([]);
  });
});
