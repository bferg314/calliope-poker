import type { Action, BetInput, Card, ChooseInput, DecisionInput, DrawInput } from '@calliope/engine';
import { BOT_PERSONALITIES, type BotPersonality } from '@calliope/shared';
import type { Bot, Random } from './bot.js';
import { classicBot } from './classic.js';
import { sharpBot } from './sharp/sharp.js';

const bots = new Map<string, Bot>();

export function registerBot(bot: Bot): void {
  if (!/^[a-z0-9-]+:[a-z0-9-]+$/.test(bot.id)) throw new Error(`Bot id must be family:name in lowercase: ${bot.id}`);
  bots.set(bot.id, bot);
}

export function hasBot(id: string): boolean {
  return bots.has(id);
}

export function getBot(id: string): Bot {
  const bot = bots.get(id);
  if (!bot) throw new Error(`Unknown bot: ${id}`);
  return bot;
}

export function listBots(): Bot[] {
  return [...bots.values()];
}

/** The classic bot's id for a stored personality. */
export function classicId(personality: BotPersonality): string {
  return `classic:${personality}`;
}

for (const p of BOT_PERSONALITIES) registerBot(classicBot(p));
for (const p of BOT_PERSONALITIES) registerBot(sharpBot(p));

/** A decision, and whether the bot made it itself or handed it to its fallback. */
export interface Decided<T> {
  value: T;
  native: boolean;
  /** The bot that made it. */
  by: string;
}

function resolve(bot: Bot, input: DecisionInput): { bot: Bot; native: boolean } {
  if (!bot.plays || bot.plays(input)) return { bot, native: true };
  const fallback = getBot(bot.fallback ?? 'classic:tight');
  if (fallback.plays && !fallback.plays(input)) throw new Error(`${bot.id} and its fallback ${fallback.id} both pass`);
  return { bot: fallback, native: false };
}

export function decideBet(bot: Bot, input: BetInput, rng: Random): Decided<Action> {
  const r = resolve(bot, input);
  return { value: r.bot.decide(input, rng), native: r.native, by: r.bot.id };
}

export function decideDraw(bot: Bot, input: DrawInput, rng: Random): Decided<Card[]> {
  const r = resolve(bot, input);
  return { value: r.bot.discard(input, rng), native: r.native, by: r.bot.id };
}

export function decideChoice(bot: Bot, input: ChooseInput, rng: Random): Decided<string> {
  const r = resolve(bot, input);
  return { value: r.bot.chooseVariant(input, rng), native: r.native, by: r.bot.id };
}
