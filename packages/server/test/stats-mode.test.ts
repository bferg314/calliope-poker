import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerHttp, type Services } from '../src/http.js';

/** The stats route over a database that records which kind of table it was asked about. */
async function app() {
  const asked: string[] = [];
  const services = {
    auth: {
      userFrom: async () => ({ id: 'ann' }),
      publicUser: (row: { id: string }) => ({ id: row.id, name: row.id, recovered: false, createdAt: 0, serverRole: null }),
    },
    db: {
      lifetimeStats: async (_user: string, mode: string) => {
        asked.push(mode);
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
  return { a, asked };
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
