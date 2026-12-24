# Protocol

The web client and any future app talk to the server over a small HTTP API and one websocket per room. Schemas live in `packages/shared/src/` and are enforced with zod on the server.

## Authentication

A session is a random token. The browser gets it as an httpOnly cookie `calliope_session`; it is also returned in the JSON body of `POST /api/auth/new` and `POST /api/auth/recover` so a native app can send it as `Authorization: Bearer <token>`. Websocket connections accept the cookie, the bearer header, or `?token=` in the URL.

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/api/auth/new` | `{ name? }` | `{ user, phrase: string[5], token }` |
| POST | `/api/auth/recover` | `{ name, phrase: string[5] }` | `{ user, token }` (429 after 10 attempts / 15 min) |
| POST | `/api/auth/logout` | | `{ ok }` |
| GET | `/api/me` | | `{ user }` |
| PATCH | `/api/me` | `{ name }` | `{ user }` |
| POST | `/api/me/phrase` | `{ phrase? }` | `{ phrase }` (random when omitted) |
| GET | `/api/me/rooms` | | rooms the player is still part of, for the "back to your game" banner |
| GET | `/api/stats/me?mode=&limit=&offset=` | | `{ mode, totals, nights, page: { limit, offset, total } }`: lifetime stats for one kind of table, `friends` (the default), `solo` or `trainer`, which count apart, and one page of its past nights, newest first. `totals` covers every night whatever the page; `page.total` is how many nights there are. `limit` is 1 to 50 (default 15), `offset` 0 or more (default 0); anything else is a 400 |
| GET | `/api/me/templates` | | `{ templates }`, the identity's saved table setups, by name |
| POST | `/api/me/templates` | `{ name, settings }` | `{ id }`. 409 `template-exists` on a name in use, 409 `templates-full` past 20 |
| PUT | `/api/me/templates/:id` | `{ name?, settings? }` | `{ ok }`. 404 when it is not the asker's |
| DELETE | `/api/me/templates/:id` | | `{ ok }` |
| GET | `/api/variants` | | the registered poker variants |
| POST | `/api/rooms` | `{ name?, password?, settings?, mode? }` | `{ code, joinUrl }`. A practice `mode` starts the table at once, see below |

`joinUrl`, here and in `RoomView`, is relative (`/r/CODE`) unless the operator set `PUBLIC_URL`. A self-hosted server cannot know whether people reach it by LAN address, hostname or proxy, so it declines to guess and the client resolves the link against the address it is already on.
| GET | `/api/rooms/:code` | | public info for the join screen |
| POST | `/api/rooms/:code/join` | `{ password? }` | `{ ok }` |
| GET | `/api/rooms/:code/report` | | the night report once the night has ended |
| GET | `/api/health` | | `{ ok, rooms }` |
| GET | `/api/instance` | | `{ restricted, limits }`, see below. No auth |
| POST | `/api/auth/claim-host` | `{ key }` | `{ user }` with `serverRole` `'owner'` (HOST_KEY) or `'admin'` (an admin key). 403 on a wrong key, 429 after 10 tries / 15 min |
| GET | `/api/server` | | `{ owned, policy, tables }`. Owner or admin |
| PUT | `/api/server/policy` | `InstancePolicy` | `{ policy }`, applied at once. Owner or admin |
| POST | `/api/server/rooms/:code/close` | | `{ ok }`. Owner or admin |
| POST | `/api/server/close-empty` | | `{ closed }`. Closes every table nobody has open. Owner or admin |
| GET | `/api/server/admins` | | `{ keys }`, never the keys themselves. Owner only |
| POST | `/api/server/admins` | `{ label }` | `{ id, key }`. The only time the key is sent. Owner only |
| DELETE | `/api/server/admins/:id` | | `{ ok }`. Revokes one key. Owner only |
| DELETE | `/api/server/admins` | | `{ revoked }`. Revokes every key. Owner only |

Errors are `{ error: { code, message } }` with a 4xx/5xx status. `message` is safe to show to players.

### Table templates

A template (`packages/shared/src/templates.ts`) is a name and a set of room settings, never a table's name, password or bots. A template's end may also be `{ kind: 'hands', hands }`, kept as it is. It is saved with `toTemplateSettings`, which turns a wall-clock end (`{ kind: 'at', at }`) into a time of day (`{ kind: 'clock', hour, minute }`) so the template still means "tonight" next week; the server refuses an `at` end. `GET` returns settings exactly as they were saved, which may predate settings added since: read them with `fromTemplateSettings(saved, variantIds, now)`, which fills anything missing or no longer valid from the defaults, drops games the server no longer has, and resolves a clock end to its next occurrence in the client's own time zone. The result is what goes in `POST /api/rooms` or a `set-settings` command.

## Who may open a table

A user's `serverRole` is `'owner'` once they have entered `HOST_KEY`, `'admin'`
once they have entered a live admin key, and `null` otherwise. The owner role is
stored as a fingerprint of the key, so changing `HOST_KEY` revokes it; an admin
key can be revoked from the Server page. Both follow the identity to a new
device once the five-word ticket is used to recover the name.

Without `HOST_KEY` anyone may open a table and there are no limits. With it, the
`InstancePolicy` decides (`packages/shared/src/policy.ts`):

- `openTo: 'hosts'` (the default): `POST /api/rooms` returns 403 `not-allowed`
  unless the caller has a `serverRole`.
- `openTo: 'anyone'`: anyone may, but a table opened without a role is *public*
  and counts against the limits. Refusals are 429 `server-full`,
  `too-many-tables` (per identity or per address) or `too-fast`.

Public tables expire `maxTableMinutes` after they were opened. `RoomView.serverLimit`
carries `{ expiresAt }` so the client can warn. At that point a lobby is cancelled
(clients get the fatal error `closed`); a night in progress gets the error
`closing`, plays out its hand and ends normally. Idle lobbies and tables with
nobody connected are closed the same way. `abandonedHours` applies to every
table, exempt or not: one nobody has had open for that long is closed too.

### Practice tables

`POST /api/rooms` with `mode: 'solo'` or `mode: 'trainer'` starts a practice
table in one step (`RoomManager.startPractice`): a six-seat table, nothing
wild and no money (`practiceSettings` in `packages/shared/src/practice.ts`),
the caller in seat 0 and five bots (`PRACTICE_BOT_STYLES`), and the first hand
on its way before the call returns. The trainer gives 60 seconds a decision,
solo 30.

An optional `practice: { game, length }` says what to deal. `game` is any
registered variant id, `dealers-choice` for a dealer's choice of all of
them, or a named rotation, `horse` or `eight-game`; `length` is one of `{ kind: 'open' }`, `{ kind: 'minutes', minutes: 10 | 20 }`
or `{ kind: 'hands', hands: 12 | 30 | 48 }` (`PRACTICE_LENGTHS`; the
earlier 10, 25 and 50 are read as 12, 30 and 48). Open is
last-player-standing, minutes the `time` end and hands the `hands` end;
re-buys never run out. Hold'em plays no-limit against sharp; every other game
plays its usual betting at the default stakes against classic bots
(`seatedBotKind`, the same rule `fill-bots` follows). The room is named for
the game ("Solo Omaha"). Absent, it deals hold'em with no set length, as
before. An unknown game, a choice with a friends' table, or anything but
hold'em for the trainer is 400 `bad-practice`; a length off the list is 400
`invalid`. The table has six seats for good, through settings edits and
restores, so no game can be seated past its player limit. While it holds the
deal for its owner (sitting out or out of chips), the playing clock stops once
the hand in progress is done (`clock.held`), and starts again when they can
play; a pause the host asked for keeps the clock while it lasts.

- Anyone with an identity may start one. `HOST_KEY` and `openTo` do not apply.
- They have a quota of their own, `maxPracticeTablesPerPerson` in the policy
  (default 2, on an open server too), counted per identity over live practice
  tables, with four times that per address since a household shares one, apart from the friends' table limits; the owner and
  admins are exempt. A refusal is 429 `too-many-practice` (or `too-fast`, past
  20 in an hour from one address). Practice tables do not count as public
  tables in use and have no `maxTableMinutes`; the idle rules close them once
  left empty.
- A second request for the same mode, game and length (`practiceKey`, recorded
  on the room as it is made) while the first is still running, or up to ten
  seconds after it, returns the same table rather than opening another. A
  request for something else opens its own table, within the quota.
- If any step fails, the half-made table is removed from Redis and memory and
  its Postgres row stamped `cancelled_at`, so it holds no quota and does not
  come back on a restart.
- A practice table is its owner's alone. `GET /api/rooms/:code`,
  `POST /api/rooms/:code/join`, `GET /api/rooms/:code/hands`,
  `GET /api/rooms/:code/hands/:number` and `GET /api/rooms/:code/report` answer
  anyone else (signed in or not) exactly as they answer a code that was never
  used: 404 `no-room`, an empty hand list, 404 `no-hand`, 404 `no-report`. The
  websocket closes on them with `no-room` and **4004**. The check uses the mode
  and host written when the room was made: the live room while it is held, and
  `rooms.mode` and `rooms.host_id` in Postgres after, so it holds for archived
  nights too. Friends' tables are unchanged: anyone with the code may read them.
- A trainer table keeps to what the coach supports, the same as sharp
  (`sharpFitsTable`): hold'em locked, nothing wild, no-limit or fixed limit. A
  `set-settings` that leaves that is refused with `trainer-settings`. A solo
  table may be changed to anything; its sharp bots then play as classic bots,
  as at any table.
- At the table, hands are dealt only while the owner is seated with chips and
  not sitting out, the host role cannot be handed over (`practice`), and
  `fill-bots` seats sharp while the settings suit it.

Nothing else is restricted. Anyone may still create an identity, join a room by
code or link, take a seat and play. `GET /api/instance` returns `restricted`
(only the owner and admins may open tables) and, on a public server, `limits`
(`maxTables`, `inUse`, `maxTableMinutes`, `maxTablesPerPerson`) so the client can
show how busy it is before offering a "new table" button. The interface is a
convenience: the check that matters is on the server.

Finished rooms are dropped from memory and Redis six hours after they end. A
socket still open gets the fatal error `no-room`, and the client falls back to
`GET /api/rooms/:code/report`, which reads Postgres. Room codes are never reused.

### Split pots

`GET /api/rooms/:code/hands` items and the report's `biggestPot` carry an
optional `split`, one line saying how a hi-lo hand came out ("Ann won the high,
Bob the low"). It is absent for games with one winner, for hands everyone else
folded, and for anything saved before it existed. In a hand's detail and in a
snapshot, each pot has optional `sides` (`side` is `high`, `low` or `both`, with
`amount`, `winners` and `payouts`); a single `high` side means nobody had a low.
`results.seconds` and a player's `secondLabel` hold the low hands.

### Test mode

With `CALLIOPE_TEST_MODE=1` (refused under `NODE_ENV=production` and on any
`HOST` but loopback), for browser tests on a throwaway server: `POST
/api/auth/new` has no limit per address, and `POST /api/test/rooms/:code/seed`
`{ seed }` deals a table from a seed. Only its host may ask, before any bot sits
and before the first hand (`409 too-late` or `not-host` otherwise). The room then
deals its decks, draws its seats and its bots' names and styles, and makes its
classic bots' decisions from that seed, so it plays the same every run (bot
timing stays random, which does not change what happens). The seed is runtime
only: a restart deals the room by chance again. Without test mode the route
does not exist (404).

## Websocket `/ws/rooms/:code`

Only members (who have called `join`) can connect. The server sends a full `snapshot` after every change; there are no partial patches. Snapshots are redacted per viewer: the deck is never sent and other players' face-down cards arrive as `null` until they are revealed.

### Client → server (`clientMessageSchema`)

```
{ type: 'action', action: { type: 'fold' | 'check' | 'call' } | { type: 'bet' | 'raise', to } }
{ type: 'choose-variant', variantId }          // dealer's choice, when it is your deal
{ type: 'sit', seat }                          // takes a buy-in from the room settings
{ type: 'stand' }                              // chips come off the table
{ type: 'sit-out', out: boolean }
{ type: 'rebuy' }
{ type: 'host', command }                      // host only, see below
{ type: 'ping' }
```

Host commands: `start`, `pause`, `deal`, `set-settings { settings }`, `add-bot { seat, personality?, bot? }`, `remove-player { playerId }`, `extend { minutes } | { hands }`, `end-night`, `cancel-room`, `transfer-host { playerId }`, `rename-room { name }`. `deal` starts one hand when the room is not dealing automatically.

`add-bot`'s `bot` is `classic` (the default, plays every game) or `sharp` (the stronger bot). Sharp is refused with `bot-unfit` unless `sharpFitsTable()` in `@calliope/shared` allows the table: hold'em locked, nothing wild, no-limit or fixed limit. When a settings change makes a table unfit, every sharp bot there becomes a classic bot of the same personality and the server sends each client a `notice` saying so. Members that are bots carry `bot` in `MemberView`.

### Server → client

```
{ type: 'snapshot', room: RoomView }
{ type: 'error', code, message }
{ type: 'notice', code, message }               // not an error: something the table should know
{ type: 'pong', now }
```

`RoomView` (see `packages/shared/src/protocol.ts`) carries the room's `mode` (`friends`, `solo` or `trainer`, see below), the room phase, settings, the redacted table, the viewer's own status (`me`), members and their connection state, the buy-in ledger, the night clock, the current level, the current action deadline, the last settled hand, and the night report once the night has ended.

### The clock

The night is measured in **playing time**, not wall time, so a pause does not burn it away. `clock.remainingMs` holds its value while the room is paused and `clock.running` says whether it is ticking; `clock.endsAt` is a wall-time deadline that is `null` while paused. Clients should count down from `endsAt` when running and show the frozen `remainingMs` when not.

### A night of so many hands

`settings.end` may be `{ kind: 'hands', hands }` (1 to 500): the night ends once that many hands have settled. The count is the settled hands (`handCount`), never the engine's hand number, which moves before a dealer's choice is made. The deal that will be the last is marked `final-hand`, and settling it ends the night. The server checks the persisted count after every settle and before every deal, so a restart cannot deal past the cap, and resuming a restored night marks its last hand again. Lowering the cap to the hands already settled ends the night after the hand in progress, or at once between hands. `RoomView.handsLimit` is the cap (`null` for any other end) and `handsPlayed` the number of the hand on the table: it moves up as a hand is dealt, not as one settles, so a settled hand on screen keeps its number.

`extend` takes exactly one of `minutes` or `hands`, and it must match the night's end: `hands` only on a hand-capped night, where it raises `settings.end.hands` (to 500 at most, else `extend-too-long`), and `minutes` on any other (`extend-unit` otherwise; both or neither is `bad-extend`). An extension takes back a last hand that the clock or the cap called, never one the host asked for with `end-night` or the server's closing of the table.

A Redis record written with a `hands` end does not parse under a build from before it. Roll back only with no hand-capped night live, or end those nights first.

### More players than the game seats

A hand is dealt only when at least one of the table's games seats everyone who would be dealt in (`seatBlock` and `gamesThatFit` in `packages/engine/src/fit.ts`, the one rule for the automatic deal, `deal`, the dealer's picker, the bots' choice and the choice made on a timeout). When none does, the room stays `playing` with no hand and no timer; nothing is counted, the stakes don't move and the last hand is not called. The client works out the same answer from the snapshot and says why ("Five-card Draw seats six; two players need to sit out"). Anything that changes who is dealt in, or the games, starts the deal again. `deal` is refused meanwhile with `too-many-players`. A dealer's choice whose list changes while the dealer is choosing, leaving nothing that fits, is called off as if it had never started.

### Games in turn

`settings.variantMode` may be `{ kind: 'rotation', games: [{ variantId, betting }], every }`: up to 20 games dealt in order and round again, each at its own betting (`settings.betting` is not read). `every` is `'orbit'`, one hand per player dealt in when the game starts, or `8`. HORSE and 8-game (`packages/shared/src/rotations.ts`) are lists like any other; a table is called by the name when its list matches. The table's blinds, limits and wild cards apply throughout, and its ante is charged in the stud games only.

`table.rotation` is where it stands between hands, `{ at, run: { left, of } | null }`, and moves only when a hand settles, so a failed deal or a restart never moves it. Each hand keeps the turn it was dealt from (`hand.rotation`: the list, `at`, `left` counting this hand, `of`, and `skipped`), with its game, betting, wild cards and `stakes`, so a settings change never alters the hand being played. Clients read both through `rotationStatus` (`packages/engine/src/rotation.ts`): the game, the hands left and the game after it.

A game that cannot seat everyone is passed over, at most once round the list, even half way through its hands; the hand log says why, and `hand.rotation.skipped` names it on the next hand. When none fits, the table waits as above. A changed list keeps its place if the game being played is on it, goes on to the next of the old games it has if not, and starts at the top if they share nothing. The same variant at other betting is another game. When the list changes during a game's last hand, what follows is whatever comes after that game on the new list. A new `every` counts from the next game.

A Redis record or a template with a rotation does not parse under a build from before it. Before rolling back, end those tables; a template falls back to hold'em.

### Levels

`level` reports the stakes in play (`stakes`), what comes next (`next`, `null` at the top of the ladder), and how much is left before the change as either `msUntilNext` / `nextAt` (time cadence) or `handsUntilNext` (hands cadence). `rising` is false when the schedule is off and `frozen` is true while paused.

Stakes only ever change **between hands**. The ladder is generated from the room's base stakes with `levelLadder()` in `@calliope/shared`, the same pure function the server uses, so a client preview cannot disagree with what actually gets dealt.

Bet and raise amounts are "to" totals for the street, the same numbers `legalActions()` from `@calliope/engine` produces. Clients should compute legal actions locally with that function and the snapshot; the server validates every action with the same code.

## Room modes

Every room has a `mode` (`packages/shared/src/mode.ts`): `friends` for a table
shared by code, as every table was before practice, and `solo` or `trainer` for
a practice table. It is written once, when the room is created, to the Redis
record and to `rooms.mode` in Postgres, and never changes. A Redis record saved
before modes existed is read as `friends`, and so are old Postgres rows, through
the column's default.

## Room phases

`lobby → playing ⇄ paused → final-hand → ended`. `final-hand` is entered when the clock runs out, on the last hand a hand cap allows, or when the host ends the night mid-hand; the hand in progress is the last one. `extend` moves it back to `playing`, unless the host or the server asked for the end.

There is one way out that is not `ended`: `cancel-room` throws the table away
before any hand is dealt. It is refused in every other phase with
`already-started`, because a night that dealt cards owes its players a report,
which is what `end-night` produces.

Cancelling deletes the Redis snapshot first and only then drops the room from
memory, so a table cannot come back on the next restart. If Redis refuses the
delete the room is left completely intact and the host gets `cancel-failed` and
can try again. Postgres keeps the row and stamps `cancelled_at`; nothing is
deleted there, so no future change to the phase rule can erase a played night.

Everyone connected is sent `{ type: 'error', code: 'cancelled' }` and then
closed with **4005**, alongside the existing **4004** for a room that is not
there. Players who were offline at the time never see that frame; they come back
through a link or the resume banner, get a 404 from `GET /api/rooms/:code`, and
land on the "no table here" screen.
