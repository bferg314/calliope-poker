import { describe, expect, it } from 'vitest';
import { hasVariant } from '@calliope/engine';
import {
  DEFAULT_ROOM_SETTINGS, fromTemplateSettings, PRACTICE_LENGTHS, PRACTICE_SEATS, practiceChoiceError, practiceName, practiceSettings, presetOf, rotationGameName, rotationMode,
  rotationName, rotationPreset, ROTATIONS, roomSettingsSchema, sharpFitsTable, toTemplateSettings, type RoomSettings,
} from '../src/index.js';

const horse = rotationMode(rotationPreset('horse')!);
const eight = rotationMode(rotationPreset('eight-game')!);

describe('named rotations', () => {
  it('list only games there are, and never share an id with one', () => {
    for (const r of ROTATIONS) {
      expect(hasVariant(r.id)).toBe(false);
      for (const g of r.games) expect(hasVariant(g.variantId)).toBe(true);
    }
    expect(horse.games).toHaveLength(5);
    expect(eight.games).toHaveLength(8);
  });

  it('are known by their games, in order', () => {
    expect(rotationName(horse)).toBe('HORSE');
    expect(rotationName({ ...eight, every: 8 })).toBe('8-game');
    expect(presetOf([...horse.games].reverse())).toBeUndefined();
    expect(rotationName({ ...horse, games: horse.games.slice(1) })).toBe('Rotation of 4');
  });

  it('say the betting only where a game is dealt at two', () => {
    expect(eight.games.map((g) => rotationGameName(g, eight.games))).toEqual([
      '2-7 Triple Draw', "Limit Hold'em", 'Omaha Hi-Lo', 'Razz', 'Seven-card Stud', 'Stud Hi-Lo', "No-limit Hold'em", 'Omaha',
    ]);
    expect(rotationGameName(horse.games[0]!, horse.games)).toBe("Hold'em");
  });
});

describe('a rotation in the settings', () => {
  const settings: RoomSettings = { ...DEFAULT_ROOM_SETTINGS, variantMode: eight };

  it('reads back, and keeps to a hand per player or eight', () => {
    expect(roomSettingsSchema.parse(settings).variantMode).toEqual(eight);
    expect(roomSettingsSchema.safeParse({ ...settings, variantMode: { ...eight, every: 8 } }).success).toBe(true);
    expect(roomSettingsSchema.safeParse({ ...settings, variantMode: { ...eight, every: 7 } }).success).toBe(false);
    expect(roomSettingsSchema.safeParse({ ...settings, variantMode: { ...eight, games: [] } }).success).toBe(false);
  });

  it('comes back from a template, less any game this server no longer has', () => {
    const saved = toTemplateSettings(settings);
    const all = eight.games.map((g) => g.variantId);
    expect(fromTemplateSettings(saved, all, 0).variantMode).toEqual(eight);
    expect(fromTemplateSettings(saved, ['holdem'], 0).variantMode).toEqual({ ...eight, games: eight.games.filter((g) => g.variantId === 'holdem') });
    expect(fromTemplateSettings(saved, ['draw5'], 0).variantMode).toEqual(DEFAULT_ROOM_SETTINGS.variantMode);
  });

  it('never seats sharp', () => {
    expect(sharpFitsTable({ ...settings, variantMode: { kind: 'rotation', games: [{ variantId: 'holdem', betting: 'no-limit' }], every: 'orbit' } })).toBe(false);
  });
});

describe('a solo rotation', () => {
  it('is a choice like any game, but not for the trainer', () => {
    const choice = { game: 'horse', length: { kind: 'open' as const } };
    expect(practiceChoiceError('solo', choice)).toBeNull();
    expect(practiceChoiceError('trainer', choice)).not.toBeNull();
    expect(practiceName('solo', choice)).toBe('Solo HORSE');
    expect(practiceSettings('solo', choice).variantMode).toEqual(horse);
  });

  it('can be played once through at a length on offer: HORSE in 30 hands, 8-game in 48', () => {
    const handsOf = (id: string): number => rotationPreset(id)!.games.length * PRACTICE_SEATS;
    expect(handsOf('horse')).toBe(30);
    expect(handsOf('eight-game')).toBe(48);
    for (const r of ROTATIONS) expect(PRACTICE_LENGTHS).toContainEqual({ kind: 'hands', hands: handsOf(r.id) });
  });
});
