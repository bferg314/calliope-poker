import { getVariant } from '@calliope/engine';
import type { RoomSettings } from './settings.js';

/**
 * The bots a host can seat. A classic bot plays every game; sharp, the
 * stronger one, plays only tables where it makes every decision itself.
 */
export const BOT_KINDS = ['classic', 'sharp'] as const;
export type BotKind = (typeof BOT_KINDS)[number];

/** The settings that decide whether sharp may sit at a table. */
export type BotFitSettings = Pick<RoomSettings, 'variantMode' | 'betting' | 'wild'>;

/**
 * Whether sharp plays every hand this table can deal: hold'em only, nothing
 * wild, at no-limit or fixed limit. Dealer's choice never qualifies, because
 * the dealer can call wild cards with any game, nor does a rotation. Checked when a sharp bot is
 * seated and whenever the settings change; a table that stops qualifying
 * turns its sharp bots into classic ones of the same style.
 */
export function sharpFitsTable(s: BotFitSettings): boolean {
  if (s.variantMode.kind !== 'locked' || s.variantMode.variantId !== 'holdem') return false;
  if (s.wild && s.wild.kind !== 'none') return false;
  const betting = s.betting === 'variant-default' ? getVariant('holdem').defaultBetting : s.betting;
  return betting === 'no-limit' || betting === 'fixed-limit';
}

/** Why sharp cannot sit at a table, for the host. */
export const SHARP_UNFIT_MESSAGE = 'Sharp plays only hold\'em at no-limit or fixed limit, with nothing wild.';

/**
 * The trainer's coach plays what sharp plays, so a trainer table keeps to
 * those settings, from the start and through every change.
 */
export const TRAINER_UNFIT_MESSAGE = 'The trainer plays hold\'em at no-limit or fixed limit, with nothing wild.';
