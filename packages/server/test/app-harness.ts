/**
 * A whole server in memory for tests that go through HTTP and the websocket:
 * the real routes, room manager and policy, with Postgres and Redis replaced
 * by maps and sign-in by an `x-test-user` header (absent: signed out).
 */
import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import type { HandSummary } from '@calliope/engine';
import { DEFAULT_INSTANCE_POLICY, type InstancePolicy, type NightReport, type RoomMode } from '@calliope/shared';
import type { PublicUser } from '../src/auth.js';
import type { Db } from '../src/db.js';
import { registerHttp, type Services } from '../src/http.js';
import { RoomManager, type ManagerDeps } from '../src/manager.js';
import { TablePolicy } from '../src/policy.js';
import type { RoomRecord } from '../src/room.js';
import { registerWs } from '../src/ws.js';

export interface StoredRoom {
  code: string;
  mode: RoomMode;
  hostId: string;
  cancelled: boolean;
  report: NightReport | null;
  hands: HandSummary[];
}

export interface Harness {
  app: FastifyInstance;
  manager: RoomManager;
  policy: TablePolicy;
  /** The Postgres side: every room ever made, with its hands and report. */
  db: Map<string, StoredRoom>;
  /** The Redis side: what a restart would bring back. */
  redis: Map<string, RoomRecord>;
  roles: Map<string, PublicUser['serverRole']>;
  /** Make the next `persist` calls fail, to test clean-up. */
  failPersist: { count: number };
  close(): Promise<void>;
}

export async function harness(opts: { policy?: Partial<InstancePolicy>; owned?: boolean; testMode?: boolean } = {}): Promise<Harness> {
  const db = new Map<string, StoredRoom>();
  const redis = new Map<string, RoomRecord>();
  const roles = new Map<string, PublicUser['serverRole']>();
  const failPersist = { count: 0 };
  const owned = opts.owned ?? true;
  const policy = new TablePolicy(
    { getPolicy: async () => null, savePolicy: async () => undefined },
    owned,
    { ...DEFAULT_INSTANCE_POLICY, ...opts.policy },
  );
  const deps: ManagerDeps = {
    persist: async (r) => {
      if (failPersist.count > 0) { failPersist.count--; throw new Error('redis is down'); }
      redis.set(r.code, JSON.parse(JSON.stringify(r)) as RoomRecord);
    },
    forget: async (r) => { redis.delete(r.code); },
    onRoomCancelled: async (r) => { db.get(r.code)!.cancelled = true; },
    onRoomCreated: async (r) => {
      db.set(r.code, { code: r.code, mode: r.mode, hostId: r.hostId, cancelled: false, report: null, hands: [] });
    },
    onRoomStarted: async () => undefined,
    onHandSettled: async (r, h) => { db.get(r.code)!.hands.push(h); },
    onNightEnded: async (r, report) => { db.get(r.code)!.report = report; },
    expiresAt: (r) => policy.expiresAt(r),
    publicUrl: '',
    log: () => undefined,
  };
  const manager = new RoomManager(deps);
  const fakeDb = {
    roomCodeExists: async (code: string) => db.has(code),
    roomHands: async (code: string) => db.get(code)?.hands ?? [],
    roomReport: async (code: string) => db.get(code)?.report ?? null,
    roomAccess: async (code: string) => {
      const r = db.get(code);
      return r ? { mode: r.mode, hostId: r.hostId } : null;
    },
    touchUser: async () => undefined,
  } as unknown as Db;
  const userOf = (headers: Record<string, unknown>): { id: string } | null => {
    const id = headers['x-test-user'];
    return typeof id === 'string' && id ? { id } : null;
  };
  const services = {
    auth: {
      userFrom: async (request: { headers: Record<string, unknown> }) => userOf(request.headers),
      publicUser: (row: { id: string }): PublicUser => ({ id: row.id, name: row.id, recovered: false, createdAt: 0, serverRole: roles.get(row.id) ?? null }),
    },
    db: fakeDb,
    manager,
    policy,
    sweep: async () => undefined,
    testMode: opts.testMode ?? false,
  } as unknown as Services;
  const app = Fastify();
  await app.register(websocket);
  app.decorate('publicUrl', '');
  registerHttp(app, services);
  registerWs(app, services);
  await app.ready();
  return {
    app, manager, policy, db, redis, roles, failPersist,
    close: async () => {
      for (const rt of manager.rooms.values()) if (rt.timer) clearTimeout(rt.timer);
      await app.close();
    },
  };
}

/** A request as `user`, or signed out when `user` is null. */
export function as(h: Harness, user: string | null, method: 'GET' | 'POST', url: string, payload?: unknown, ip = '203.0.113.1') {
  return h.app.inject({ method, url, remoteAddress: ip, headers: user ? { 'x-test-user': user } : {}, ...(payload === undefined ? {} : { payload: payload as object }) });
}
