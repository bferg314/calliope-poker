import { describe, expect, it } from 'vitest';
import { Auth } from '../src/auth.js';
import { loadConfig } from '../src/config.js';
import type { Db } from '../src/db.js';

describe('test mode', () => {
  it('is off unless asked for', () => {
    expect(loadConfig({}).testMode).toBe(false);
    expect(loadConfig({ CALLIOPE_TEST_MODE: 'yes', HOST: '127.0.0.1' }).testMode).toBe(false);
  });

  it('runs only on loopback, outside production', () => {
    expect(loadConfig({ CALLIOPE_TEST_MODE: '1', HOST: '127.0.0.1' }).testMode).toBe(true);
    expect(loadConfig({ CALLIOPE_TEST_MODE: '1', HOST: '::1' }).testMode).toBe(true);
    expect(() => loadConfig({ CALLIOPE_TEST_MODE: '1' })).toThrow(/HOST=127\.0\.0\.1/);
    expect(() => loadConfig({ CALLIOPE_TEST_MODE: '1', HOST: '0.0.0.0' })).toThrow(/HOST/);
    expect(() => loadConfig({ CALLIOPE_TEST_MODE: '1', HOST: '127.0.0.1', NODE_ENV: 'production' })).toThrow(/production/);
  });

  it('lifts the limit on new names from one address, and only then', () => {
    const db = {} as Db;
    const limited = new Auth(db, false, null);
    const open = new Auth(db, false, null, true);
    const tries = Array.from({ length: 40 }, () => [limited.allowCreate('10.0.0.1'), open.allowCreate('10.0.0.1')]);
    expect(tries.filter(([l]) => l).length).toBe(30);
    expect(tries.every(([, o]) => o)).toBe(true);
  });
});
