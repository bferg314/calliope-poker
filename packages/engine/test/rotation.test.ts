import { describe, expect, it } from 'vitest';
import {
  EngineError, nextRotationTurn, rotationStatus, seatBlock, seededDeck, summarizeHand, viewFor, type RotationGame, type TableConfig,
} from '../src/index.js';
import { tableWith, type Sim } from './helpers.js';

const g = (variantId: string, betting: RotationGame['betting'] = 'fixed-limit'): RotationGame => ({ variantId, betting });
const HORSE = [g('holdem'), g('omaha8'), g('razz'), g('stud7'), g('stud8')];
const EIGHT = [g('draw27'), g('holdem'), g('omaha8'), g('razz'), g('stud7'), g('stud8'), g('holdem', 'no-limit'), g('omaha', 'pot-limit')];
const on = (games: RotationGame[], every: 'orbit' | number = 'orbit'): Partial<TableConfig> => ({ variantMode: { kind: 'rotation', games, every } });
const NAMES = ['Ann', 'Bob', 'Cid', 'Dee', 'Eve', 'Fay', 'Gus', 'Hal'];

let seed = 1;
const start = (t: Sim): Sim => t.apply({ type: 'start-hand', deck: seededDeck(seed++) });
/** Fold (or stand pat) until the hand is over. */
function finish(t: Sim): void {
  while (t.state.hand!.stage !== 'settled') t.apply({ type: 'timeout', seat: t.actor()! });
  t.apply({ type: 'finish-hand' });
}
/** Deal and finish `n` hands, returning each one's game. */
function play(t: Sim, n: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    start(t);
    out.push(t.state.hand!.variantId);
    finish(t);
  }
  return out;
}

describe('a rotation', () => {
  it('plays each game for a hand per player, in order, and round again', () => {
    const t = tableWith(NAMES.slice(0, 3), 5000, on(HORSE));
    expect(play(t, 16)).toEqual([...HORSE.flatMap((x) => [x.variantId, x.variantId, x.variantId]), 'holdem']);
  });

  it('plays a fixed number of hands when set to', () => {
    const t = tableWith(NAMES.slice(0, 2), 5000, on(HORSE, 8));
    expect(play(t, 9)).toEqual([...Array(8).fill('holdem'), 'omaha8']);
  });

  it('deals each game at its own betting', () => {
    const t = tableWith(NAMES.slice(0, 2), 5000, { ...on(EIGHT, 1), betting: 'no-limit' });
    const seen: string[] = [];
    for (let i = 0; i < 8; i++) { start(t); seen.push(`${t.state.hand!.variantId} ${t.state.hand!.betting}`); finish(t); }
    expect(seen).toEqual(EIGHT.map((x) => `${x.variantId} ${x.betting}`));
  });

  it('charges the ante in stud games only, and says so in the saved hand', () => {
    const t = tableWith(NAMES.slice(0, 2), 5000, { ...on([g('holdem'), g('razz')], 1), ante: 2 });
    start(t);
    expect(t.state.hand!.players.map((p) => p?.committed ?? 0).reduce((a, b) => a + b)).toBe(0);
    while (t.state.hand!.stage !== 'settled') t.apply({ type: 'timeout', seat: t.actor()! });
    expect(summarizeHand(t.state).stakes.ante).toBe(0);
    t.apply({ type: 'finish-hand' });
    start(t);
    expect(t.state.hand!.players.map((p) => p?.committed ?? 0).reduce((a, b) => a + b)).toBe(4);
    while (t.state.hand!.stage !== 'settled') t.apply({ type: 'timeout', seat: t.actor()! });
    expect(summarizeHand(t.state).stakes.ante).toBe(2);
  });

  it('moves only when a hand settles, not when a deal fails or is tried again', () => {
    const t = tableWith(NAMES.slice(0, 2), 5000, on(HORSE, 1));
    play(t, 1);
    const before = t.state.rotation;
    expect(() => t.apply({ type: 'start-hand', deck: ['As'] })).toThrow(EngineError);
    expect(t.state.rotation).toEqual(before);
    start(t);
    expect(t.state.rotation).toEqual(before);
    expect(t.state.hand!.variantId).toBe('omaha8');
  });

  it('survives being saved and loaded in the middle of a game', () => {
    const t = tableWith(NAMES.slice(0, 3), 5000, on(HORSE));
    play(t, 4);
    start(t);
    t.state = JSON.parse(JSON.stringify(t.state));
    finish(t);
    t.state = JSON.parse(JSON.stringify(t.state));
    expect(play(t, 2)).toEqual(['omaha8', 'razz']);
  });

  it('keeps a game to the length it started with when players come and go', () => {
    const t = tableWith(NAMES.slice(0, 3), 5000, on(HORSE));
    play(t, 1);
    t.apply({ type: 'sit', seat: 3, player: { id: 'p3', name: 'Dee', kind: 'human' }, stack: 5000 });
    expect(play(t, 3)).toEqual(['holdem', 'holdem', 'omaha8']);
    t.apply({ type: 'stand', seat: 0 });
    expect(play(t, 4)).toEqual(['omaha8', 'omaha8', 'omaha8', 'razz']);
  });

  it('will not deal another game than the next one', () => {
    const t = tableWith(NAMES.slice(0, 2), 5000, on(HORSE));
    expect(() => t.apply({ type: 'start-hand', deck: seededDeck(1), variantId: 'razz' })).toThrow(EngineError);
    expect(t.state.hand).toBeNull();
  });

  it('refuses a list it cannot play', () => {
    const t = tableWith(NAMES.slice(0, 2), 5000);
    const set = (config: Partial<TableConfig>) => () => t.apply({ type: 'set-config', config });
    expect(set(on([]))).toThrow('Choose at least one game');
    expect(set(on([g('bingo')]))).toThrow('Unknown game');
    expect(set(on(HORSE, 0))).toThrow('at least one hand');
  });
});

describe('games of a rotation that do not fit', () => {
  it('skips a game that cannot seat everyone, and says which', () => {
    const t = tableWith(NAMES, 5000, on(EIGHT, 1));
    expect(nextRotationTurn(t.state)).toMatchObject({ at: 1, skipped: ['draw27'] });
    start(t);
    expect(t.state.hand!.variantId).toBe('holdem');
    expect(t.state.hand!.log[0]!.text).toBe('2-7 Triple Draw is skipped: it seats six at most');
    finish(t);
    start(t);
    expect(t.state.hand!.rotation!.skipped).toEqual([]);
  });

  it('drops a game half way when it no longer seats everyone, and starts the next afresh', () => {
    const t = tableWith(NAMES.slice(0, 6), 5000, on(EIGHT));
    expect(play(t, 2)).toEqual(['draw27', 'draw27']);
    t.apply({ type: 'sit', seat: 6, player: { id: 'p6', name: 'Gus', kind: 'human' }, stack: 5000 });
    start(t);
    expect(t.state.hand!.rotation).toMatchObject({ at: 1, left: 7, of: 7, skipped: ['draw27'] });
  });

  it('waits when nothing on the list fits, and picks up where it was', () => {
    const t = tableWith(NAMES.slice(0, 6), 5000, on([g('draw27'), g('badugi')], 2));
    play(t, 1);
    const before = t.state.rotation;
    t.apply({ type: 'sit', seat: 6, player: { id: 'p6', name: 'Gus', kind: 'human' }, stack: 5000 });
    expect(seatBlock(t.state)!.message).toBe('These games seat six at most; one player needs to sit out');
    expect(rotationStatus(t.state)).toBeNull();
    expect(() => start(t)).toThrow(EngineError);
    expect(t.state.rotation).toEqual(before);
    t.apply({ type: 'sit-out', seat: 6, out: true });
    expect(play(t, 2)).toEqual(['draw27', 'badugi']);
  });

  it('plays the one game that fits over and over', () => {
    const t = tableWith(NAMES, 5000, on([g('draw27'), g('holdem')], 1));
    expect(play(t, 3)).toEqual(['holdem', 'holdem', 'holdem']);
  });
});

describe('changing the settings of a rotation', () => {
  it('does not change the hand being played', () => {
    const t = tableWith(NAMES.slice(0, 2), 5000, { ...on(HORSE, 2), ante: 2 });
    start(t);
    const { variantId, betting, stakes, rotation } = t.state.hand!;
    t.apply({ type: 'set-config', config: { variantMode: { kind: 'locked', variantId: 'badugi' }, betting: 'no-limit', ante: 50 } });
    expect(t.state.hand).toMatchObject({ variantId, betting, stakes, rotation });
    expect(rotationStatus(t.state)).toBeNull();
    finish(t);
    expect(t.state.rotation).toBeNull();
    expect(play(t, 1)).toEqual(['badugi']);
  });

  it('keeps its place when the game is on the new list, during a hand or between hands', () => {
    for (const during of [true, false]) {
      const t = tableWith(NAMES.slice(0, 2), 5000, on(HORSE, 3));
      play(t, 4); // one hand into Omaha Hi-Lo
      if (during) start(t);
      t.apply({ type: 'set-config', config: on(EIGHT, 1) });
      if (during) finish(t);
      expect(play(t, during ? 2 : 3)).toEqual(during ? ['omaha8', 'razz'] : ['omaha8', 'omaha8', 'razz']);
    }
  });

  it('goes on to the next game the new list has when this one is taken off', () => {
    const t = tableWith(NAMES.slice(0, 2), 5000, on(HORSE, 3));
    play(t, 3);
    start(t); // Omaha Hi-Lo
    t.apply({ type: 'set-config', config: on([g('holdem'), g('stud7')], 3) });
    expect(rotationStatus(t.state)).toMatchObject({ game: g('omaha8'), left: 1, next: g('stud7') });
    finish(t);
    expect(play(t, 1)).toEqual(['stud7']);
  });

  it("goes on from the game's place in the new list when the list is reordered on its last hand", () => {
    const t = tableWith(NAMES.slice(0, 2), 5000, on([g('holdem'), g('omaha8'), g('razz')], 2));
    play(t, 1);
    start(t); // the last hand of hold'em
    t.apply({ type: 'set-config', config: on([g('omaha8'), g('holdem'), g('razz')], 2) });
    expect(rotationStatus(t.state)).toMatchObject({ game: g('holdem'), left: 1, next: g('razz') });
    finish(t);
    expect(play(t, 5)).toEqual(['razz', 'razz', 'omaha8', 'omaha8', 'holdem']);
  });

  it('does not take a game at other betting for the one taken off', () => {
    for (const during of [true, false]) {
      const t = tableWith(NAMES.slice(0, 2), 5000, on(EIGHT, 3));
      play(t, 4); // one hand into limit hold'em
      if (during) start(t);
      t.apply({ type: 'set-config', config: on(EIGHT.filter((_, i) => i !== 1), 3) });
      expect(rotationStatus(t.state)).toMatchObject(during ? { game: g('holdem'), left: 1, next: g('omaha8') } : { game: g('omaha8'), left: 3, next: g('razz') });
      if (during) finish(t);
      expect(play(t, 4)).toEqual(['omaha8', 'omaha8', 'omaha8', 'razz']);
    }
  });

  it('tells apart one game listed twice at different betting', () => {
    const limit = g('holdem');
    const noLimit = g('holdem', 'no-limit');
    const t = tableWith(NAMES.slice(0, 2), 5000, on([limit, g('razz'), noLimit, g('stud7')], 2));
    play(t, 5); // one hand into no-limit hold'em
    t.apply({ type: 'set-config', config: on([noLimit, g('stud7'), limit, g('razz')], 2) });
    expect(rotationStatus(t.state)).toMatchObject({ game: noLimit, left: 1, next: g('stud7') });
    start(t); // its last hand, and the two change places under it
    expect(t.state.hand!.betting).toBe('no-limit');
    t.apply({ type: 'set-config', config: on([limit, g('stud7'), noLimit, g('razz')], 2) });
    finish(t);
    expect(play(t, 3)).toEqual(['razz', 'razz', 'holdem']);
    expect(t.state.rotation).toEqual({ at: 0, run: { left: 1, of: 2 } });
  });

  it('starts at the top of a list that shares nothing', () => {
    const t = tableWith(NAMES.slice(0, 2), 5000, on(HORSE, 1));
    play(t, 2);
    t.apply({ type: 'set-config', config: on([g('badugi'), g('draw5')], 1) });
    expect(play(t, 2)).toEqual(['badugi', 'draw5']);
  });

  it("deals the rotation's game when it is set while a dealer is choosing", () => {
    for (const choose of [true, false]) {
      const t = tableWith(NAMES.slice(0, 2), 5000, { variantMode: { kind: 'dealers-choice', allowed: ['razz', 'draw5'] } });
      start(t);
      const seat = t.state.hand!.chooser!;
      t.apply({ type: 'set-config', config: on(HORSE) });
      if (choose) t.apply({ type: 'choose-variant', seat, variantId: 'holdem' });
      else t.apply({ type: 'timeout', seat });
      expect(t.state.hand).toMatchObject({ variantId: 'holdem', betting: 'fixed-limit', rotation: { at: 0, left: 2 } });
    }
  });
});

describe('where a rotation stands', () => {
  it('counts the hands left and names the next game, in every view', () => {
    const t = tableWith(NAMES.slice(0, 2), 5000, on(HORSE));
    expect(rotationStatus(viewFor(t.state, null))).toEqual({ game: HORSE[0], left: 2, next: HORSE[1], skipped: [] });
    start(t);
    expect(rotationStatus(viewFor(t.state, 'p0'))).toMatchObject({ left: 2, next: HORSE[1] });
    finish(t);
    expect(rotationStatus(t.state)).toMatchObject({ left: 1, next: HORSE[1] });
    play(t, 1);
    expect(rotationStatus(t.state)).toMatchObject({ game: HORSE[1], left: 2, next: HORSE[2] });
  });

  it('names what will be skipped, and still counts a player who is all in', () => {
    const t = tableWith(NAMES.slice(0, 7), 40, on([g('holdem', 'no-limit'), g('draw27'), g('razz')], 1));
    start(t);
    expect(rotationStatus(t.state)).toMatchObject({ next: g('razz'), skipped: ['draw27'] });
    t.act(t.actor()!, { type: 'raise', to: 40 });
    expect(rotationStatus(t.state)).toMatchObject({ next: g('razz'), skipped: ['draw27'] });
  });
});
