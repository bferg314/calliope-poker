import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createTable, reduce, type Action, type Card, type TableState } from '@calliope/engine';
import { chooseDiscards, chooseVariant, decideAction } from '../src/index.js';
import { decisionRng, eventOf, fingerprint, type DecisionStep, type FixtureFile, type FixtureGame } from './fixtures/format.js';

const file = JSON.parse(readFileSync(new URL('./fixtures/classic.json', import.meta.url), 'utf8')) as FixtureFile;

/** What the bot under test decides at a step, and how many random numbers it drew. */
function decide(s: TableState, step: DecisionStep, personality: string): { out: Action | Card[] | string; n: number } {
  const { rng, count } = decisionRng(step.seed);
  let out: Action | Card[] | string;
  if (step.d === 'bet') out = decideAction(s, step.seat, personality as never, rng);
  else if (step.d === 'draw') out = chooseDiscards(s, step.seat);
  else {
    const mode = s.config.variantMode;
    out = chooseVariant(mode.kind === 'dealers-choice' ? mode.allowed : [mode.variantId], rng);
  }
  return { out, n: count() };
}

/** Replays a game through the engine, calling `at` with the state before each decision and the state after. */
function replay(game: FixtureGame, at: (before: TableState, step: DecisionStep, after: TableState) => void): void {
  let s = createTable(game.config);
  for (const x of game.seats) s = reduce(s, { type: 'sit', seat: x.seat, player: { id: `b${x.seat}`, name: `Bot ${x.seat}`, kind: 'bot' }, stack: x.stack }).state;
  for (const step of game.steps) {
    const next = reduce(s, eventOf(step)).state;
    if ('d' in step) at(s, step, next);
    s = next;
  }
}

describe('classic bot fixtures', () => {
  for (const game of file.games) {
    it(`decides as recorded in ${game.id}`, () => {
      replay(game, (s, step) => {
        // A different fingerprint means the engine changed under the fixture, not the bot.
        expect(fingerprint(s), `engine state drifted at seed ${step.seed}`).toBe(step.h);
        const personality = game.seats.find((x) => x.seat === step.seat)!.personality;
        const got = decide(s, step, personality);
        expect(got, `seed ${step.seed}`).toEqual({ out: step.out, n: step.n });
      });
    });
  }

  it('reaches the awkward spots', () => {
    let allIn = 0;
    let shortCall = 0;
    let wild = 0;
    let reshuffled = 0;
    let thirdDraw = 0;
    for (const game of file.games) {
      replay(game, (s, step, next) => {
        const h = s.hand!;
        if (h.wild && h.wild.kind !== 'none') wild++;
        if (step.d === 'bet' && next.hand!.players[step.seat]!.allIn) allIn++;
        if (step.d === 'bet' && (step.out as Action).type === 'call' && h.round.currentBet - h.players[step.seat]!.streetBet > s.seats[step.seat]!.stack) shortCall++;
        if (step.d === 'draw' && h.streetIndex >= 3) thirdDraw++;
        if (step.d === 'draw' && h.log.some((l) => l.text.includes('deck ran out'))) reshuffled++;
      });
    }
    expect(allIn, 'decisions that put a bot all in').toBeGreaterThan(100);
    expect(shortCall, 'calls for less than the bet').toBeGreaterThan(20);
    expect(wild, 'decisions with wild cards').toBeGreaterThan(1000);
    expect(thirdDraw, 'decisions on a third draw').toBeGreaterThan(50);
    expect(reshuffled, 'draws after the muck was reshuffled').toBeGreaterThan(0);
  });

  it('covers what it should', () => {
    const steps = file.games.flatMap((g) => g.steps.filter((x): x is DecisionStep => 'd' in x).map((x) => ({ g, x })));
    const ids = (pred: (id: string) => boolean): number => steps.filter(({ g }) => pred(g.id)).length;
    for (const v of ['holdem', 'omaha', 'pineapple', 'atomic', 'cincinnati', 'stud7', 'razz', 'stud5', 'draw5', 'draw27', 'badugi', 'three', 'draw3', 'bluff']) {
      expect(ids((id) => id.startsWith(`${v}/`)), v).toBeGreaterThan(50);
    }
    for (const b of ['fixed-limit', 'pot-limit', 'no-limit']) expect(ids((id) => id.includes(`/${b}/`)), b).toBeGreaterThan(500);
    expect(steps.filter(({ x }) => x.d === 'choose').length).toBeGreaterThan(20);
    expect(steps.filter(({ x }) => x.d === 'draw').length).toBeGreaterThan(500);
    expect(steps.filter(({ x }) => x.n > 0).length).toBeGreaterThan(2000);
  });
});
