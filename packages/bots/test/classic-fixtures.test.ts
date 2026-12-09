import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  betInput, chooseInput, createTable, drawInput, reduce, type Action, type Card, type DecisionInput, type TableState,
} from '@calliope/engine';
import type { BotPersonality } from '@calliope/shared';
import { classicId, decideBet, decideChoice, decideDraw, getBot } from '../src/index.js';
import { decisionRng, eventOf, fingerprint, type DecisionStep, type FixtureFile, type FixtureGame } from './fixtures/format.js';

const file = JSON.parse(readFileSync(new URL('./fixtures/classic.json', import.meta.url), 'utf8')) as FixtureFile;

/** The input the engine builds for a step's decision. */
function inputFor(s: TableState, step: DecisionStep): DecisionInput {
  const input = step.d === 'bet' ? betInput(s, step.seat) : step.d === 'draw' ? drawInput(s, step.seat) : chooseInput(s, step.seat);
  if (!input) throw new Error(`no ${step.d} input for seat ${step.seat}`);
  return input;
}

/** What the ported classic bot decides at a step, from its seat's input alone, and how many random numbers it drew. */
function decide(s: TableState, step: DecisionStep, personality: BotPersonality): { out: Action | Card[] | string; n: number } {
  const { rng, count } = decisionRng(step.seed);
  const bot = getBot(classicId(personality));
  const input = inputFor(s, step);
  const got = input.kind === 'bet' ? decideBet(bot, input, rng) : input.kind === 'draw' ? decideDraw(bot, input, rng) : decideChoice(bot, input, rng);
  expect(got.native).toBe(true);
  return { out: got.value, n: count() };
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

  it('hands no bot another player\'s down cards or thrown cards', () => {
    let checked = 0;
    for (const game of file.games) {
      replay(game, (s, step) => {
        const input = inputFor(s, step);
        const h = input.table.hand!;
        expect(h).not.toHaveProperty('deck');
        expect(h).not.toHaveProperty('muck');
        for (const p of h.players) {
          if (!p || p.seat === step.seat) continue;
          expect(p.holeDown.every((c) => c === null), `seat ${p.seat}'s down cards at seed ${step.seed}`).toBe(true);
          expect(p.discarded, `seat ${p.seat}'s thrown cards at seed ${step.seed}`).toBeNull();
        }
        checked++;
      });
    }
    expect(checked).toBeGreaterThan(4000);
  });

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
