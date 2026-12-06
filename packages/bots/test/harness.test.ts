import { describe, expect, it } from 'vitest';
import { getBot, registerBot, runMatch, type Bot } from '../src/index.js';

const tight = getBot('classic:tight');

// Test bots: one that throws on every bet, one that bets an illegal amount, and one that leaves the draws to its fallback.
registerBot({ ...tight, id: 'test:throws', decide: () => { throw new Error('boom'); } });
registerBot({ ...tight, id: 'test:illegal', decide: () => ({ type: 'raise', to: 1 }) });
const drawsNothing: Bot = { ...tight, id: 'test:no-draws', plays: (input) => input.kind !== 'draw', fallback: 'classic:station' };
registerBot(drawsNothing);

const base = { betting: 'no-limit' as const, deals: 40, stackBB: 100, seed: 3, variants: ['holdem'] };

describe('the match harness', () => {
  it('breaks a bot exactly even against itself', () => {
    const r = runMatch({ ...base, bots: ['classic:loose', 'classic:loose'], seats: 2 });
    expect(r.standings).toHaveLength(1);
    expect(r.standings[0]!.bbPer100).toBe(0);
    expect(r.standings[0]!.ci95).toBe(0);
  });

  it('plays every pair heads-up from both seats of every deal', () => {
    const r = runMatch({ ...base, bots: ['classic:tight', 'classic:loose', 'classic:station'], seats: 2 });
    expect(r.mode).toBe('heads-up');
    expect(r.standings.map((s) => `${s.id} ${s.versus}`)).toEqual([
      'classic:tight classic:loose', 'classic:tight classic:station', 'classic:loose classic:station',
    ]);
    expect(r.hands).toBe(3 * 40 * 2);
    for (const s of r.standings) expect(s.hands).toBe(80);
    for (const b of r.bots) expect(b.errors + b.illegal).toBe(0);
  });

  it('is zero-sum multiway, with each bot in every seat', () => {
    const r = runMatch({ ...base, bots: ['classic:tight', 'classic:loose', 'classic:aggressive'], seats: 6, variants: ['holdem', 'omaha', 'stud7', 'draw27'] });
    expect(r.mode).toBe('multiway');
    expect(r.hands).toBe(40 * 6);
    // Each bot holds two of the six seats in every seating.
    for (const s of r.standings) expect(s.hands).toBe(40 * 6 * 2);
    const chips = r.standings.reduce((a, s) => a + s.bbPer100 * s.hands, 0);
    expect(Math.abs(chips)).toBeLessThan(1e-6);
    expect(r.bots.find((b) => b.id === 'classic:tight')!.decisions.draw).toBeGreaterThan(0);
  });

  it('runs dealer\'s choice', () => {
    const r = runMatch({ ...base, bots: ['classic:tight', 'classic:station'], seats: 3, deals: 20, dealersChoice: ['holdem', 'razz', 'badugi'], betting: 'variant-default' });
    const chose = r.bots.reduce((a, b) => a + b.decisions.choose, 0);
    expect(chose).toBe(20 * 3);
  });

  it('counts errors and illegal bets, and plays them as timeouts', () => {
    const r = runMatch({ ...base, bots: ['test:throws', 'test:illegal', 'classic:tight'], seats: 3 });
    const by = (id: string) => r.bots.find((b) => b.id === id)!;
    expect(by('test:throws').errors).toBeGreaterThan(0);
    expect(by('test:illegal').illegal).toBe(by('test:illegal').decisions.bet);
    expect(by('classic:tight').errors + by('classic:tight').illegal).toBe(0);
  });

  it('counts decisions handed to a fallback', () => {
    const r = runMatch({ ...base, bots: ['test:no-draws', 'classic:tight'], seats: 2, variants: ['draw5'] });
    const b = r.bots.find((x) => x.id === 'test:no-draws')!;
    expect(b.decisions.draw).toBeGreaterThan(0);
    expect(b.native.draw).toBe(0);
    expect(b.native.bet).toBe(b.decisions.bet);
  });
});
