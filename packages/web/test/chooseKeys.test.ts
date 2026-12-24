import { describe, expect, it } from 'vitest';
import { stepGame } from '../src/chooseKeys.js';

/** `n` games laid out `across` to a row. */
const grid = (n: number, across: number) => Array.from({ length: n }, (_, i) => {
  const left = (i % across) * 100;
  const top = Math.floor(i / across) * 60;
  return { left, top, right: left + 90, bottom: top + 50 };
});

describe("the arrows in the dealer's choice", () => {
  it('start at the first game going forward, the last going back', () => {
    expect(stepGame(-1, 'ArrowDown', grid(5, 2))).toBe(0);
    expect(stepGame(-1, 'ArrowRight', grid(5, 2))).toBe(0);
    expect(stepGame(-1, 'ArrowUp', grid(5, 2))).toBe(4);
    expect(stepGame(-1, 'ArrowLeft', grid(5, 2))).toBe(4);
  });

  it('go left and right through the list, on to the next row, and stop at the ends', () => {
    expect(stepGame(0, 'ArrowRight', grid(5, 2))).toBe(1);
    expect(stepGame(1, 'ArrowRight', grid(5, 2))).toBe(2);
    expect(stepGame(2, 'ArrowLeft', grid(5, 2))).toBe(1);
    expect(stepGame(4, 'ArrowRight', grid(5, 2))).toBe(4);
    expect(stepGame(0, 'ArrowLeft', grid(5, 2))).toBe(0);
  });

  it('go up and down a column, and into a short last row', () => {
    expect(stepGame(0, 'ArrowDown', grid(5, 3))).toBe(3);
    expect(stepGame(4, 'ArrowUp', grid(5, 3))).toBe(1);
    expect(stepGame(2, 'ArrowDown', grid(5, 3))).toBe(4);
    expect(stepGame(4, 'ArrowDown', grid(5, 3))).toBe(4);
    expect(stepGame(1, 'ArrowUp', grid(5, 3))).toBe(1);
  });

  it('leave every other key alone, and do nothing with no game to pick', () => {
    expect(stepGame(0, 'Enter', grid(5, 2))).toBe(-1);
    expect(stepGame(0, 'f', grid(5, 2))).toBe(-1);
    expect(stepGame(-1, 'ArrowDown', [])).toBe(-1);
  });
});
