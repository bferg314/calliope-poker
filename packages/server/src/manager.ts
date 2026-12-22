import { randomInt, randomUUID } from 'node:crypto';
import {
  EngineError, betInput, chooseInput, drawInput, eligibleSeats, fullDeck, listVariants, mulberry32, reduce, seatBlock, shuffle, skipNote, summaryFor, variantIdsOf, viewFor, type Rng,
  type Action, type BetInput, type HandState, type HandSummary, type TableEvent, type TableState,
} from '@calliope/engine';
import { classicId, decideBet, decideChoice, decideDraw, getBot, pickBotName, type Bot } from '@calliope/bots';
import {
  BOT_PERSONALITIES, DEFAULT_PRACTICE_CHOICE, isPractice, MAX_HANDS_LIMIT, PRACTICE_BOT_STYLES, PRACTICE_SEATS, practiceChoiceError, practiceKey, practiceName,
  practiceSettings, roomSettingsSchema, seatedBotKind, sameStakes, SHARP_UNFIT_MESSAGE, sharpFitsTable, TRAINER_UNFIT_MESSAGE, type ActiveRoom, type BotKind, type BotPersonality, type ClientMessage,
  type HostCommand, type LevelSchedule, type MemberView, type NightReport, type PracticeChoice, type PracticeMode, type RoomMode, type RoomSettings, type RoomView, type ServerMessage, type VariantInfo,
} from '@calliope/shared';
import type { BotRunner } from './bot-pool.js';
import {
  absorbDowntime, buildReport, currentStakes, elapsedPlayingMs, emptyLedger, endsAtOf, handCapReached, handsDealt, handsLimitOf,
  levelViewOf, migrateClock, newRoom, nightIsUp, onLastHand, randomRoomCode, remainingMs, seatOf, stakeConfigFrom, stakesAtLevel,
  nonStakeConfigFrom, targetLevel, type RoomQuota, type RoomRecord,
} from './room.js';

/** How long a finished table stays live, so people can read the report and grab tickets. */
export const ENDED_RETENTION_MS = 6 * 60 * 60 * 1000;

/** Why the server, rather than the table's host, is shutting a table down. */
export type CloseReason = 'limit' | 'idle' | 'abandoned' | 'admin';

const CLOSE_MESSAGES: Record<CloseReason, string> = {
  limit: 'This table reached the server\'s time limit.',
  idle: 'This table was closed because nobody was using it.',
  abandoned: 'This table was closed because nobody had been at it for a long time.',
  admin: 'Whoever runs this server closed this table.',
};

export class RoomError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'RoomError';
    this.code = code;
  }
}

export interface Client {
  userId: string;
  send(msg: ServerMessage): void;
  /** Hang up on this client. The manager has no other handle on the socket. */
  close?(code: number, reason: string): void;
}

export interface RoomRuntime {
  record: RoomRecord;
  clients: Set<Client>;
  timer: NodeJS.Timeout | null;
  deadline: number | null;
  /** Consecutive timeouts per seat, to sit out absent players. */
  timeouts: Record<number, number>;
  /** The table has been cancelled; this runtime is dead and must not persist. */
  cancelled: boolean;
  /** Since when no person has been connected, or null while someone is. */
  humansAwaySince: number | null;
  /** The report on its way to Postgres. The room may not be evicted before it lands. */
  reportWrite: Promise<void> | null;
  /** Counts every change to the table. Runtime only: it never goes to Redis. */
  version: number;
  /** The one bot decision this room is waiting on from the worker pool, or null. */
  botPending: PendingBot | null;
  /**
   * Test mode only (config.ts): the room's own seeded generator, which then deals
   * its decks, draws its seats and its bots' names and styles, and makes its
   * classic bots' decisions, so a test table plays the same every run. Runtime
   * only: a room restored after a restart goes back to chance.
   */
  seeded: Rng | null;
}

/** A bot decision asked of the worker pool. The reply counts only while all of this still holds. */
interface PendingBot {
  /** Runtime only, unique to this request. */
  token: number;
  /** The room's `version` when it was asked: any change to the table since voids it. */
  version: number;
  kind: 'bet';
  seat: number;
  playerId: string;
}

export interface ManagerDeps {
  persist(record: RoomRecord): Promise<void>;
  /** The exact inverse of persist. Must succeed, or the table comes back. */
  forget(record: RoomRecord): Promise<void>;
  onRoomCancelled(record: RoomRecord): Promise<void>;
  onRoomCreated(record: RoomRecord): Promise<void>;
  onRoomStarted(record: RoomRecord): Promise<void>;
  onHandSettled(record: RoomRecord, summary: HandSummary): Promise<void>;
  onNightEnded(record: RoomRecord, report: NightReport): Promise<void>;
  /** When the server will close this table, or null if it never will. */
  expiresAt?(record: RoomRecord): number | null;
  /** Where costly bot decisions run. Absent: every bot decides inline, on this thread. */
  bots?: BotRunner | null;
  publicUrl: string;
  log: (msg: string, extra?: unknown) => void;
}

const rng = (): number => randomInt(1_000_000) / 1_000_000;

/** A room's integer chance, [0, n): its seed's in test mode, otherwise the crypto one. */
const intOf = (rt: RoomRuntime): Rng => rt.seeded ?? ((n: number) => randomInt(n));
/** The same as a float in [0, 1), for bot decisions and names. */
const floatOf = (rt: RoomRuntime): (() => number) => (rt.seeded ? () => rt.seeded!(1_000_000) / 1_000_000 : rng);

/** A seed string as the 32 bits mulberry32 takes (FNV-1a). */
function seedBits(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** Bots whose decisions cost enough to run in the worker pool. Classic bots stay inline. */
function offThread(bot: Bot): boolean {
  return bot.id.startsWith('sharp:');
}

export class RoomManager {
  readonly rooms = new Map<string, RoomRuntime>();
  private botTokens = 0;
  constructor(private readonly deps: ManagerDeps) {}

  // ---------- lifecycle ----------

  restore(records: RoomRecord[]): void {
    const now = Date.now();
    for (const record of records) {
      // Finished long enough ago that Postgres is the only place it lives now.
      if (record.phase === 'ended' && record.endedAt !== null && now - record.endedAt > ENDED_RETENTION_MS) {
        void this.deps.forget(record).catch((e) => this.deps.log(`could not drop finished room ${record.code}`, e));
        continue;
      }
      try {
        migrateClock(record, now);
      } catch (e) {
        this.deps.log(`could not restore room ${record.code}`, e);
        continue;
      }
      const slept = absorbDowntime(record, now);
      if (slept) this.deps.log(`room ${record.code} came back paused after downtime`);
      const rt = this.runtime(record);
      this.rooms.set(record.code, rt);
      if (record.phase !== 'ended') this.armTimers(rt);
    }
  }

  private runtime(record: RoomRecord): RoomRuntime {
    // Counted as away from the start, so a table nobody ever opens is not kept forever.
    return { record, clients: new Set(), timer: null, deadline: null, timeouts: {}, cancelled: false, humansAwaySince: Date.now(), reportWrite: null, version: 0, botPending: null, seeded: null };
  }

  /**
   * Open a table. Everything up to adding it to `rooms` is synchronous, so a
   * caller that checked the limits just before cannot be overtaken.
   */
  async create(
    host: { id: string; name: string },
    opts: { name?: string; passwordHash?: string | null; settings?: Partial<RoomSettings>; code?: string; quota?: RoomQuota | null; mode?: RoomMode },
  ): Promise<RoomRecord> {
    const rt = this.open(host, opts);
    await this.deps.onRoomCreated(rt.record);
    await this.deps.persist(rt.record);
    return rt.record;
  }

  /** The synchronous part of `create`: the room is in `rooms` when this returns. */
  private open(
    host: { id: string; name: string },
    opts: {
      name?: string; passwordHash?: string | null; settings?: Partial<RoomSettings>; code?: string; quota?: RoomQuota | null; mode?: RoomMode;
      maxSeats?: number; practiceKey?: string;
    },
  ): RoomRuntime {
    let code = opts.code && !this.rooms.has(opts.code) ? opts.code : randomRoomCode();
    while (this.rooms.has(code)) code = randomRoomCode();
    if (opts.settings) roomSettingsSchema.partial().parse(opts.settings);
    const record = newRoom({
      code, host, name: opts.name, passwordHash: opts.passwordHash ?? null, settings: opts.settings, quota: opts.quota ?? null, mode: opts.mode ?? 'friends',
      maxSeats: opts.maxSeats, practiceKey: opts.practiceKey, now: Date.now(),
    });
    const rt = this.runtime(record);
    this.rooms.set(code, rt);
    return rt;
  }

  /**
   * Start a practice table in one go: open it with six seats, seat the
   * opener and five bots, and deal the game and length they chose (hold'em
   * with no set length when they chose nothing). The room is in `rooms` before the first await, so the caller's
   * admission check cannot be overtaken. If any step fails, whatever was made
   * is thrown away, Redis first, so no stranded lobby holds a quota slot or
   * comes back on a restart.
   */
  async startPractice(
    host: { id: string; name: string },
    opts: { mode: PracticeMode; code: string; quota: RoomQuota | null; choice?: PracticeChoice },
  ): Promise<RoomRecord> {
    const choice = opts.choice ?? DEFAULT_PRACTICE_CHOICE;
    const refused = practiceChoiceError(opts.mode, choice);
    if (refused) throw new RoomError('bad-practice', refused);
    const settings = practiceSettings(opts.mode, choice);
    const rt = this.open(host, {
      name: practiceName(opts.mode, choice), settings, code: opts.code, quota: opts.quota, mode: opts.mode,
      maxSeats: PRACTICE_SEATS, practiceKey: practiceKey(opts.mode, choice),
    });
    try {
      await this.deps.onRoomCreated(rt.record);
      await this.deps.persist(rt.record);
      if (rt.cancelled) throw new RoomError('cancelled', 'That table was closed before it started.');
      this.sit(rt, host.id, 0);
      const kind = seatedBotKind(opts.mode, settings);
      PRACTICE_BOT_STYLES.forEach((style, i) => this.addBot(rt, i + 1, style, kind));
      this.host(rt, { kind: 'start' });
      return rt.record;
    } catch (e) {
      await this.abandon(rt);
      throw e;
    }
  }

  /**
   * A practice table this person started moments ago for the same game and
   * length, so a second click on the same thing lands on the table the first
   * one made. `key` is `practiceKey(mode, choice)`, as recorded on the room.
   */
  recentPractice(userId: string, key: string, now: number, withinMs: number): RoomRecord | null {
    for (const rt of this.rooms.values()) {
      const r = rt.record;
      if (!isPractice(r.mode)) continue;
      const made = r.practiceKey ?? practiceKey(r.mode, DEFAULT_PRACTICE_CHOICE);
      if (!rt.cancelled && made === key && r.hostId === userId && r.phase !== 'ended' && now - r.createdAt <= withinMs) return r;
    }
    return null;
  }

  /** Throw away a table that never properly started. Best effort, and logged. */
  private async abandon(rt: RoomRuntime): Promise<void> {
    const r = rt.record;
    rt.cancelled = true;
    if (rt.timer) { clearTimeout(rt.timer); rt.timer = null; }
    try {
      await this.deps.forget(r);
    } catch (e) {
      this.deps.log(`could not drop the half-made table ${r.code}`, e);
    }
    if (this.rooms.get(r.code) === rt) this.rooms.delete(r.code);
    void this.deps.onRoomCancelled(r).catch((e) => this.deps.log('onRoomCancelled failed', e));
  }

  get(code: string): RoomRuntime | undefined {
    return this.rooms.get(code);
  }

  /**
   * Test mode only (the route is not there otherwise): deal this room from a
   * seed. Its host asks, before the first hand and before any bot sits, so the
   * whole night follows from the seed.
   */
  seed(code: string, userId: string, seed: string): void {
    const rt = this.rooms.get(code);
    if (!rt) throw new RoomError('no-room', 'No table with that code');
    const r = rt.record;
    if (r.hostId !== userId) throw new RoomError('not-host', 'Only the host can seed a table');
    if (r.phase !== 'lobby' || Object.values(r.members).some((m) => m.kind === 'bot')) {
      throw new RoomError('too-late', 'Seed a table before any bot sits and before the first hand');
    }
    rt.seeded = mulberry32(seedBits(seed));
  }

  join(rt: RoomRuntime, user: { id: string; name: string }): void {
    if (rt.cancelled) throw new RoomError('cancelled', 'That table was cancelled.');
    const r = rt.record;
    // A practice table takes nobody but its owner, whatever route they came by.
    if (isPractice(r.mode) && user.id !== r.hostId) throw new RoomError('no-room', 'No table with that code');
    if (!r.members[user.id]) {
      r.members[user.id] = { id: user.id, name: user.name, kind: 'human', joinedAt: Date.now() };
      this.afterChange(rt);
    } else if (r.members[user.id]!.name !== user.name) {
      r.members[user.id]!.name = user.name;
      const seat = seatOf(r, user.id);
      if (seat !== -1) this.dispatch(rt, { type: 'rename', seat, name: user.name });
      else this.afterChange(rt);
    }
  }

  connect(rt: RoomRuntime, client: Client): void {
    rt.clients.add(client);
    rt.humansAwaySince = null;
    client.send({ type: 'snapshot', room: this.view(rt, client.userId) });
    this.broadcast(rt); // others see the connection state change
  }

  disconnect(rt: RoomRuntime, client: Client): void {
    rt.clients.delete(client);
    if (rt.clients.size === 0) rt.humansAwaySince = Date.now();
    if (rt.cancelled) return; // there is no room left to describe
    this.broadcast(rt);
  }

  // ---------- messages ----------

  handle(rt: RoomRuntime, userId: string, msg: ClientMessage, client: Client): void | Promise<void> {
    const r = rt.record;
    if (rt.cancelled) throw new RoomError('cancelled', 'The host cancelled this table.');
    if (!r.members[userId]) throw new RoomError('not-a-member', 'Join the room first');
    switch (msg.type) {
      case 'ping':
        client.send({ type: 'pong', now: Date.now() });
        return;
      case 'action': {
        const seat = this.requireSeat(r, userId);
        this.dispatch(rt, { type: 'action', seat, action: msg.action });
        return;
      }
      case 'choose-variant': {
        const seat = this.requireSeat(r, userId);
        this.dispatch(rt, { type: 'choose-variant', seat, variantId: msg.variantId, wild: msg.wild });
        return;
      }
      case 'discard': {
        const seat = this.requireSeat(r, userId);
        this.dispatch(rt, { type: 'discard', seat, cards: msg.cards });
        return;
      }
      case 'sit':
        this.sit(rt, userId, msg.seat);
        return;
      case 'stand':
        this.stand(rt, userId);
        return;
      case 'sit-out': {
        const seat = this.requireSeat(r, userId);
        this.dispatch(rt, { type: 'sit-out', seat, out: msg.out });
        return;
      }
      case 'rebuy':
        this.rebuy(rt, userId);
        return;
      case 'host':
        if (r.hostId !== userId) throw new RoomError('not-host', 'Only the host can do that');
        return this.host(rt, msg.command);
      default:
        throw new RoomError('bad-message', 'Unknown message');
    }
  }

  private requireSeat(r: RoomRecord, userId: string): number {
    const seat = seatOf(r, userId);
    if (seat === -1) throw new RoomError('not-seated', 'Take a seat first');
    return seat;
  }

  private sit(rt: RoomRuntime, playerId: string, seat: number): void {
    const r = rt.record;
    if (r.phase === 'ended') throw new RoomError('ended', 'This session is over');
    if (seatOf(r, playerId) !== -1) throw new RoomError('already-seated', 'You already have a seat');
    const m = r.members[playerId]!;
    const ledger = r.ledger[playerId] ?? emptyLedger();
    const chips = r.settings.chips.buyInChips;
    const isRebuy = ledger.buyIns > 0;
    if (isRebuy && !this.rebuyAllowed(r, ledger)) throw new RoomError('no-rebuy', 'Re-buys are closed');
    this.dispatch(rt, { type: 'sit', seat, player: { id: playerId, name: m.name, kind: m.kind }, stack: chips }, false);
    if (isRebuy) ledger.rebuys++; else ledger.buyIns++;
    ledger.totalIn += chips;
    r.ledger[playerId] = ledger;
    this.afterChange(rt);
  }

  /** Seat a new bot; with no personality given, one is drawn at random. Sharp only sits where it plays every hand. */
  private addBot(rt: RoomRuntime, seat: number, personality?: BotPersonality, bot: BotKind = 'classic'): void {
    const r = rt.record;
    if (bot === 'sharp' && !sharpFitsTable(r.settings)) throw new RoomError('bot-unfit', SHARP_UNFIT_MESSAGE);
    const taken = Object.values(r.members).map((m) => m.name);
    const id = `bot:${randomUUID().slice(0, 8)}`;
    const style = personality ?? BOT_PERSONALITIES[intOf(rt)(BOT_PERSONALITIES.length)]!;
    r.members[id] = { id, name: pickBotName(taken, floatOf(rt)), kind: 'bot', personality: style, ...(bot === 'sharp' ? { bot } : {}), joinedAt: Date.now() };
    try {
      this.sit(rt, id, seat);
    } catch (e) {
      delete r.members[id];
      throw e;
    }
  }

  private stand(rt: RoomRuntime, playerId: string): void {
    const r = rt.record;
    const seat = this.requireSeat(r, playerId);
    const stack = r.table.seats[seat]!.stack;
    this.dispatch(rt, { type: 'stand', seat }, false);
    const ledger = r.ledger[playerId] ?? emptyLedger();
    ledger.cashedOut += stack;
    r.ledger[playerId] = ledger;
    this.afterChange(rt);
  }

  /**
   * Draw the seats: the same seats stay filled, so the host's spacing of the
   * table holds, but who sits in which is shuffled. Done once, as the first
   * hand is dealt; from then on moving seats means leaving the table.
   */
  private shuffleSeats(rt: RoomRuntime): void {
    const seats = rt.record.table.seats;
    const filled = seats.map((s, i) => (s ? i : -1)).filter((i) => i !== -1);
    const drawn = [...filled];
    for (let i = drawn.length - 1; i > 0; i--) {
      const j = intOf(rt)(i + 1);
      [drawn[i], drawn[j]] = [drawn[j]!, drawn[i]!];
    }
    const order = seats.map((_, i) => i);
    filled.forEach((seat, k) => { order[seat] = drawn[k]!; });
    this.dispatch(rt, { type: 'arrange-seats', order }, false);
    rt.timeouts = {};
  }

  private rebuyAllowed(r: RoomRecord, ledger: { rebuys: number }): boolean {
    const rb = r.settings.rebuys;
    if (!rb.allowed) return false;
    if (rb.maxCount !== null && ledger.rebuys >= rb.maxCount) return false;
    if (rb.untilMinutes !== null && r.clock.startedAt !== null && elapsedPlayingMs(r, Date.now()) > rb.untilMinutes * 60_000) return false;
    return true;
  }

  canRebuy(r: RoomRecord, playerId: string): boolean {
    if (r.phase === 'ended' || r.phase === 'lobby') return false;
    const seat = seatOf(r, playerId);
    if (seat === -1) return false;
    const st = r.table.seats[seat]!;
    if (st.stack >= r.settings.chips.buyInChips) return false;
    const ledger = r.ledger[playerId] ?? emptyLedger();
    if (!this.rebuyAllowed(r, ledger)) return false;
    const h = r.table.hand;
    if (h && h.stage !== 'settled' && h.players[seat] && !h.players[seat]!.folded) return false;
    return true;
  }

  private rebuy(rt: RoomRuntime, playerId: string): void {
    const r = rt.record;
    if (!this.canRebuy(r, playerId)) throw new RoomError('no-rebuy', 'You cannot re-buy right now');
    const seat = seatOf(r, playerId);
    const chips = r.settings.chips.buyInChips;
    this.dispatch(rt, { type: 'add-chips', seat, amount: chips }, false);
    const ledger = r.ledger[playerId]!;
    ledger.rebuys++;
    ledger.totalIn += chips;
    this.afterChange(rt);
  }

  private host(rt: RoomRuntime, cmd: HostCommand): void | Promise<void> {
    const r = rt.record;
    if (r.phase === 'ended' && cmd.kind !== 'rename-room') throw new RoomError('ended', 'This session is over');
    switch (cmd.kind) {
      case 'start': {
        const now = Date.now();
        if (r.phase === 'lobby') {
          if (eligibleSeats(r.table).length < 2) throw new RoomError('not-enough-players', 'Two players with chips are needed');
          r.clock.startedAt = now;
          r.clock.pausedAt = null;
          r.clock.pausedMs = 0;
          r.clock.bonusMs = 0;
          r.clock.limitMs = r.settings.end.kind === 'time' ? r.settings.end.minutes * 60_000 : null;
          r.clock.appliedLevel = 0;
          r.clock.levelAnchor = { atMs: 0, atHands: r.hands.length, level: 0 };
          if (r.settings.shuffleSeats) this.shuffleSeats(rt);
          void this.deps.onRoomStarted(r).catch((e) => this.deps.log('onRoomStarted failed', e));
        } else if (r.phase === 'paused' && r.clock.pausedAt !== null) {
          // Fold the closed pause into the total, then reopen the clock.
          r.clock.pausedMs += Math.max(0, now - r.clock.pausedAt);
          r.clock.pausedAt = null;
        }
        if (r.phase === 'lobby' || r.phase === 'paused') r.phase = 'playing';
        this.afterChange(rt);
        return;
      }
      case 'deal': {
        if (r.phase === 'paused') throw new RoomError('paused', 'Resume dealing first');
        if (r.phase !== 'playing') throw new RoomError('not-playing', 'The table is not playing');
        if (r.table.hand) throw new RoomError('hand-in-progress', 'A hand is already in progress');
        const block = seatBlock(r.table);
        if (block) throw new RoomError('too-many-players', `${block.message}.`);
        this.maybeStartHand(rt);
        return;
      }
      case 'pause':
        if (r.phase === 'playing' || r.phase === 'final-hand') {
          r.phase = 'paused';
          // The button promises "pause after this hand", so the clock keeps
          // running until that hand is done; afterHand closes it.
          if (r.table.hand === null) this.freezeClock(r);
        }
        this.afterChange(rt);
        return;
      case 'set-settings': {
        const next = roomSettingsSchema.parse({ ...r.settings, ...cmd.settings });
        // The coach supports what sharp plays and nothing else.
        if (r.mode === 'trainer' && !sharpFitsTable(next)) throw new RoomError('trainer-settings', TRAINER_UNFIT_MESSAGE);
        for (const id of variantIdsOf(next.variantMode)) {
          if (!listVariants().some((v) => v.id === id)) throw new RoomError('bad-variant', `Unknown game ${id}`);
        }
        const prev = r.settings;
        r.settings = next;
        // Stakes are deliberately left out here: they move only between hands,
        // through applyLevel, so a settings edit cannot change a live bet size.
        this.dispatch(rt, { type: 'set-config', config: nonStakeConfigFrom(next, r.table.config.maxSeats) }, false);
        // A duration, not an absolute deadline, so an extension survives the edit.
        r.clock.limitMs = next.end.kind === 'time' ? next.end.minutes * 60_000 : null;
        // Extensions are counted against one kind of end; they do not carry to another.
        if (prev.end.kind !== next.end.kind) r.clock.bonusMs = 0;
        if (cadenceChanged(prev.levels, next.levels)) {
          r.clock.levelAnchor = {
            atMs: elapsedPlayingMs(r, Date.now()),
            atHands: r.hands.length,
            level: r.clock.appliedLevel,
          };
        }
        this.applyLevel(rt, Date.now());
        this.unseatUnfitSharp(rt);
        // A raised hand cap takes back the last hand it called; a lowered one
        // calls it, in afterChange, or ends the night between hands.
        if (next.end.kind === 'hands') this.releaseLastHand(r, Date.now());
        this.afterChange(rt);
        return;
      }
      case 'add-bot':
        this.addBot(rt, cmd.seat, cmd.personality, cmd.bot);
        return;
      case 'fill-bots': {
        const open = r.table.seats.map((s, i) => (s ? -1 : i)).filter((i) => i !== -1);
        if (open.length === 0) throw new RoomError('table-full', 'Every seat is taken');
        // A practice table fills with sharp while it plays every hand there.
        const kind = seatedBotKind(r.mode, r.settings);
        for (const seat of open.slice(0, cmd.count)) this.addBot(rt, seat, undefined, kind);
        return;
      }
      case 'remove-player': {
        const m = r.members[cmd.playerId];
        if (!m) throw new RoomError('no-such-player', 'No such player');
        if (m.id === r.hostId) throw new RoomError('cannot-remove-host', 'The host cannot be removed');
        if (seatOf(r, m.id) !== -1) this.stand(rt, m.id);
        if (m.kind === 'bot') { delete r.members[m.id]; delete r.ledger[m.id]; }
        for (const c of rt.clients) if (c.userId === m.id && m.kind === 'human') c.send({ type: 'error', code: 'removed', message: 'The host removed you from the table' });
        this.afterChange(rt);
        return;
      }
      case 'extend': {
        const now = Date.now();
        if ((cmd.minutes === undefined) === (cmd.hands === undefined)) {
          throw new RoomError('bad-extend', 'Add minutes or hands, not both.');
        }
        if (cmd.hands !== undefined) {
          // Hands lengthen only a night that ends on a count of them.
          if (r.settings.end.kind !== 'hands') throw new RoomError('extend-unit', 'This session does not end after a number of hands. Add minutes instead.');
          const total = r.settings.end.hands + cmd.hands;
          if (total > MAX_HANDS_LIMIT) throw new RoomError('extend-too-long', `A session can run to ${MAX_HANDS_LIMIT} hands at most.`);
          r.settings = { ...r.settings, end: { kind: 'hands', hands: total } };
          this.releaseLastHand(r, now);
          this.afterChange(rt);
          return;
        }
        // Minutes never turn a night of so many hands into a timed one.
        if (r.settings.end.kind === 'hands') throw new RoomError('extend-unit', 'This session ends after a number of hands. Add hands instead.');
        const add = cmd.minutes! * 60_000;
        const elapsed = elapsedPlayingMs(r, now);
        if (r.settings.end.kind === 'at') {
          // A clock deadline moves later; past it, the N minutes run from now.
          const overrun = Math.max(0, now - (r.settings.end.at + r.clock.bonusMs));
          r.clock.bonusMs += add + overrun;
        } else if (r.clock.limitMs === null) {
          // An open-ended night becomes a timed one, running from now.
          r.settings = { ...r.settings, end: { kind: 'time', minutes: cmd.minutes! } };
          r.clock.limitMs = add;
          r.clock.bonusMs = elapsed;
        } else {
          // Adding time after the clock already ran out still means a full N minutes.
          const overrun = Math.max(0, elapsed - (r.clock.limitMs + r.clock.bonusMs));
          r.clock.bonusMs += add + overrun;
        }
        this.releaseLastHand(r, now);
        this.afterChange(rt);
        return;
      }
      case 'cancel-room':
        return this.cancelRoom(rt, 'cancelled', 'The host cancelled this table.');
      case 'end-night':
        this.requestEnd(rt);
        return;
      case 'transfer-host': {
        if (isPractice(r.mode)) throw new RoomError('practice', 'A practice table stays with whoever started it.');
        const m = r.members[cmd.playerId];
        if (!m || m.kind !== 'human') throw new RoomError('no-such-player', 'Pick a person at the table');
        r.hostId = m.id;
        this.afterChange(rt);
        return;
      }
      case 'rename-room':
        r.name = cmd.name;
        this.afterChange(rt);
        return;
    }
  }

  // ---------- engine ----------

  /** Apply an engine event. Throws RoomError on illegal events. */
  private dispatch(rt: RoomRuntime, event: TableEvent, settle = true): void {
    const r = rt.record;
    let result;
    try {
      result = reduce(r.table, event);
    } catch (e) {
      if (e instanceof EngineError) throw new RoomError(e.code, e.message);
      throw e;
    }
    r.table = result.state;
    // Whatever a bot was asked about the table before this, the answer no longer counts.
    rt.version++;
    rt.botPending = null;
    for (const effect of result.effects) {
      if (effect.type === 'hand-settled') {
        r.hands.push(effect.summary);
        r.lastHand = effect.summary;
        void this.deps.onHandSettled(r, effect.summary).catch((e) => this.deps.log('onHandSettled failed', e));
      }
    }
    if (event.type === 'action' || event.type === 'choose-variant' || event.type === 'discard') rt.timeouts[event.seat] = 0;
    if (settle) this.afterChange(rt);
  }

  /** Close the clock at this instant. Idempotent. */
  private freezeClock(r: RoomRecord): void {
    if (r.clock.startedAt !== null && r.clock.pausedAt === null) r.clock.pausedAt = Date.now();
  }

  /**
   * Move the table to the level the schedule calls for. The only place stakes
   * ever change. Returns true if they moved.
   */
  private applyLevel(rt: RoomRuntime, now: number): boolean {
    const r = rt.record;
    if (r.table.hand !== null) return false; // never mid-hand
    if (r.clock.startedAt === null) return false;
    const target = targetLevel(r, now);
    const stakes = stakesAtLevel(r, target);
    if (target === r.clock.appliedLevel && sameStakes(stakes, currentStakes(r))) return false;
    try {
      this.dispatch(rt, { type: 'set-config', config: stakeConfigFrom(stakes) }, false);
    } catch (e) {
      this.deps.log(`level ${target} rejected in ${r.code}`, e);
      return false; // appliedLevel untouched, so the next hand retries
    }
    r.clock.appliedLevel = target;
    return true;
  }

  /**
   * Undo a last hand that the clock or the hand cap called, once an extension
   * or a raised cap leaves room for more. Never one the host or the server
   * asked for.
   */
  private releaseLastHand(r: RoomRecord, now: number): void {
    if (r.phase !== 'final-hand' || r.endRequested) return;
    if (onLastHand(r) || nightIsUp(r, now)) return;
    r.phase = 'playing';
  }

  private afterChange(rt: RoomRuntime): void {
    if (rt.cancelled) return; // never write a cancelled table back to Redis
    const r = rt.record;
    // Read from what is persisted, so a restart (which turns a last hand into
    // a pause, and resuming into play) cannot lose it: the hand being played
    // is the last when the cap says so, or when the end was asked for.
    if (r.phase === 'playing' && (r.endRequested || (r.table.hand && onLastHand(r)))) r.phase = 'final-hand';
    // A dealer's choice called off because no game fits any more was never
    // dealt, so it was not the last hand either.
    if (r.phase === 'final-hand' && !r.endRequested && !r.table.hand && !handCapReached(r) && seatBlock(r.table)) r.phase = 'playing';
    this.syncHold(r, Date.now());
    r.clock.tickedAt = Date.now();
    this.armTimers(rt);
    void this.deps.persist(rt.record).catch((e) => this.deps.log('persist failed', e));
    this.broadcast(rt);
  }

  private schedule(rt: RoomRuntime, ms: number, fn: () => void): void {
    if (rt.timer) clearTimeout(rt.timer);
    rt.timer = setTimeout(() => {
      rt.timer = null;
      try { fn(); } catch (e) { this.deps.log(`timer failed in ${rt.record.code}`, e); }
    }, Math.max(0, ms));
  }

  private armTimers(rt: RoomRuntime): void {
    if (rt.cancelled) return;
    const r = rt.record;
    const t = r.table;
    const h = t.hand;
    if (rt.timer) { clearTimeout(rt.timer); rt.timer = null; }
    rt.deadline = null;
    if (r.phase === 'ended') return;
    const now = Date.now();

    if (h && h.stage === 'choosing' && h.chooser !== null) {
      const seat = h.chooser;
      const st = t.seats[seat];
      if (st?.kind === 'bot') {
        this.schedule(rt, 600 + randomInt(900), () => this.botChoose(rt, seat));
      } else {
        rt.deadline = now + r.settings.actionSeconds * 1000;
        this.schedule(rt, rt.deadline - now, () => this.safeDispatch(rt, { type: 'timeout', seat }));
      }
      return;
    }

    if (h && h.stage === 'discarding' && h.round.actor !== null) {
      const seat = h.round.actor;
      const st = t.seats[seat];
      if (st?.kind === 'bot') {
        this.schedule(rt, 600 + randomInt(1200), () => this.botDiscard(rt, seat));
      } else {
        rt.deadline = now + r.settings.actionSeconds * 1000;
        this.schedule(rt, rt.deadline - now, () => this.safeDispatch(rt, { type: 'timeout', seat }));
      }
      return;
    }

    if (h && h.stage === 'betting' && h.round.actor !== null) {
      const seat = h.round.actor;
      const st = t.seats[seat];
      if (st?.kind === 'bot') {
        this.schedule(rt, 700 + randomInt(1600), () => this.botAct(rt, seat));
      } else {
        rt.deadline = now + r.settings.actionSeconds * 1000;
        this.schedule(rt, rt.deadline - now, () => this.humanTimeout(rt, seat));
      }
      return;
    }

    if (h && h.stage === 'settled') {
      this.schedule(rt, r.settings.settleSeconds * 1000, () => {
        this.dispatch(rt, { type: 'finish-hand' }, false);
        this.afterHand(rt);
      });
      return;
    }

    if (!h && (r.phase === 'playing' || r.phase === 'final-hand')) {
      if (r.phase === 'final-hand' || handCapReached(r)) { this.endNight(rt); return; }
      // More players than any of its games seats: the table waits, with no timer.
      // Anything that could change that (sitting out, leaving, busting, a re-buy,
      // new settings) comes through here again.
      if (seatBlock(t)) return;
      // With autoDeal off the host deals each hand by hand, via the `deal` command.
      if (r.settings.autoDeal) this.schedule(rt, 900, () => this.maybeStartHand(rt));
    }
  }

  private safeDispatch(rt: RoomRuntime, event: TableEvent): void {
    try {
      this.dispatch(rt, event);
    } catch (e) {
      this.deps.log(`event ${event.type} failed in ${rt.record.code}`, e);
      this.afterChange(rt);
    }
  }

  private humanTimeout(rt: RoomRuntime, seat: number): void {
    const r = rt.record;
    rt.timeouts[seat] = (rt.timeouts[seat] ?? 0) + 1;
    const st = r.table.seats[seat];
    const connected = st ? [...rt.clients].some((c) => c.userId === st.playerId) : false;
    this.dispatch(rt, { type: 'timeout', seat }, false);
    if (st && !connected && (rt.timeouts[seat] ?? 0) >= 2) {
      try { this.dispatch(rt, { type: 'sit-out', seat, out: true }, false); } catch { /* seat may be gone */ }
    }
    this.afterChange(rt);
  }

  /** The bot playing a seat. Each decides from its seat's own input, never the full table. */
  private botFor(rt: RoomRuntime, seat: number): Bot {
    const st = rt.record.table.seats[seat];
    const member = st ? rt.record.members[st.playerId] : undefined;
    const style = member?.personality ?? 'tight';
    return getBot(member?.bot === 'sharp' ? `sharp:${style}` : classicId(style));
  }

  /**
   * After a settings change, turn every sharp bot into a classic bot of the
   * same style if the table no longer suits sharp, and tell the table. A hand
   * already being dealt is finished by the classic bot.
   */
  private unseatUnfitSharp(rt: RoomRuntime): void {
    const r = rt.record;
    if (sharpFitsTable(r.settings)) return;
    const changed = Object.values(r.members).filter((m) => m.bot === 'sharp');
    if (changed.length === 0) return;
    for (const m of changed) delete m.bot;
    const names = changed.map((m) => m.name);
    const who = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
    const message = `${who} ${names.length === 1 ? 'plays as a classic bot' : 'play as classic bots'} now. ${SHARP_UNFIT_MESSAGE}`;
    for (const c of rt.clients) c.send({ type: 'notice', code: 'sharp-to-classic', message });
  }

  private botChoose(rt: RoomRuntime, seat: number): void {
    const r = rt.record;
    const input = chooseInput(r.table, seat, variantIdsOf(r.settings.variantMode));
    if (!input) return;
    // Nothing fits any more: the engine calls the hand off.
    if (input.allowed.length === 0) { this.safeDispatch(rt, { type: 'timeout', seat }); return; }
    this.safeDispatch(rt, { type: 'choose-variant', seat, variantId: decideChoice(this.botFor(rt, seat), input, floatOf(rt)).value });
  }

  private botAct(rt: RoomRuntime, seat: number): void {
    const r = rt.record;
    const h = r.table.hand;
    if (!h || h.stage !== 'betting' || h.round.actor !== seat) return;
    try {
      const input = betInput(r.table, seat);
      if (!input) throw new Error('Bot asked to act out of turn');
      const bot = this.botFor(rt, seat);
      if (this.deps.bots && offThread(bot) && (!bot.plays || bot.plays(input))) {
        this.askPool(rt, seat, bot.id, input);
        return;
      }
      const action = decideBet(bot, input, floatOf(rt)).value;
      this.dispatch(rt, { type: 'action', seat, action });
    } catch (e) {
      this.deps.log(`bot failed in ${r.code}`, e);
      this.safeDispatch(rt, { type: 'timeout', seat });
    }
  }

  /**
   * Send a betting decision to the worker pool. The room waits on one request
   * at most; a timer that fires again for the same decision does not ask twice.
   */
  private askPool(rt: RoomRuntime, seat: number, botId: string, input: BetInput): void {
    const r = rt.record;
    const playerId = r.table.seats[seat]!.playerId;
    const p = rt.botPending;
    if (p && p.version === rt.version && p.seat === seat && p.playerId === playerId) return;
    const pending: PendingBot = { token: ++this.botTokens, version: rt.version, kind: 'bet', seat, playerId };
    rt.botPending = pending;
    this.deps.bots!.run(botId, input, intOf(rt)(0x1_0000_0000)).then(
      (got) => this.applyPooled(rt, pending, () => got.action),
      (e) => {
        this.deps.log(`bot worker failed in ${r.code}; deciding inline with the classic bot`, e);
        this.applyPooled(rt, pending, () => {
          // The same personality's classic bot, from the table as it stands, which has not changed.
          const style = r.members[playerId]?.personality ?? 'tight';
          return decideBet(getBot(classicId(style)), betInput(r.table, seat)!, floatOf(rt)).value;
        });
      },
    );
  }

  /** Whether a pooled decision's answer still counts: the room is live, and nothing at the table has moved. */
  private stillWaiting(rt: RoomRuntime, p: PendingBot): boolean {
    const r = rt.record;
    if (rt.cancelled || this.rooms.get(r.code) !== rt || r.phase === 'ended') return false;
    if (rt.botPending?.token !== p.token || rt.version !== p.version) return false;
    const h = r.table.hand;
    return !!h && h.stage === 'betting' && h.round.actor === p.seat && r.table.seats[p.seat]?.playerId === p.playerId;
  }

  /**
   * Apply a pooled decision, or the inline fallback, through the reducer like
   * any action, if it still counts. If it cannot be decided or is refused,
   * the seat times out, as an inline bot's failure always has.
   */
  private applyPooled(rt: RoomRuntime, p: PendingBot, decide: () => Action): void {
    if (!this.stillWaiting(rt, p)) return;
    rt.botPending = null;
    try {
      this.dispatch(rt, { type: 'action', seat: p.seat, action: decide() });
    } catch (e) {
      this.deps.log(`bot failed in ${rt.record.code}`, e);
      this.safeDispatch(rt, { type: 'timeout', seat: p.seat });
    }
  }

  private botDiscard(rt: RoomRuntime, seat: number): void {
    const r = rt.record;
    const h = r.table.hand;
    if (!h || h.stage !== 'discarding' || h.round.actor !== seat) return;
    try {
      const input = drawInput(r.table, seat);
      if (!input) throw new Error('Bot asked to draw out of turn');
      this.dispatch(rt, { type: 'discard', seat, cards: decideDraw(this.botFor(rt, seat), input, floatOf(rt)).value });
    } catch (e) {
      this.deps.log(`bot draw failed in ${r.code}`, e);
      this.safeDispatch(rt, { type: 'timeout', seat });
    }
  }

  private afterHand(rt: RoomRuntime): void {
    const r = rt.record;
    // A pause requested mid-hand takes hold now the hand is done.
    if (r.phase === 'paused') this.freezeClock(r);
    // Bots re-buy on their own when allowed.
    for (const st of r.table.seats) {
      if (st && st.kind === 'bot' && st.stack === 0 && this.canRebuy(r, st.playerId)) {
        const seat = seatOf(r, st.playerId);
        const chips = r.settings.chips.buyInChips;
        this.dispatch(rt, { type: 'add-chips', seat, amount: chips }, false);
        const ledger = r.ledger[st.playerId] ?? emptyLedger();
        ledger.rebuys++;
        ledger.totalIn += chips;
        r.ledger[st.playerId] = ledger;
      }
    }
    // The cap counts settled hands, so it ends the night whatever the phase says.
    if (r.phase === 'final-hand' || handCapReached(r)) { this.endNight(rt); return; }
    if (r.phase === 'playing' && this.nobodyLeftToPlay(r)) { this.endNight(rt); return; }
    this.afterChange(rt);
  }

  /**
   * Stop the clock while a practice table holds the deal for its owner, once
   * the hand in progress is done, and start it again when they can play. A
   * pause the host asked for owns the clock while it lasts: a hold neither
   * starts during it nor ends it.
   */
  private syncHold(r: RoomRecord, now: number): void {
    const c = r.clock;
    if (!isPractice(r.mode) || c.startedAt === null) return;
    const live = r.phase === 'playing' || r.phase === 'final-hand';
    const holding = live && r.table.hand === null && !this.ownerInPlay(r);
    if (holding && !c.held && c.pausedAt === null) {
      c.pausedAt = now;
      c.held = true;
    } else if (!holding && c.held) {
      // Paused meanwhile: the host's pause keeps the clock stopped from here.
      if (live && c.pausedAt !== null) {
        c.pausedMs += Math.max(0, now - c.pausedAt);
        c.pausedAt = null;
      }
      c.held = false;
    }
  }

  /** The owner of a practice table has a seat, chips, and is not sitting out. */
  private ownerInPlay(r: RoomRecord): boolean {
    const seat = seatOf(r, r.hostId);
    return seat !== -1 && eligibleSeats(r.table).includes(seat);
  }

  /** True when fewer than two players have chips and nobody could re-buy. */
  private nobodyLeftToPlay(r: RoomRecord): boolean {
    const withChips = r.table.seats.filter((s) => s && s.stack > 0).length;
    if (withChips >= 2) return false;
    const busted = r.table.seats.filter((s) => s && s.stack === 0);
    return !busted.some((s) => this.canRebuy(r, s!.playerId));
  }

  private maybeStartHand(rt: RoomRuntime): void {
    const r = rt.record;
    if (r.phase !== 'playing' || r.table.hand) return;
    if (eligibleSeats(r.table).length < 2) {
      if (this.nobodyLeftToPlay(r)) this.endNight(rt);
      return;
    }
    // A practice table is for its owner: the bots do not play on without them.
    // Dealing picks up again when they sit back in or buy back in.
    if (isPractice(r.mode) && !this.ownerInPlay(r)) return;
    if (handCapReached(r)) { this.endNight(rt); return; }
    // Before the last hand is called, the stakes move or anything is counted.
    if (seatBlock(r.table)) return;
    const now = Date.now();
    if (nightIsUp(r, now) || onLastHand(r)) r.phase = 'final-hand';
    this.applyLevel(rt, now);
    // Both jokers go in every time; the engine takes them out unless jokers are wild.
    const deck = shuffle(fullDeck(2), intOf(rt));
    this.safeDispatch(rt, { type: 'start-hand', deck });
    // A rotation that passed a game over tells the table which, and why.
    const skipped = (rt.record.table.hand as HandState | null)?.rotation?.skipped ?? [];
    if (skipped.length > 0) {
      const message = `${skipped.map(skipNote).join('. ')}.`;
      for (const c of rt.clients) c.send({ type: 'notice', code: 'game-skipped', message });
    }
  }

  /**
   * Throw a table away before it has dealt a hand. Ordering matters: Redis is
   * what makes a room real, because `restore` rebuilds everything it holds at
   * boot. So the runtime is marked dead first, Redis has to go before the room
   * leaves memory, and Postgres is a best-effort footnote afterwards.
   *
   * If Redis refuses, nothing has changed and the host can simply try again.
   */
  private async cancelRoom(rt: RoomRuntime, code: string, message: string): Promise<void> {
    const r = rt.record;
    if (rt.cancelled) return;
    if (r.phase !== 'lobby') {
      throw new RoomError('already-started', 'This session has already started. End the session instead.');
    }

    // Before the first await, so nothing that runs during it can persist the
    // room back into Redis through afterChange.
    rt.cancelled = true;
    if (rt.timer) { clearTimeout(rt.timer); rt.timer = null; }

    try {
      await this.deps.forget(r);
    } catch (e) {
      rt.cancelled = false;
      this.armTimers(rt);
      this.deps.log(`could not cancel ${r.code}`, e);
      throw new RoomError('cancel-failed', 'Could not cancel the table. Try again.');
    }

    this.rooms.delete(r.code);
    for (const c of rt.clients) {
      try {
        c.send({ type: 'error', code, message });
        c.close?.(4005, 'cancelled');
      } catch (e) {
        this.deps.log('could not tell a client the table was cancelled', e);
      }
    }
    rt.clients.clear();

    void this.deps.onRoomCancelled(r).catch((e) => this.deps.log('onRoomCancelled failed', e));
  }

  /** End the night: at once between hands, or after the hand being played. */
  private requestEnd(rt: RoomRuntime): void {
    const r = rt.record;
    r.endRequested = true;
    const h = r.table.hand;
    if (h && h.stage !== 'settled') { r.phase = 'final-hand'; this.afterChange(rt); }
    else this.endNight(rt);
  }

  /**
   * The server shutting a table down: over a limit, idle, or by hand from the
   * Server page. A lobby is cancelled outright; a night in progress finishes
   * its hand and ends normally, so everyone still gets the report.
   */
  async close(rt: RoomRuntime, reason: CloseReason): Promise<void> {
    const r = rt.record;
    if (rt.cancelled || r.phase === 'ended') return;
    if (r.phase === 'final-hand') {
      // Already on its last hand; make sure no extension takes that back.
      if (!r.endRequested) { r.endRequested = true; this.afterChange(rt); }
      return;
    }
    const message = CLOSE_MESSAGES[reason];
    this.deps.log(`closing ${r.code}: ${reason}`);
    if (r.phase === 'lobby') return this.cancelRoom(rt, 'closed', message);
    for (const c of rt.clients) {
      try { c.send({ type: 'error', code: 'closing', message: `${message} The hand being played will finish.` }); } catch { /* gone */ }
    }
    this.requestEnd(rt);
  }

  /**
   * Let go of a finished table once its report is safely in Postgres, which is
   * where the report link reads it from after this. Anyone still looking is
   * disconnected, and their page falls back to that copy.
   */
  async evict(rt: RoomRuntime): Promise<boolean> {
    const r = rt.record;
    if (r.phase !== 'ended' || !this.rooms.has(r.code)) return false;
    if (rt.reportWrite) {
      try { await rt.reportWrite; } catch { return false; } // not saved, so keep it
    }
    await this.deps.forget(r);
    this.rooms.delete(r.code);
    for (const c of rt.clients) {
      try {
        c.send({ type: 'error', code: 'no-room', message: 'This session is over and filed away.' });
        c.close?.(4006, 'ended');
      } catch { /* gone */ }
    }
    rt.clients.clear();
    return true;
  }

  private endNight(rt: RoomRuntime): void {
    const r = rt.record;
    if (r.phase === 'ended') return;
    if (rt.timer) { clearTimeout(rt.timer); rt.timer = null; }
    const endedAt = Date.now();
    this.freezeClock(r); // so the report's elapsed time stops moving
    r.phase = 'ended';
    r.endedAt = endedAt;
    r.report = buildReport(r, endedAt);
    rt.reportWrite = this.deps.onNightEnded(r, r.report);
    rt.reportWrite.catch((e) => this.deps.log('onNightEnded failed', e));
    this.afterChange(rt);
  }

  // ---------- views ----------

  /** Every game, in the order the lobby lists them, so a list of them never reshuffles. */
  variants(): VariantInfo[] {
    return listVariants().map((v) => ({
      id: v.id,
      name: v.name,
      family: v.family,
      description: v.description,
      defaultBetting: v.defaultBetting,
      forcedBets: v.forcedBets,
      players: { ...v.players },
      hasDraw: v.streets.some((street) => street.draw !== undefined),
    }));
  }

  view(rt: RoomRuntime, viewerId: string | null): RoomView {
    const r = rt.record;
    const now = Date.now();
    const connected = new Set([...rt.clients].map((c) => c.userId));
    const members: MemberView[] = Object.values(r.members).map((m) => {
      const seat = seatOf(r, m.id);
      return {
        id: m.id, name: m.name, kind: m.kind, connected: m.kind === 'bot' || connected.has(m.id), seat: seat === -1 ? null : seat, isHost: m.id === r.hostId,
        ...(m.kind === 'bot' ? { bot: m.bot ?? 'classic' } : {}),
      };
    });
    const me = viewerId && r.members[viewerId] ? (() => {
      const seat = seatOf(r, viewerId);
      return {
        id: viewerId,
        name: r.members[viewerId]!.name,
        seat: seat === -1 ? null : seat,
        isHost: r.hostId === viewerId,
        canRebuy: this.canRebuy(r, viewerId),
        rebuysUsed: r.ledger[viewerId]?.rebuys ?? 0,
      };
    })() : null;
    const ledger: RoomView['ledger'] = {};
    for (const [id, l] of Object.entries(r.ledger)) ledger[id] = { buyIns: l.buyIns, rebuys: l.rebuys, totalIn: l.totalIn };
    return {
      code: r.code,
      name: r.name,
      mode: r.mode,
      hostId: r.hostId,
      hasPassword: r.passwordHash !== null,
      phase: r.phase,
      settings: r.settings,
      table: viewFor(r.table, viewerId),
      me,
      members,
      ledger,
      clock: {
        startedAt: r.clock.startedAt,
        endsAt: endsAtOf(r, now),
        remainingMs: remainingMs(r, now),
        running: r.clock.startedAt !== null && r.clock.pausedAt === null,
        serverNow: now,
      },
      level: levelViewOf(r, now),
      deadline: rt.deadline,
      lastHand: r.lastHand ? summaryFor(r.lastHand, viewerId) : null,
      handCount: r.hands.length,
      handsPlayed: handsDealt(r),
      handsLimit: handsLimitOf(r),
      report: r.report,
      variants: this.variants(),
      joinUrl: `${this.deps.publicUrl}/r/${r.code}`,
      serverLimit: (() => {
        const expiresAt = r.phase === 'ended' ? null : this.deps.expiresAt?.(r) ?? null;
        return expiresAt === null ? null : { expiresAt };
      })(),
    };
  }

  broadcast(rt: RoomRuntime): void {
    for (const c of rt.clients) {
      try { c.send({ type: 'snapshot', room: this.view(rt, c.userId) }); } catch (e) { this.deps.log('send failed', e); }
    }
  }

  /**
   * Every room this player is still part of, newest activity first, so the
   * landing and profile pages can offer a way straight back to the table.
   */
  activeRoomsFor(userId: string): ActiveRoom[] {
    const out: ActiveRoom[] = [];
    for (const rt of this.rooms.values()) {
      const r = rt.record;
      if (r.phase === 'ended' || !r.members[userId]) continue;
      const seat = seatOf(r, userId);
      const hand = r.table.hand;
      out.push({
        code: r.code,
        name: r.name,
        mode: r.mode,
        phase: r.phase,
        seat: seat === -1 ? null : seat,
        stack: seat === -1 ? 0 : r.table.seats[seat]?.stack ?? 0,
        seated: r.table.seats.filter(Boolean).length,
        handCount: r.hands.length,
        isHost: r.hostId === userId,
        isYourTurn: seat !== -1 && hand?.stage === 'betting' && hand.round.actor === seat,
        isYourChoice: seat !== -1 && hand?.stage === 'choosing' && hand.chooser === seat,
        updatedAt: r.clock.tickedAt,
      });
    }
    // The table waiting on you comes first, then where you are sitting, then the rest.
    return out.sort((a, b) => {
      const urgency = (x: ActiveRoom): number => (x.isYourTurn || x.isYourChoice ? 2 : x.seat !== null ? 1 : 0);
      return urgency(b) - urgency(a) || b.updatedAt - a.updatedAt;
    });
  }

  /** Public info for the join screen. */
  publicInfo(rt: RoomRuntime, viewerId: string | null): { code: string; name: string; hasPassword: boolean; phase: string; players: number; hostName: string; isMember: boolean } {
    const r = rt.record;
    return {
      code: r.code,
      name: r.name,
      hasPassword: r.passwordHash !== null,
      phase: r.phase,
      players: r.table.seats.filter(Boolean).length,
      hostName: r.members[r.hostId]?.name ?? '',
      isMember: viewerId !== null && !!r.members[viewerId],
    };
  }

  tableOf(code: string): TableState | undefined {
    return this.rooms.get(code)?.record.table;
  }
}

/**
 * Only a change of cadence re-bases the ladder. Editing the growth factor or the
 * base stakes moves the numbers without moving the level index, so the blinds
 * can never walk backwards mid-night.
 */
function cadenceChanged(prev: LevelSchedule, next: LevelSchedule): boolean {
  if (prev.kind !== next.kind) return true;
  if (prev.kind === 'time' && next.kind === 'time') return prev.everyMinutes !== next.everyMinutes;
  if (prev.kind === 'hands' && next.kind === 'hands') return prev.everyHands !== next.everyHands;
  return false;
}
