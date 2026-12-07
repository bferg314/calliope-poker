import type { PracticeMode } from './mode.js';
import type { BotPersonality } from './protocol.js';
import { DEFAULT_ROOM_SETTINGS, type RoomSettings } from './settings.js';

/**
 * What one click on "Play solo" or "Trainer" deals: six-handed no-limit
 * hold'em against sharp. The owner sits in seat 0 and the bots fill the next
 * seats in this order of styles, so the table has a regular, a loose player,
 * an aggressive one and a calling station, as a home game would.
 */
export const PRACTICE_BOT_STYLES: readonly BotPersonality[] = ['tight', 'loose', 'aggressive', 'station', 'tight'];

export const PRACTICE_NAMES: Record<PracticeMode, string> = {
  solo: 'Solo practice',
  trainer: 'Trainer',
};

/**
 * Settings for a new practice table. Hold'em with nothing wild at no limit,
 * which is what sharp and the coach play. No clock and no money: the night
 * runs until its owner ends it, and re-buys never run out. The trainer gives
 * a minute a decision, so there is time to read the coach.
 */
export function practiceSettings(mode: PracticeMode): RoomSettings {
  return {
    ...DEFAULT_ROOM_SETTINGS,
    variantMode: { kind: 'locked', variantId: 'holdem' },
    wild: { kind: 'none' },
    betting: 'no-limit',
    blinds: { small: 5, big: 10 },
    ante: 0,
    chips: { ...DEFAULT_ROOM_SETTINGS.chips, buyInValue: 0, buyInChips: 1000 },
    rebuys: { allowed: true, maxCount: null, untilMinutes: null },
    end: { kind: 'last-standing' },
    actionSeconds: mode === 'trainer' ? 60 : 30,
    settleSeconds: 5,
    autoDeal: true,
    shuffleSeats: false,
  };
}
