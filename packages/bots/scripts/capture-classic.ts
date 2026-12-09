/**
 * Records the classic bots' decisions into test/fixtures/classic.json.
 *
 * This was run once, against the bot code as it stood before the decision
 * contract, and its output is committed as the oracle the ported classic bot
 * must match. It imports the bots' old entry points, so it only runs against
 * that code: check out the commit that added it (08cce66) to run it again.
 * It is left out of the typecheck for the same reason.
 *
 *   npx tsx packages/bots/scripts/capture-classic.ts
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  createTable, fullDeck, listVariants, mulberry32, reduce, shuffle,
  type BettingStructure, type TableConfig, type TableEvent, type TableState, type Wild,
} from '@calliope/engine';
import { BOT_PERSONALITIES, type BotPersonality } from '@calliope/shared';
import { chooseDiscards, chooseVariant, decideAction } from '../src/index.js';
import { decisionRng, fingerprint, type FixtureFile, type FixtureGame, type Step } from '../test/fixtures/format.js';

const variants = listVariants().map((v) => v.id);
const bettings: BettingStructure[] = ['fixed-limit', 'pot-limit', 'no-limit'];
const wilds: Wild[] = [{ kind: 'jokers' }, { kind: 'deuces' }, { kind: 'one-eyed-jacks' }, { kind: 'rank', rank: 7 }];

interface Plan {
  id: string;
  config: Partial<TableConfig>;
  players: number;
  hands: number;
  /** Personalities to seat in turn; all four when absent. */
  cast?: BotPersonality[];
}

const plans: Plan[] = [];
let k = 0;
for (const variantId of variants) {
  const stud = ['stud7', 'stud5', 'razz'].includes(variantId);
  for (const betting of bettings) {
    for (const wild of [{ kind: 'none' } as Wild, wilds[k % wilds.length]!]) {
      const players = [2, 3, 4, 5, 6, 2, 4][k % 7]!;
      plans.push({
        id: `${variantId}/${betting}/${wild.kind === 'rank' ? `rank${wild.rank}` : wild.kind}/${players}`,
        config: {
          variantMode: { kind: 'locked', variantId }, betting, wild,
          ante: stud ? 2 : k % 3 === 0 ? 1 : 0,
        },
        players,
        hands: 4,
      });
      k++;
    }
  }
}
// Six-handed draw games, mostly callers, with three draws, long enough for the deck to run out and the muck to be reshuffled.
for (const variantId of ['draw27', 'badugi', 'draw5']) {
  plans.push({ id: `${variantId}/fixed-limit/full/6`, config: { variantMode: { kind: 'locked', variantId }, betting: 'fixed-limit' }, players: 6, hands: 6, cast: ['station', 'loose'] });
  k++;
}
// More hold'em, the first game a stronger bot will take over from classic.
for (const betting of ['no-limit', 'fixed-limit'] as const) {
  for (const players of [2, 6]) {
    plans.push({ id: `holdem/${betting}/none/${players}/long`, config: { variantMode: { kind: 'locked', variantId: 'holdem' }, betting }, players, hands: 12 });
  }
}
// Dealer's choice, with the whole list and with a short one.
const subsets = [variants, ['holdem', 'omaha', 'stud7'], ['draw27', 'badugi', 'razz', 'bluff'], variants];
for (let i = 0; i < 8; i++) {
  plans.push({
    id: `dealers-choice/${i}`,
    config: { variantMode: { kind: 'dealers-choice', allowed: subsets[i % subsets.length]! }, betting: i % 2 ? 'variant-default' : bettings[i % 3]!, ante: 1 },
    players: 3 + (i % 4),
    hands: 6,
  });
}

const games: FixtureGame[] = [];
plans.forEach((plan, gi) => {
  const g = mulberry32(9000 + gi);
  // Seats chosen from all eight, so some tables have gaps.
  const free = [0, 1, 2, 3, 4, 5, 6, 7];
  const seats = Array.from({ length: plan.players }, (_, i) => {
    const seat = free.splice(g(free.length), 1)[0]!;
    // A third of the stacks are short, to reach all-in spots and short calls.
    const stack = g(3) === 0 ? 5 + g(56) : 200 + g(1300);
    const cast = plan.cast ?? BOT_PERSONALITIES;
    return { seat, personality: cast[(i + gi) % cast.length]! as BotPersonality, stack };
  }).sort((a, b) => a.seat - b.seat);

  let s: TableState = createTable(plan.config);
  for (const x of seats) s = reduce(s, { type: 'sit', seat: x.seat, player: { id: `b${x.seat}`, name: `Bot ${x.seat}`, kind: 'bot' }, stack: x.stack }).state;
  const steps: Step[] = [];
  const event = (e: TableEvent): void => {
    s = reduce(s, e).state;
    steps.push({ e });
  };
  let decisions = 0;
  for (let hand = 0; hand < plan.hands; hand++) {
    // Rebuy anyone who went broke, so every hand is dealt.
    for (const x of seats) if (s.seats[x.seat]!.stack === 0) event({ type: 'add-chips', seat: x.seat, amount: x.stack });
    const deck = shuffle(fullDeck(2), g);
    s = reduce(s, { type: 'start-hand', deck }).state;
    steps.push({ e: { type: 'start-hand', deck: deck.join(' ') } });
    let guard = 0;
    while (s.hand && ['choosing', 'betting', 'discarding'].includes(s.hand.stage) && guard++ < 500) {
      const h = s.hand;
      const seed = gi * 100_000 + decisions++;
      const { rng, count } = decisionRng(seed);
      const h0 = fingerprint(s);
      let step: Step;
      if (h.stage === 'choosing') {
        const seat = h.chooser!;
        const mode = s.config.variantMode;
        const allowed = mode.kind === 'dealers-choice' ? mode.allowed : [mode.variantId];
        step = { d: 'choose', seat, seed, h: h0, out: chooseVariant(allowed, rng), n: 0 };
      } else if (h.stage === 'discarding') {
        const seat = h.round.actor!;
        step = { d: 'draw', seat, seed, h: h0, out: chooseDiscards(s, seat), n: 0 };
      } else {
        const seat = h.round.actor!;
        const personality = seats.find((x) => x.seat === seat)!.personality;
        step = { d: 'bet', seat, seed, h: h0, out: decideAction(s, seat, personality, rng), n: 0 };
      }
      step.n = count();
      steps.push(step);
      const ev: TableEvent = step.d === 'bet'
        ? { type: 'action', seat: step.seat, action: step.out as never }
        : step.d === 'draw'
          ? { type: 'discard', seat: step.seat, cards: step.out as string[] }
          : { type: 'choose-variant', seat: step.seat, variantId: step.out as string };
      s = reduce(s, ev).state;
    }
    if (s.hand?.stage !== 'settled') throw new Error(`${plan.id}: hand ${hand} did not settle`);
    event({ type: 'finish-hand' });
  }
  games.push({ id: plan.id, config: plan.config, seats, steps });
});

const file: FixtureFile = {
  note: 'Classic bot decisions recorded from the bot code before the decision contract. Never regenerate to make a test pass. See format.ts.',
  games,
};

// One step per line, so the file reads and diffs sensibly.
const lines: string[] = ['{', `"note": ${JSON.stringify(file.note)},`, '"games": ['];
games.forEach((game, i) => {
  lines.push(`{"id": ${JSON.stringify(game.id)}, "config": ${JSON.stringify(game.config)}, "seats": ${JSON.stringify(game.seats)}, "steps": [`);
  game.steps.forEach((st, j) => lines.push(JSON.stringify(st) + (j < game.steps.length - 1 ? ',' : '')));
  lines.push(`]}${i < games.length - 1 ? ',' : ''}`);
});
lines.push(']', '}');
const out = fileURLToPath(new URL('../test/fixtures/classic.json', import.meta.url));
writeFileSync(out, lines.join('\n') + '\n');

const tally = new Map<string, number>();
for (const game of games) for (const st of game.steps) if ('d' in st) {
  const key = `${game.id.split('/')[0]} ${st.d}`;
  tally.set(key, (tally.get(key) ?? 0) + 1);
}
console.log(`${games.length} games, ${[...tally.values()].reduce((a, b) => a + b, 0)} decisions`);
for (const [key, n] of [...tally.entries()].sort()) console.log(`  ${key}: ${n}`);
