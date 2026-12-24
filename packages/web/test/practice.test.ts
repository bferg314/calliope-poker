import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SOLO, savedSolo, savedTrainerLength, saveSolo } from '../src/practice.js';

/** The last Solo and Trainer setups, as a device keeps them. */

let kept: Map<string, string>;
beforeEach(() => {
  kept = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => { kept.set(k, v); },
    removeItem: (k: string) => { kept.delete(k); },
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

const hands = (n: number) => ({ kind: 'hands', hands: n });

describe('a setup saved when the lengths were 10, 25 and 50', () => {
  it.each([[10, 12], [25, 30], [50, 48]])('reads %i hands as %i, and keeps its game', (old, now) => {
    kept.set('calliope.solo', JSON.stringify({ game: 'omaha', name: 'Omaha', length: hands(old) }));
    kept.set('calliope.trainer', JSON.stringify(hands(old)));
    expect(savedSolo()).toEqual({ game: 'omaha', name: 'Omaha', length: hands(now) });
    expect(savedTrainerLength()).toEqual(hands(now));
    // Once a table starts from it, the new number is what is kept.
    saveSolo(savedSolo());
    expect(JSON.parse(kept.get('calliope.solo')!).length).toEqual(hands(now));
  });

  it('still falls back on a length that was never offered', () => {
    kept.set('calliope.solo', JSON.stringify({ game: 'omaha', name: 'Omaha', length: hands(40) }));
    kept.set('calliope.trainer', JSON.stringify(hands(40)));
    expect(savedSolo()).toEqual(DEFAULT_SOLO);
    expect(savedTrainerLength()).toEqual({ kind: 'open' });
  });
});
