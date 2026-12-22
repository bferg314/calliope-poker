import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { hasVariant, getVariant, listVariants, summaryFor, wildLabel, type HandSummary } from '@calliope/engine';
import { randomUUID } from 'node:crypto';
import {
  createRoomSchema, DEFAULT_PRACTICE_CHOICE, instancePolicySchema, isPractice, practiceChoiceError, practiceKey, type PracticeChoice, roomModeSchema, type PracticeMode, type RoomMode, MAX_TEMPLATES, MAX_STATS_PAGE, STATS_PAGE, nameSchema, phraseSchema, roomCodeSchema, saveTemplateSchema, updateTemplateSchema,
  type HandDetail, type HandListItem,
} from '@calliope/shared';
import { hashSecret, verifySecret, Limiter, type Auth, type PublicUser } from './auth.js';
import type { Db } from './db.js';
import { RoomError, type RoomManager } from './manager.js';
import { REFUSAL_STATUS, type Refusal, type TablePolicy } from './policy.js';
import { randomRoomCode, splitWords } from './room.js';

export interface Services {
  auth: Auth;
  db: Db;
  manager: RoomManager;
  policy: TablePolicy;
  /** Run the limits and the clean-up now, after the policy changed. */
  sweep(): Promise<void>;
  /** CALLIOPE_TEST_MODE (config.ts): adds the test-only routes. */
  testMode?: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: PublicUser | null;
  }
}

/**
 * Whether `user` may see a room at all: every friends' table, as before, and a
 * practice table only by whoever started it. The host of a practice table
 * never changes, so the host is its owner, live or archived.
 */
export function mayRead(room: { mode: RoomMode; hostId: string }, user: { id: string } | null): boolean {
  return !isPractice(room.mode) || (user !== null && user.id === room.hostId);
}

/** A second click on a practice button this soon after the first lands on the same table. */
const PRACTICE_DOUBLE_CLICK_MS = 10_000;

function fail(reply: FastifyReply, status: number, code: string, message: string): FastifyReply {
  return reply.status(status).send({ error: { code, message } });
}

export function registerHttp(app: FastifyInstance, s: Services): void {
  // Each table password check is a deliberately slow scrypt hash, so cap the
  // attempts per address and per player, as recovery does.
  const passwordLimiter = new Limiter(10, 15 * 60 * 1000);

  app.decorateRequest('user', null);

  app.addHook('preHandler', async (request) => {
    const row = await s.auth.userFrom(request);
    request.user = row ? s.auth.publicUser(row) : null;
  });

  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof z.ZodError) return fail(reply, 400, 'invalid', err.issues.map((i) => i.message).join('; '));
    if (err instanceof RoomError) return fail(reply, 400, err.code, err.message);
    app.log.error(err);
    return fail(reply, 500, 'internal', 'Something went wrong');
  });

  const requireUser = (request: FastifyRequest, reply: FastifyReply): PublicUser | null => {
    if (!request.user) { void fail(reply, 401, 'unauthenticated', 'Sign in first'); return null; }
    return request.user;
  };

  /** The owner or an admin. `ownerOnly` narrows it to whoever holds HOST_KEY. */
  const requireRole = (request: FastifyRequest, reply: FastifyReply, ownerOnly = false): PublicUser | null => {
    const user = requireUser(request, reply);
    if (!user) return null;
    const ok = ownerOnly ? user.serverRole === 'owner' : user.serverRole !== null;
    if (!ok) {
      void fail(reply, 403, 'not-allowed', ownerOnly ? 'Only the owner of this server can do that.' : 'Only the people who run this server can do that.');
      return null;
    }
    return user;
  };

  app.get('/api/health', async () => ({ ok: true, rooms: s.manager.rooms.size }));

  /** What a visitor needs to know before signing in. No authentication required. */
  app.get('/api/instance', async () => s.policy.info(s.manager.rooms.values()));

  app.get('/api/variants', async () =>
    listVariants().map((v) => ({
      id: v.id,
      name: v.name,
      family: v.family,
      description: v.description,
      defaultBetting: v.defaultBetting,
      forcedBets: v.forcedBets,
      players: { ...v.players },
      hasDraw: v.streets.some((street) => street.draw !== undefined),
    })),
  );

  // ---- identity ----

  app.post('/api/auth/new', async (request, reply) => {
    if (!s.auth.allowCreate(request.ip)) {
      return fail(reply, 429, 'too-many-names', 'Too many new names from here. Try again later.');
    }
    const body = z.object({ name: nameSchema.optional() }).parse(request.body ?? {});
    const { user, phrase, token } = await s.auth.createUser(body.name);
    s.auth.setCookie(reply, token);
    return { user, phrase, token };
  });

  app.post('/api/auth/recover', async (request, reply) => {
    const body = z.object({ name: nameSchema, phrase: phraseSchema }).parse(request.body ?? {});
    const result = await s.auth.recover(body.name, body.phrase, request.ip);
    if (result === 'limited') return fail(reply, 429, 'too-many-attempts', 'Too many attempts. Wait a few minutes and try again.');
    if (!result) return fail(reply, 404, 'no-match', 'No one by that name with those five words. Check the spelling and try again.');
    s.auth.setCookie(reply, result.token);
    return result;
  });

  /** Prove you run this server, with HOST_KEY or an admin key the owner made. */
  app.post('/api/auth/claim-host', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const body = z.object({ key: z.string().min(1).max(200) }).parse(request.body ?? {});
    const result = await s.auth.claimKey(user.id, body.key, request.ip);
    if (result === 'limited') return fail(reply, 429, 'too-many-attempts', 'Too many tries. Wait a few minutes.');
    if (result === 'wrong') return fail(reply, 403, 'bad-key', 'That key does not open anything on this server.');
    if (result === 'open') return fail(reply, 400, 'not-restricted', 'This server lets anyone open a table.');
    // An owner who also once held an admin key stays the owner.
    const serverRole = user.serverRole === 'owner' ? 'owner' : result;
    return { user: { ...user, serverRole } };
  });

  app.post('/api/auth/logout', async (request, reply) => {
    const token = s.auth.tokenFrom(request);
    if (token) await s.auth.revoke(token);
    s.auth.clearCookie(reply);
    return { ok: true };
  });

  app.get('/api/me', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    await s.db.touchUser(user.id);
    return { user };
  });

  app.patch('/api/me', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const body = z.object({ name: nameSchema }).parse(request.body ?? {});
    await s.db.renameUser(user.id, body.name);
    for (const rt of s.manager.rooms.values()) {
      if (rt.record.members[user.id]) s.manager.join(rt, { id: user.id, name: body.name });
    }
    return { user: { ...user, name: body.name } };
  });

  app.post('/api/me/phrase', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const body = z.object({ phrase: phraseSchema.optional() }).parse(request.body ?? {});
    const phrase = await s.auth.setPhrase(user.id, body.phrase ?? null);
    return { phrase };
  });

  /** Rooms the player is still part of, for the "back to your game" banner. */
  app.get('/api/me/rooms', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    return { rooms: s.manager.activeRoomsFor(user.id) };
  });

  /**
   * One kind of table at a time: friends' tables (the default), solo or
   * trainer. The totals cover every night; the nights come a page at a time,
   * newest first, so a long history costs no more than a short one.
   */
  app.get('/api/stats/me', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const { mode, limit, offset } = z.object({
      mode: roomModeSchema.default('friends'),
      limit: z.coerce.number().int().min(1).max(MAX_STATS_PAGE).default(STATS_PAGE),
      offset: z.coerce.number().int().min(0).default(0),
    }).parse(request.query ?? {});
    const stats = await s.db.lifetimeStats(user.id, mode, { limit, offset });
    return { mode, ...stats, page: { limit, offset, total: stats.totals.nights } };
  });

  // ---- table templates: one identity's saved setups, private to it ----

  const TEMPLATE_REFUSAL = {
    full: [409, 'templates-full', `You can keep up to ${MAX_TEMPLATES} templates. Delete one to make room.`],
    exists: [409, 'template-exists', 'You already have a template by that name.'],
    missing: [404, 'no-template', 'No template with that id'],
  } as const;
  const refuseTemplate = (reply: FastifyReply, why: keyof typeof TEMPLATE_REFUSAL): FastifyReply => {
    const [status, code, message] = TEMPLATE_REFUSAL[why];
    return fail(reply, status, code, message);
  };
  const templateId = (request: FastifyRequest): string => z.string().uuid().parse((request.params as { id: string }).id);

  app.get('/api/me/templates', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    return { templates: await s.db.listTemplates(user.id) };
  });

  app.post('/api/me/templates', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const body = saveTemplateSchema.parse(request.body ?? {});
    const id = randomUUID();
    const result = await s.db.insertTemplate(id, user.id, body.name, body.settings, MAX_TEMPLATES);
    if (result !== 'ok') return refuseTemplate(reply, result);
    return { id };
  });

  app.put('/api/me/templates/:id', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const id = templateId(request);
    const body = updateTemplateSchema.parse(request.body ?? {});
    const result = await s.db.updateTemplate(id, user.id, body);
    if (result !== 'ok') return refuseTemplate(reply, result);
    return { ok: true };
  });

  app.delete('/api/me/templates/:id', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    if (!(await s.db.deleteTemplate(templateId(request), user.id))) return refuseTemplate(reply, 'missing');
    return { ok: true };
  });

  // ---- rooms ----

  /**
   * Practice tables being started, by person and what they asked for (mode,
   * game and length), so a double click joins the first and a click on
   * something else makes its own table.
   */
  const startingPractice = new Map<string, Promise<{ code: string } | { refused: Refusal }>>();

  /**
   * One click into a practice table: admitted against its own quota, made,
   * seated and dealing before this returns. A second click while the first is
   * still on its way, or just after, gets the same table.
   */
  const startPractice = async (user: PublicUser, mode: PracticeMode, choice: PracticeChoice, ip: string): Promise<{ code: string } | { refused: Refusal }> => {
    const asked = practiceKey(mode, choice);
    const key = `${user.id}:${asked}`;
    const inFlight = startingPractice.get(key);
    if (inFlight) return inFlight;
    const recent = s.manager.recentPractice(user.id, asked, Date.now(), PRACTICE_DOUBLE_CLICK_MS);
    if (recent) return { code: recent.code };
    const run = (async () => {
      let code = randomRoomCode();
      while (s.manager.rooms.has(code) || (await s.db.roomCodeExists(code))) code = randomRoomCode();
      // No await between admit and startPractice's first step: the quota cannot be raced.
      const admitted = s.policy.admitPractice(user, ip, s.manager.rooms.values());
      if (typeof admitted === 'string') return { refused: admitted };
      const record = await s.manager.startPractice(user, { mode, code, quota: admitted.quota, choice });
      return { code: record.code };
    })();
    startingPractice.set(key, run);
    try {
      return await run;
    } finally {
      startingPractice.delete(key);
    }
  };

  app.post('/api/rooms', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const body = createRoomSchema.parse(request.body ?? {});
    if (body.practice) {
      const refused = practiceChoiceError(body.mode ?? 'friends', body.practice);
      if (refused) return fail(reply, 400, 'bad-practice', refused);
    }
    if (isPractice(body.mode)) {
      // No choice is hold'em with no set length, so an older client deals what it always did.
      const result = await startPractice(user, body.mode, body.practice ?? DEFAULT_PRACTICE_CHOICE, request.ip);
      if ('refused' in result) return fail(reply, REFUSAL_STATUS[result.refused], result.refused, s.policy.refusalMessage(result.refused));
      return { code: result.code, joinUrl: `${app.publicUrl}/r/${result.code}` };
    }
    const passwordHash = body.password ? hashSecret(body.password) : null;
    // Codes are never reused, or a new night would be filed on top of an old one.
    let code = randomRoomCode();
    while (s.manager.rooms.has(code) || (await s.db.roomCodeExists(code))) code = randomRoomCode();
    // No await between admit and create: the limits cannot be raced.
    const admitted = s.policy.admit(user, request.ip, s.manager.rooms.values());
    if (typeof admitted === 'string') return fail(reply, REFUSAL_STATUS[admitted], admitted, s.policy.refusalMessage(admitted));
    const record = await s.manager.create(user, {
      name: body.name,
      passwordHash,
      settings: body.settings,
      code,
      quota: admitted.quota,
    });
    return { code: record.code, joinUrl: `${app.publicUrl}/r/${record.code}` };
  });

  app.get('/api/rooms/:code', async (request, reply) => {
    const code = roomCodeSchema.parse((request.params as { code: string }).code);
    const rt = s.manager.get(code);
    // A practice table is nobody else's business, not even that it exists.
    if (!rt || !mayRead(rt.record, request.user)) return fail(reply, 404, 'no-room', 'No table with that code');
    return s.manager.publicInfo(rt, request.user?.id ?? null);
  });

  app.post('/api/rooms/:code/join', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const code = roomCodeSchema.parse((request.params as { code: string }).code);
    const body = z.object({ password: z.string().max(64).optional() }).parse(request.body ?? {});
    const rt = s.manager.get(code);
    if (!rt || !mayRead(rt.record, user)) return fail(reply, 404, 'no-room', 'No table with that code');
    const r = rt.record;
    if (!r.members[user.id]) {
      if (r.phase === 'ended') return fail(reply, 410, 'ended', 'That session is over');
      if (r.passwordHash) {
        if (!passwordLimiter.allow(`ip:${request.ip}`) || !passwordLimiter.allow(`user:${user.id}`)) {
          return fail(reply, 429, 'too-many-attempts', 'Too many attempts. Wait a few minutes and try again.');
        }
        if (!(body.password && verifySecret(body.password, r.passwordHash))) {
          return fail(reply, 403, 'bad-password', 'Wrong password');
        }
      }
    }
    s.manager.join(rt, user);
    return { ok: true, code };
  });

  // ---- test mode only ----

  if (s.testMode) {
    /** Deal a table from a seed, so a browser test plays the same every run. Host only, before any bot sits. */
    app.post('/api/test/rooms/:code/seed', async (request, reply) => {
      const user = requireUser(request, reply);
      if (!user) return;
      const code = roomCodeSchema.parse((request.params as { code: string }).code);
      const { seed } = z.object({ seed: z.string().min(1).max(200) }).parse(request.body ?? {});
      try {
        s.manager.seed(code, user.id, seed);
      } catch (e) {
        if (e instanceof RoomError) return fail(reply, e.code === 'no-room' ? 404 : 409, e.code, e.message);
        throw e;
      }
      return { ok: true };
    });
  }

  // ---- running the server ----

  app.get('/api/server', async (request, reply) => {
    if (!requireRole(request, reply)) return;
    return { owned: s.policy.owned, policy: s.policy.policy, tables: s.policy.tables(s.manager) };
  });

  app.put('/api/server/policy', async (request, reply) => {
    if (!requireRole(request, reply)) return;
    const policy = instancePolicySchema.parse(request.body ?? {});
    await s.policy.update(policy);
    await s.sweep();
    return { policy: s.policy.policy };
  });

  app.post('/api/server/rooms/:code/close', async (request, reply) => {
    if (!requireRole(request, reply)) return;
    const code = roomCodeSchema.parse((request.params as { code: string }).code);
    const rt = s.manager.get(code);
    if (!rt) return fail(reply, 404, 'no-room', 'No table with that code');
    await s.manager.close(rt, 'admin');
    return { ok: true };
  });

  /** Close every table nobody has open right now. */
  app.post('/api/server/close-empty', async (request, reply) => {
    if (!requireRole(request, reply)) return;
    return { closed: await s.policy.closeEmpty(s.manager) };
  });

  app.get('/api/server/admins', async (request, reply) => {
    if (!requireRole(request, reply, true)) return;
    return { keys: await s.db.listAdminKeys() };
  });

  /** A new admin key. This is the only time its value is ever shown. */
  app.post('/api/server/admins', async (request, reply) => {
    if (!requireRole(request, reply, true)) return;
    const body = z.object({ label: z.string().trim().min(1, 'Give the key a name').max(40) }).parse(request.body ?? {});
    const { id, key } = await s.auth.createAdminKey(body.label);
    return { id, key };
  });

  app.delete('/api/server/admins/:id', async (request, reply) => {
    if (!requireRole(request, reply, true)) return;
    const id = z.string().uuid().parse((request.params as { id: string }).id);
    const revoked = await s.db.revokeAdminKeys(id);
    if (revoked === 0) return fail(reply, 404, 'no-key', 'No live key with that id');
    return { ok: true };
  });

  app.delete('/api/server/admins', async (request, reply) => {
    if (!requireRole(request, reply, true)) return;
    return { revoked: await s.db.revokeAdminKeys(null) };
  });

  /**
   * Whether the asker may read this table's records: anyone with the code for
   * a friends' table, only the owner for a practice one. Decided from the
   * live room while it is held and from Postgres after, by the mode and host
   * written when the room was made.
   */
  const mayReadCode = async (code: string, user: PublicUser | null): Promise<boolean> => {
    const live = s.manager.get(code)?.record;
    const room = live ?? (await s.db.roomAccess(code));
    // A code never used has nothing to read, which each route reports as it always has.
    return !room || mayRead(room, user);
  };

  /**
   * A night's hands, from the live table while it is held and from the database
   * after. Anyone with the code may read a friends' table's, as anyone with it
   * may read the report, so each hand goes out as the asker may see it: folded
   * hands stay face down, except the asker's own. A practice table's are its
   * owner's alone; anyone else is told what an unused code tells them.
   */
  const handsOf = async (code: string, user: PublicUser | null): Promise<HandSummary[]> => {
    if (!(await mayReadCode(code, user))) return [];
    return s.manager.get(code)?.record.hands ?? (await s.db.roomHands(code));
  };
  const variantName = (id: string): string => (hasVariant(id) ? getVariant(id).name : id);

  app.get('/api/rooms/:code/hands', async (request): Promise<HandListItem[]> => {
    const code = roomCodeSchema.parse((request.params as { code: string }).code);
    return (await handsOf(code, request.user)).map((h) => ({
      number: h.number,
      variantId: h.variantId,
      variantName: variantName(h.variantId),
      potTotal: h.potTotal,
      showdown: h.showdown,
      wild: wildLabel(h.wild),
      winners: h.winners.map((w) => ({ name: h.players.find((p) => p.seat === w.seat)?.name ?? '?', amount: w.amount, handLabel: w.handLabel })),
      ...splitWords(h),
    }));
  });

  app.get('/api/rooms/:code/hands/:number', async (request, reply): Promise<HandDetail | FastifyReply> => {
    const params = request.params as { code: string; number: string };
    const code = roomCodeSchema.parse(params.code);
    const number = z.coerce.number().int().positive().parse(params.number);
    const hand = (await handsOf(code, request.user)).find((h) => h.number === number);
    if (!hand) return fail(reply, 404, 'no-hand', 'No such hand at that table');
    return { hand: summaryFor(hand, request.user?.id ?? null), variantName: variantName(hand.variantId) };
  });

  app.get('/api/rooms/:code/report', async (request, reply) => {
    const code = roomCodeSchema.parse((request.params as { code: string }).code);
    if (!(await mayReadCode(code, request.user))) return fail(reply, 404, 'no-report', 'No report for that table yet');
    const rt = s.manager.get(code);
    const live = rt?.record.report ?? null;
    const report = live ?? (await s.db.roomReport(code));
    if (!report) return fail(reply, 404, 'no-report', 'No report for that table yet');
    return report;
  });
}
