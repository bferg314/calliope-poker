import { describe, expect, it } from 'vitest';
import { chooseInput, EngineError, seatBlock, seededDeck } from '../src/index.js';
import { tableWith } from './helpers.js';

describe("dealer's choice", () => {
  const config = { variantMode: { kind: 'dealers-choice' as const, allowed: ['holdem', 'omaha', 'stud7'] }, ante: 1 };

  it('waits for the button to choose, then deals that game', () => {
    const t = tableWith(['Ann', 'Bob', 'Cid'], 500, config);
    t.apply({ type: 'start-hand', deck: seededDeck(11) });
    const h = t.state.hand!;
    expect(h.stage).toBe('choosing');
    expect(h.chooser).toBe(h.button);
    expect(t.effects).toEqual([{ type: 'await-choice', seat: h.button }]);
    const other = (h.button + 1) % 3;
    expect(() => t.apply({ type: 'choose-variant', seat: other, variantId: 'omaha' })).toThrow(EngineError);
    expect(() => t.apply({ type: 'choose-variant', seat: h.button, variantId: 'stud5' })).toThrow(EngineError);
    t.apply({ type: 'choose-variant', seat: h.button, variantId: 'omaha' });
    expect(t.state.hand!.variantId).toBe('omaha');
    expect(t.state.hand!.stage).toBe('betting');
    expect(t.state.hand!.players[0]!.holeDown).toHaveLength(4);
    expect(t.state.lastVariantId).toBe('omaha');
  });

  it('falls back to the last game on timeout', () => {
    const t = tableWith(['Ann', 'Bob'], 500, config);
    t.apply({ type: 'start-hand', deck: seededDeck(12) });
    t.apply({ type: 'choose-variant', seat: t.state.hand!.chooser!, variantId: 'stud7' });
    t.act(t.actor()!, { type: 'fold' });
    t.apply({ type: 'finish-hand' });
    t.apply({ type: 'start-hand', deck: seededDeck(13) });
    t.apply({ type: 'timeout', seat: t.state.hand!.chooser! });
    expect(t.state.hand!.variantId).toBe('stud7');
  });

  it('can be started with the variant already chosen', () => {
    const t = tableWith(['Ann', 'Bob'], 500, config);
    t.apply({ type: 'start-hand', deck: seededDeck(14), variantId: 'holdem' });
    expect(t.state.hand!.stage).toBe('betting');
    expect(t.state.hand!.variantId).toBe('holdem');
  });
});

describe('games that fit the players', () => {
  const eight = ['Ann', 'Bob', 'Cid', 'Dee', 'Eve', 'Fay', 'Gus', 'Hal'];
  const dc = (allowed: string[]) => ({ variantMode: { kind: 'dealers-choice' as const, allowed } });

  it('says why nothing is dealt, and how many must sit out', () => {
    const locked = tableWith(eight, 500, { variantMode: { kind: 'locked', variantId: 'draw5' } });
    expect(seatBlock(locked.state)).toMatchObject({ players: 8, seats: 6, over: 2, message: 'Five-card Draw seats six; two players need to sit out' });
    expect(() => locked.apply({ type: 'start-hand', deck: seededDeck(1) })).toThrow(/seats six/);
    locked.apply({ type: 'sit-out', seat: 7, out: true });
    expect(seatBlock(locked.state)!.message).toBe('Five-card Draw seats six; one player needs to sit out');
    locked.apply({ type: 'sit-out', seat: 6, out: true });
    expect(seatBlock(locked.state)).toBeNull();
    locked.apply({ type: 'start-hand', deck: seededDeck(1) });
    expect(locked.state.hand!.stage).toBe('betting');
  });

  it('never starts a choice when nothing on the list fits', () => {
    const t = tableWith(eight, 500, dc(['draw5', 'badugi']));
    expect(seatBlock(t.state)!.message).toBe('These games seat six at most; two players need to sit out');
    expect(() => t.apply({ type: 'start-hand', deck: seededDeck(1) })).toThrow(EngineError);
    expect(t.state.handNumber).toBe(0);
  });

  it('too few players is not a block', () => {
    expect(seatBlock(tableWith(['Ann'], 500, dc(['draw5'])).state)).toBeNull();
  });

  it('offers and times out to games that fit', () => {
    const t = tableWith(eight, 500, dc(['draw5', 'badugi', 'stud7', 'holdem']));
    t.state = { ...t.state, lastVariantId: 'draw5' };
    t.apply({ type: 'start-hand', deck: seededDeck(1) });
    const seat = t.state.hand!.chooser!;
    expect(chooseInput(t.state, seat)!.allowed).toEqual(['stud7', 'holdem']);
    expect(() => t.apply({ type: 'choose-variant', seat, variantId: 'draw5' })).toThrow(EngineError);
    t.apply({ type: 'timeout', seat });
    expect(t.state.hand!.variantId).toBe('stud7');
  });

  it('calls the hand off when the list changes under the dealer and nothing fits', () => {
    const t = tableWith(eight, 500, dc(['holdem', 'draw5']));
    t.apply({ type: 'start-hand', deck: seededDeck(1) });
    t.apply({ type: 'set-config', config: dc(['draw5']) });
    t.apply({ type: 'timeout', seat: t.state.hand!.chooser! });
    expect(t.state.hand).toBeNull();
    expect(t.state.handNumber).toBe(0);
  });
});
