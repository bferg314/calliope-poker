/**
 * Calliope's bots. Every bot decides from the input the engine builds for its
 * seat (`betInput`, `drawInput`, `chooseInput`), which holds only what that
 * seat can see. This package depends only on the engine and the shared
 * package, so it runs in the server, a browser worker or a program of its own.
 */
export type { Bot, Random } from './bot.js';
export { chooseVariant, classicBot, decideAction, PERSONALITIES, type PersonalityParams } from './classic.js';
export {
  classicId, decideBet, decideChoice, decideDraw, getBot, hasBot, listBots, registerBot, type Decided,
} from './registry.js';
export { badugiStrength, blindStrength, deuceSevenStrength, estimateStrength, chenStrength, known, lowStrength, oneWinnerStrength, readHand, type HandRead } from './strength.js';
export { HI_LO, lowOdds, readHiLo, type HiLoParams, type LowOdds, type SplitRead } from './hilo.js';
export { BIG_BLIND, runMatch, type BotStats, type MatchOptions, type MatchResult, type Standing } from './harness.js';
export { SHARP_BUDGET_MS, SHARP_IDS, SHARP_PERSONALITIES, sharpBot, sharpDecide, sharpPlays, type SharpParams } from './sharp/sharp.js';
export { actionKind, actionLabel, coach, COACH_STYLE, describeRange, type ActionKind, type Advice, type CoachRange } from './sharp/coach.js';
export { chooseDiscards, drawKeep, drawKeepBadugi, drawKeepDeuceSeven, drawKeepThree } from './discard.js';

/** Bots are named after typefaces, which suits the printed look. */
export const BOT_NAMES = [
  'Bembo', 'Caslon', 'Bodoni', 'Didot', 'Garamond', 'Jenson', 'Baskerville', 'Clarendon',
  'Rockwell', 'Perpetua', 'Franklin', 'Palatino', 'Minion', 'Sabon', 'Plantin', 'Fournier',
  'Walbaum', 'Cochin', 'Goudy', 'Kennerley', 'Centaur', 'Joanna', 'Bulmer', 'Melior',
];

export function pickBotName(taken: readonly string[], rng: () => number): string {
  const free = BOT_NAMES.filter((n) => !taken.includes(n));
  if (free.length === 0) return `${BOT_NAMES[Math.floor(rng() * BOT_NAMES.length)]} ${Math.floor(rng() * 90) + 10}`;
  return free[Math.floor(rng() * free.length)]!;
}
