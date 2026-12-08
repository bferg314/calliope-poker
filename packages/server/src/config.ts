import { poolSizeFrom } from './bot-pool.js';
export interface Config {
  port: number;
  host: string;
  databaseUrl: string;
  redisUrl: string;
  /**
   * The address people outside this machine reach the server on, used to build
   * join links. Empty when PUBLIC_URL is unset, which makes those links relative
   * so each browser resolves them against the address it actually arrived on.
   * Guessing a default here is worse than having none: it hands every guest a
   * link to a host that is not theirs.
   */
  publicUrl: string;
  secret: string;
  /**
   * When set, only people who have entered this key may open a table. Everyone
   * else can still join one by code or link. Unset means anybody who can reach
   * the server can open tables.
   */
  hostKey: string | null;
  production: boolean;
  /** Directory with the built web app, served in production. */
  webDist: string | null;
  /** Worker threads for costly bot decisions (BOT_WORKERS); 0 runs them inline. See bot-pool.ts. */
  botWorkers: number;
  /**
   * CALLIOPE_TEST_MODE=1, for browser tests on a throwaway server only: no limit
   * on new names from one address, and a table's host may deal it from a seed
   * (POST /api/test/rooms/:code/seed). Refused in production and on any address but loopback, so it can never be reached
   * from outside the machine running the tests.
   */
  testMode: boolean;
}

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

// Production sits behind a Cloudflare Tunnel, which appends the real client
// address to X-Forwarded-For. Trusting only the nearest hop makes request.ip
// that last entry; trusting every hop would take the first, which the client
// writes. Fastify 5 takes this as a function rather than a hop count.
export const trustOneProxy = (_address: string, hop: number): boolean => hop === 0;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const production = env.NODE_ENV === 'production';
  const host = env.HOST ?? '0.0.0.0';
  const testMode = env.CALLIOPE_TEST_MODE === '1';
  if (testMode && production) throw new Error('CALLIOPE_TEST_MODE is for tests and cannot run with NODE_ENV=production');
  if (testMode && !LOOPBACK.has(host)) throw new Error(`CALLIOPE_TEST_MODE needs HOST=127.0.0.1 (or ::1, localhost), not ${host}`);
  return {
    port: Number(env.PORT ?? 3000),
    host,
    databaseUrl: env.DATABASE_URL ?? 'postgres://calliope:change-me@localhost:5432/calliope',
    redisUrl: env.REDIS_URL ?? 'redis://localhost:6379',
    publicUrl: (env.PUBLIC_URL ?? '').replace(/\/+$/, ''),
    secret: env.SECRET ?? 'dev-secret',
    hostKey: env.HOST_KEY?.trim() ? env.HOST_KEY.trim() : null,
    production,
    webDist: env.WEB_DIST ?? (production ? new URL('../../web/dist', import.meta.url).pathname : null),
    botWorkers: poolSizeFrom(env.BOT_WORKERS),
    testMode,
  };
}
