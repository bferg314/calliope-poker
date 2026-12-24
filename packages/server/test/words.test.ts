import { describe, expect, it } from 'vitest';
import { phraseSchema } from '@calliope/shared';
import { WORDS } from '../src/wordlist.js';

const others = ['heron', 'otter', 'crane', 'finch'];
const accepts = (word: string): boolean => phraseSchema.safeParse([word, ...others]).success;

describe('ticket words', () => {
  it('can all be typed back in to recover a name', () => {
    const four = ['heronx', 'otterx', 'cranex', 'finchx'];
    expect(WORDS.filter((w) => !phraseSchema.safeParse([w, ...four]).success)).toEqual([]);
  });

  it('may have a hyphen inside, never at an end', () => {
    expect(accepts('yo-yo')).toBe(true);
    expect(accepts('-yoyo')).toBe(false);
    expect(accepts('yoyo-')).toBe(false);
  });

  it('still need three characters, and no others than letters and hyphens', () => {
    expect(accepts('yo')).toBe(false);
    expect(accepts('yo yo')).toBe(false);
    expect(accepts('yoyo1')).toBe(false);
  });
});
