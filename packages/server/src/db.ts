import postgres from 'postgres';
import type { HandSummary, } from '@calliope/engine';
import type { AdminKeyView, InstancePolicy, NightReport, RoomMode, TableTemplate } from '@calliope/shared';

export type Sql = ReturnType<typeof postgres>;

/** How saving a template went: a full shelf and a taken name are refusals. */
export type TemplateWrite = 'ok' | 'full' | 'exists' | 'missing';

function isUniqueViolation(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: unknown }).code === '23505';
}

export interface UserRow {
  id: string;
  name: string;
  phrase_hash: string;
  created_at: Date;
  recovered_at: Date | null;
  /**
   * Fingerprint of the HOST_KEY this identity entered. It is the owner only
   * while this matches the current key, so changing the key revokes it.
   */
  host_key_fp: string | null;
  /** Holds an admin key the owner has not revoked. */
  is_admin: boolean;
}

/** Every query that reads a user selects exactly these, so roles are never stale. */
const USER_COLUMNS = `u.id, u.name, u.phrase_hash, u.created_at, u.recovered_at, u.host_key_fp,
  (a.id IS NOT NULL AND a.revoked_at IS NULL) AS is_admin`;
const USER_JOIN = `LEFT JOIN admin_keys a ON a.id = u.admin_key_id`;

const MIGRATION = `
CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY,
  name text NOT NULL,
  phrase_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  recovered_at timestamptz,
  can_open_tables boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS users_name ON users (lower(name));
-- For databases created before the host key existed.
ALTER TABLE users ADD COLUMN IF NOT EXISTS can_open_tables boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS host_key_fp text;

-- Keys the owner hands to admins. Only a hash is kept; the key is shown once.
CREATE TABLE IF NOT EXISTS admin_keys (
  id text PRIMARY KEY,
  label text NOT NULL,
  key_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_key_id text REFERENCES admin_keys(id);

-- One row: who may open tables, and the limits on public ones.
CREATE TABLE IF NOT EXISTS instance_settings (
  id int PRIMARY KEY CHECK (id = 1),
  policy jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);

CREATE TABLE IF NOT EXISTS rooms (
  code text PRIMARY KEY,
  name text NOT NULL,
  host_id text NOT NULL,
  created_at timestamptz NOT NULL,
  started_at timestamptz,
  ended_at timestamptz,
  settings jsonb NOT NULL,
  report jsonb,
  cancelled_at timestamptz
);
-- For databases created before a table could be cancelled. It has to come after
-- the CREATE above, or a fresh database fails here before the table exists.
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;
-- Friends' table or practice (solo, trainer). A constant default fills old rows
-- without rewriting them, and every room written since states its mode.
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'friends';

CREATE TABLE IF NOT EXISTS room_players (
  room_code text NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
  user_id text NOT NULL,
  name text NOT NULL,
  kind text NOT NULL,
  buy_ins int NOT NULL,
  rebuys int NOT NULL,
  total_in int NOT NULL,
  final_stack int NOT NULL,
  net int NOT NULL,
  hands_played int NOT NULL,
  hands_won int NOT NULL,
  showdowns_seen int NOT NULL,
  showdowns_won int NOT NULL,
  vpip_hands int NOT NULL,
  biggest_pot_won int NOT NULL,
  PRIMARY KEY (room_code, user_id)
);
CREATE INDEX IF NOT EXISTS room_players_user ON room_players (user_id);

CREATE TABLE IF NOT EXISTS hands (
  id bigserial PRIMARY KEY,
  room_code text NOT NULL,
  number int NOT NULL,
  variant_id text NOT NULL,
  betting text NOT NULL,
  pot int NOT NULL,
  played_at timestamptz NOT NULL DEFAULT now(),
  summary jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS hands_room ON hands (room_code, number);

CREATE TABLE IF NOT EXISTS hand_players (
  hand_id bigint NOT NULL REFERENCES hands(id) ON DELETE CASCADE,
  user_id text NOT NULL,
  room_code text NOT NULL,
  vpip boolean NOT NULL,
  pfr boolean NOT NULL,
  saw_showdown boolean NOT NULL,
  won_showdown boolean NOT NULL,
  won int NOT NULL,
  net int NOT NULL
);
CREATE INDEX IF NOT EXISTS hand_players_user ON hand_players (user_id);

-- A host's saved table setups. Settings are kept as saved; the client reads
-- them leniently, so an old template survives settings added since.
CREATE TABLE IF NOT EXISTS table_templates (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  settings jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS table_templates_name ON table_templates (user_id, lower(name));
`;

export function connect(url: string): Sql {
  return postgres(url, { max: 8, onnotice: () => undefined });
}

export async function migrate(sql: Sql): Promise<void> {
  await sql.unsafe(MIGRATION);
}

export class Db {
  constructor(private readonly sql: Sql) {}

  async createUser(id: string, name: string, phraseHash: string): Promise<void> {
    await this.sql`INSERT INTO users (id, name, phrase_hash) VALUES (${id}, ${name}, ${phraseHash})`;
  }

  async getUser(id: string): Promise<UserRow | null> {
    const rows = await this.sql<UserRow[]>`SELECT ${this.sql.unsafe(USER_COLUMNS)} FROM users u ${this.sql.unsafe(USER_JOIN)} WHERE u.id = ${id}`;
    return rows[0] ?? null;
  }

  async usersNamed(name: string): Promise<UserRow[]> {
    return this.sql<UserRow[]>`
      SELECT ${this.sql.unsafe(USER_COLUMNS)} FROM users u ${this.sql.unsafe(USER_JOIN)}
      WHERE lower(u.name) = lower(${name}) LIMIT 50`;
  }

  async renameUser(id: string, name: string): Promise<void> {
    await this.sql`UPDATE users SET name = ${name} WHERE id = ${id}`;
  }

  async setPhrase(id: string, phraseHash: string): Promise<void> {
    await this.sql`UPDATE users SET phrase_hash = ${phraseHash} WHERE id = ${id}`;
  }

  /** Make this identity the owner under the current HOST_KEY. Follows it to other devices. */
  async grantOwner(id: string, fingerprint: string): Promise<void> {
    await this.sql`UPDATE users SET host_key_fp = ${fingerprint} WHERE id = ${id}`;
  }

  /**
   * Owners from before key fingerprints were kept were granted under whatever
   * key was set then. Assume it is the current one, so nobody is locked out
   * by the upgrade. Changing the key afterwards revokes them as usual.
   */
  async adoptLegacyOwners(fingerprint: string): Promise<number> {
    const rows = await this.sql`
      UPDATE users SET host_key_fp = ${fingerprint}
      WHERE can_open_tables AND host_key_fp IS NULL RETURNING id`;
    return rows.length;
  }

  async grantAdmin(id: string, keyId: string): Promise<void> {
    await this.sql`UPDATE users SET admin_key_id = ${keyId} WHERE id = ${id}`;
  }

  // ---- admin keys ----

  /** A live (unrevoked) key with this hash, marking it used. */
  async useAdminKey(keyHash: string): Promise<string | null> {
    const rows = await this.sql<{ id: string }[]>`
      UPDATE admin_keys SET last_used_at = now()
      WHERE key_hash = ${keyHash} AND revoked_at IS NULL RETURNING id`;
    return rows[0]?.id ?? null;
  }

  async createAdminKey(id: string, label: string, keyHash: string): Promise<void> {
    await this.sql`INSERT INTO admin_keys (id, label, key_hash) VALUES (${id}, ${label}, ${keyHash})`;
  }

  async listAdminKeys(): Promise<AdminKeyView[]> {
    const rows = await this.sql<{ id: string; label: string; created_at: Date; last_used_at: Date | null; revoked_at: Date | null; holders: number }[]>`
      SELECT a.id, a.label, a.created_at, a.last_used_at, a.revoked_at,
        (SELECT count(*)::int FROM users u WHERE u.admin_key_id = a.id) AS holders
      FROM admin_keys a ORDER BY a.revoked_at IS NOT NULL, a.created_at DESC`;
    return rows.map((r) => ({
      id: r.id,
      label: r.label,
      createdAt: r.created_at.getTime(),
      lastUsedAt: r.last_used_at?.getTime() ?? null,
      revokedAt: r.revoked_at?.getTime() ?? null,
      holders: r.holders,
    }));
  }

  /** Revoke one key, or every live key when id is null. Returns how many changed. */
  async revokeAdminKeys(id: string | null): Promise<number> {
    const rows = id === null
      ? await this.sql`UPDATE admin_keys SET revoked_at = now() WHERE revoked_at IS NULL RETURNING id`
      : await this.sql`UPDATE admin_keys SET revoked_at = now() WHERE id = ${id} AND revoked_at IS NULL RETURNING id`;
    return rows.length;
  }

  async liveAdminKeyCount(): Promise<number> {
    const rows = await this.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM admin_keys WHERE revoked_at IS NULL`;
    return rows[0]?.n ?? 0;
  }

  // ---- instance policy ----

  async getPolicy(): Promise<Partial<InstancePolicy> | null> {
    const rows = await this.sql<{ policy: Partial<InstancePolicy> }[]>`SELECT policy FROM instance_settings WHERE id = 1`;
    return rows[0]?.policy ?? null;
  }

  async savePolicy(policy: InstancePolicy): Promise<void> {
    await this.sql`
      INSERT INTO instance_settings (id, policy, updated_at) VALUES (1, ${this.sql.json(policy as never)}, now())
      ON CONFLICT (id) DO UPDATE SET policy = EXCLUDED.policy, updated_at = now()`;
  }

  async markRecovered(id: string): Promise<void> {
    await this.sql`UPDATE users SET recovered_at = COALESCE(recovered_at, now()), last_seen_at = now() WHERE id = ${id}`;
  }

  async touchUser(id: string): Promise<void> {
    await this.sql`UPDATE users SET last_seen_at = now() WHERE id = ${id}`;
  }

  async createSession(tokenHash: string, userId: string): Promise<void> {
    await this.sql`INSERT INTO sessions (token_hash, user_id) VALUES (${tokenHash}, ${userId})`;
  }

  async sessionUser(tokenHash: string): Promise<UserRow | null> {
    const rows = await this.sql<UserRow[]>`
      SELECT ${this.sql.unsafe(USER_COLUMNS)}
      FROM sessions s JOIN users u ON u.id = s.user_id ${this.sql.unsafe(USER_JOIN)}
      WHERE s.token_hash = ${tokenHash}`;
    return rows[0] ?? null;
  }

  async deleteSession(tokenHash: string): Promise<void> {
    await this.sql`DELETE FROM sessions WHERE token_hash = ${tokenHash}`;
  }

  /** A room has ever had this code, so it must not be handed out again. */
  async roomCodeExists(code: string): Promise<boolean> {
    const rows = await this.sql`SELECT 1 FROM rooms WHERE code = ${code}`;
    return rows.length > 0;
  }

  async insertRoom(room: { code: string; name: string; mode: RoomMode; hostId: string; createdAt: number; settings: unknown }): Promise<void> {
    await this.sql`
      INSERT INTO rooms (code, name, mode, host_id, created_at, settings)
      VALUES (${room.code}, ${room.name}, ${room.mode}, ${room.hostId}, ${new Date(room.createdAt)}, ${this.sql.json(room.settings as never)})
      ON CONFLICT (code) DO NOTHING`;
  }

  /**
   * Mark a table as cancelled. The `started_at IS NULL` guard puts the
   * lobby-only rule in the database, so a night that was actually played can
   * never be quietly erased by this path.
   */
  async roomCancelled(code: string, at: number): Promise<void> {
    await this.sql`UPDATE rooms SET cancelled_at = ${new Date(at)} WHERE code = ${code} AND started_at IS NULL`;
  }

  async roomStarted(code: string, startedAt: number): Promise<void> {
    await this.sql`UPDATE rooms SET started_at = ${new Date(startedAt)} WHERE code = ${code}`;
  }

  async roomEnded(code: string, name: string, endedAt: number, report: NightReport): Promise<void> {
    await this.sql`UPDATE rooms SET name = ${name}, ended_at = ${new Date(endedAt)}, report = ${this.sql.json(report as never)} WHERE code = ${code}`;
    for (const p of report.players) {
      await this.sql`
        INSERT INTO room_players (room_code, user_id, name, kind, buy_ins, rebuys, total_in, final_stack, net,
          hands_played, hands_won, showdowns_seen, showdowns_won, vpip_hands, biggest_pot_won)
        VALUES (${code}, ${p.id}, ${p.name}, ${p.kind}, ${p.buyIns}, ${p.rebuys}, ${p.totalIn}, ${p.finalStack}, ${p.net},
          ${p.handsPlayed}, ${p.handsWon}, ${p.showdownsSeen}, ${p.showdownsWon}, ${Math.round((p.vpipPct / 100) * p.handsPlayed)}, ${p.biggestPotWon})
        ON CONFLICT (room_code, user_id) DO UPDATE SET
          name = EXCLUDED.name, buy_ins = EXCLUDED.buy_ins, rebuys = EXCLUDED.rebuys, total_in = EXCLUDED.total_in,
          final_stack = EXCLUDED.final_stack, net = EXCLUDED.net, hands_played = EXCLUDED.hands_played,
          hands_won = EXCLUDED.hands_won, showdowns_seen = EXCLUDED.showdowns_seen, showdowns_won = EXCLUDED.showdowns_won,
          vpip_hands = EXCLUDED.vpip_hands, biggest_pot_won = EXCLUDED.biggest_pot_won`;
    }
  }

  async insertHand(code: string, summary: HandSummary): Promise<void> {
    const rows = await this.sql<{ id: string }[]>`
      INSERT INTO hands (room_code, number, variant_id, betting, pot, summary)
      VALUES (${code}, ${summary.number}, ${summary.variantId}, ${summary.betting}, ${summary.potTotal}, ${this.sql.json(summary as never)})
      RETURNING id`;
    const handId = rows[0]!.id;
    for (const p of summary.players) {
      await this.sql`
        INSERT INTO hand_players (hand_id, user_id, room_code, vpip, pfr, saw_showdown, won_showdown, won, net)
        VALUES (${handId}, ${p.playerId}, ${code}, ${p.vpip}, ${p.pfr}, ${p.sawShowdown}, ${p.wonShowdown}, ${p.won}, ${p.net})`;
    }
  }

  /** Every hand a table played, in order: the history behind its report. */
  async roomHands(code: string): Promise<HandSummary[]> {
    const rows = await this.sql<{ summary: HandSummary }[]>`SELECT summary FROM hands WHERE room_code = ${code} ORDER BY number`;
    return rows.map((r) => r.summary);
  }

  /** Who a room belongs to and what kind it is, as written when it was made; null for a code never used. */
  async roomAccess(code: string): Promise<{ mode: RoomMode; hostId: string } | null> {
    const rows = await this.sql<{ mode: RoomMode; host_id: string }[]>`SELECT mode, host_id FROM rooms WHERE code = ${code}`;
    return rows[0] ? { mode: rows[0].mode, hostId: rows[0].host_id } : null;
  }

  async roomReport(code: string): Promise<NightReport | null> {
    const rows = await this.sql<{ report: NightReport | null }[]>`SELECT report FROM rooms WHERE code = ${code}`;
    return rows[0]?.report ?? null;
  }

  /**
   * One kind of table's totals and one page of its nights, newest first:
   * friends' tables, solo or trainer, which count apart. The totals cover
   * every night, whatever the page; `totals.nights` is how many there are to
   * page through. Hands follow their room's mode through the same join, so
   * nothing about a hand is stored twice.
   */
  async lifetimeStats(userId: string, mode: RoomMode = 'friends', page: { limit: number; offset: number } = { limit: 15, offset: 0 }): Promise<{
    nights: { code: string; name: string; endedAt: Date; net: number; finalStack: number; totalIn: number; handsPlayed: number }[];
    totals: { nights: number; net: number; handsPlayed: number; handsWon: number; showdownsSeen: number; showdownsWon: number; vpipHands: number; biggestPotWon: number };
  }> {
    const nights = await this.sql<{ code: string; name: string; endedAt: Date; net: number; finalStack: number; totalIn: number; handsPlayed: number }[]>`
      SELECT r.code, r.name, r.ended_at AS "endedAt", rp.net, rp.final_stack AS "finalStack", rp.total_in AS "totalIn", rp.hands_played AS "handsPlayed"
      FROM room_players rp JOIN rooms r ON r.code = rp.room_code
      WHERE rp.user_id = ${userId} AND r.ended_at IS NOT NULL AND r.mode = ${mode}
      ORDER BY r.ended_at DESC, r.code DESC
      LIMIT ${page.limit} OFFSET ${page.offset}`;
    const totals = await this.sql<{ nights: number; net: number; handsPlayed: number; handsWon: number; showdownsSeen: number; showdownsWon: number; vpipHands: number; biggestPotWon: number }[]>`
      SELECT count(*)::int AS nights, coalesce(sum(net),0)::int AS net, coalesce(sum(hands_played),0)::int AS "handsPlayed",
        coalesce(sum(hands_won),0)::int AS "handsWon", coalesce(sum(showdowns_seen),0)::int AS "showdownsSeen",
        coalesce(sum(showdowns_won),0)::int AS "showdownsWon", coalesce(sum(vpip_hands),0)::int AS "vpipHands",
        coalesce(max(biggest_pot_won),0)::int AS "biggestPotWon"
      FROM room_players rp JOIN rooms r ON r.code = rp.room_code
      WHERE rp.user_id = ${userId} AND r.ended_at IS NOT NULL AND r.mode = ${mode}`;
    return { nights, totals: totals[0]! };
  }

  // ---- table templates ----

  async listTemplates(userId: string): Promise<TableTemplate[]> {
    const rows = await this.sql<{ id: string; name: string; settings: unknown; updated_at: Date }[]>`
      SELECT id, name, settings, updated_at FROM table_templates WHERE user_id = ${userId} ORDER BY lower(name)`;
    return rows.map((r) => ({ id: r.id, name: r.name, settings: r.settings, updatedAt: r.updated_at.getTime() }));
  }

  /** Refused when the identity already keeps `max` templates or one by this name. */
  async insertTemplate(id: string, userId: string, name: string, settings: unknown, max: number): Promise<TemplateWrite> {
    try {
      const rows = await this.sql`
        INSERT INTO table_templates (id, user_id, name, settings)
        SELECT ${id}, ${userId}, ${name}, ${this.sql.json(settings as never)}
        WHERE (SELECT count(*) FROM table_templates WHERE user_id = ${userId}) < ${max}
        RETURNING id`;
      return rows.length ? 'ok' : 'full';
    } catch (e) {
      if (isUniqueViolation(e)) return 'exists';
      throw e;
    }
  }

  async updateTemplate(id: string, userId: string, change: { name?: string; settings?: unknown }): Promise<TemplateWrite> {
    const settings = change.settings === undefined ? null : this.sql.json(change.settings as never);
    try {
      const rows = await this.sql`
        UPDATE table_templates
        SET name = coalesce(${change.name ?? null}::text, name),
            settings = coalesce(${settings}::jsonb, settings),
            updated_at = now()
        WHERE id = ${id} AND user_id = ${userId}
        RETURNING id`;
      return rows.length ? 'ok' : 'missing';
    } catch (e) {
      if (isUniqueViolation(e)) return 'exists';
      throw e;
    }
  }

  async deleteTemplate(id: string, userId: string): Promise<boolean> {
    const rows = await this.sql`DELETE FROM table_templates WHERE id = ${id} AND user_id = ${userId} RETURNING id`;
    return rows.length > 0;
  }

  async close(): Promise<void> {
    await this.sql.end();
  }
}
