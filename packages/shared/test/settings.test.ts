import { describe, expect, it } from 'vitest';
import { DEFAULT_ROOM_SETTINGS, MAX_CHOICE_GAMES, roomSettingsSchema } from '../src/settings.js';

describe('default room settings', () => {
  it('run a two-hour night', () => {
    expect(roomSettingsSchema.parse(DEFAULT_ROOM_SETTINGS).end).toEqual({ kind: 'time', minutes: 120 });
  });

  it('accept a night that ends at a clock time', () => {
    const at = Date.UTC(2026, 8, 26, 23, 30);
    expect(roomSettingsSchema.parse({ ...DEFAULT_ROOM_SETTINGS, end: { kind: 'at', at } }).end).toEqual({ kind: 'at', at });
  });
});

describe("the games a dealer's choice offers", () => {
  const settings = (n: number) => roomSettingsSchema.safeParse({ ...DEFAULT_ROOM_SETTINGS, variantMode: { kind: 'dealers-choice', allowed: Array.from({ length: n }, (_, i) => `game-${i}`) } });
  it('takes more than there are games, up to forty', () => {
    expect(settings(17).success).toBe(true);
    expect(settings(MAX_CHOICE_GAMES).success).toBe(true);
    expect(settings(MAX_CHOICE_GAMES + 1).success).toBe(false);
    expect(settings(0).success).toBe(false);
  });
});
