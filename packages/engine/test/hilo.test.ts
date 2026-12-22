import { describe, expect, it } from 'vitest';
import {
  awardPots, bestHand, bestLow, bestLowEight, bestLowEightOmaha, combinations, evaluateCards, fullDeck, getVariant, legalActions, liveResults,
  mulberry32, qualifiesEight, rankOf, seededDeck, shuffle, splitSummary, summarizeHand, summaryResults, wildTest,
  type Card, type HandRank, type Pot, type SecondSide, type TableConfig, type Wild,
} from '../src/index.js';
import { riggedDeck, tableWith, type Sim } from './helpers.js';

const cards = (s: string): Card[] => s.split(' ');
const rank = (value: number): HandRank => ({ category: 0, ranks: [], value, label: `v${value}`, cards: [] });

/** The lowest eight-or-better five, tried the slow way; ranks high to low with aces as 1, or null. */
function slowLow(fives: Card[][]): number[] | null {
  let best: number[] | null = null;
  for (const five of fives) {
    const r = five.map((c) => (rankOf(c) === 14 ? 1 : rankOf(c))).sort((a, b) => b - a);
    if (new Set(r).size < 5 || r[0]! > 8) continue;
    if (!best || r.some((x, i) => x < best![i]! && r.slice(0, i).every((y, k) => y === best![k]))) best = r;
  }
  return best;
}

describe('eight-or-better lows', () => {
  it('takes five different ranks of eight or under, and nothing else', () => {
    expect(bestLowEight(cards('8c 7d 6h 5s 4c'))!.label).toBe('Eight low, 8-7-6-5-4');
    expect(bestLowEight(cards('9c 7d 6h 5s 4c'))).toBeNull();
    expect(bestLowEight(cards('8c 7d 6h 5s 5c'))).toBeNull();
    expect(bestLowEight(cards('5c 4d 3h 2s Ac'))!.label).toBe('Wheel, 5-4-3-2-A');
    expect(bestLowEight(cards('6h 5h 4h 3h 2h'))!.ranks).toEqual([6, 5, 4, 3, 2]);
  });

  it('compares all five ranks from the top down', () => {
    const v = (s: string): number => bestLowEight(cards(s))!.value;
    expect(v('7c 6d 5h 4s 3c')).toBeGreaterThan(v('8c 4d 3h 2s Ac'));
    expect(v('8c 6d 5h 3s 2c')).toBeGreaterThan(v('8c 6d 5h 4s Ac'));
    expect(v('8c 6d 5h 3s Ac')).toBeGreaterThan(v('8c 6d 5h 3s 2c'));
    expect(v('8c 6d 5h 3s 2c')).toBe(v('8d 6c 5s 3h 2d'));
  });

  it('never reads four low cards as a made low', () => {
    expect(bestLowEight(cards('Ac 2d 3h 4s'))).toBeNull();
    expect(bestLowEight(cards('Ac 2d 3h 4s Kc Kd'))).toBeNull();
    expect(qualifiesEight(bestLow(cards('Ac 2d 3h 4s')))).toBe(false);
  });

  it('uses exactly two hole cards in Omaha', () => {
    const low = (h: string, b: string): string | null => bestLowEightOmaha(cards(h), cards(b))?.label ?? null;
    expect(low('Ac Kd Qh Js', '2d 3h 4s 5c Kc')).toBeNull(); // one low card in the hole
    expect(low('Ac 2d Kh Ks', '3h 4s Tc Jd Qc')).toBeNull(); // two on the board
    expect(low('Ac 2d Kh Ks', '3h 3s 4c Jd Qc')).toBeNull(); // a pair on the board is one rank
    expect(low('Ac 2d Kh Ks', 'Ad 3s 4h 5c Kc')).toBe('Wheel, 5-4-3-2-A'); // counterfeited ace, still a wheel
    expect(low('Ac 2d Kh Ks', 'Ad 3s 4h Kc Qc')).toBeNull(); // counterfeited, and no other pair
    expect(low('Ac 2d 5h Ks', 'Ad 3s 4h Kc Qc')).toBe('Wheel, 5-4-3-2-A'); // the 2-5 pair rescues it
  });

  it('fills a wild card inside a legal combination', () => {
    const jokers = wildTest({ kind: 'jokers' });
    expect(bestLowEightOmaha(cards('Ac 2d Kh Ks'), cards('3h 4s *1 Jd Qc'), jokers)!.label).toBe('Wheel, 5-4-3-2-A');
    expect(bestLowEightOmaha(cards('*1 Kd Qh Js'), cards('2d 3h 4s Tc Kc'), jokers)).toBeNull(); // a wild and a king
    expect(bestLowEightOmaha(cards('*1 8d Qh Js'), cards('2d 3h 4s Tc Kc'), jokers)!.label).toBe('Eight low, 8-4-3-2-A');
    const kings = wildTest({ kind: 'rank', rank: 13 });
    expect(bestLowEight(cards('Kc 2d 3h 4s 7c Qd Jd'), kings)!.label).toBe('Seven low, 7-4-3-2-A');
  });

  it('agrees with trying every hand, over thousands of deals', () => {
    let lows = 0;
    for (let seed = 1; seed <= 3000; seed++) {
      const d = seededDeck(seed);
      const seven = d.slice(0, 7);
      expect(bestLowEight(seven)?.ranks ?? null, seven.join(' ')).toEqual(slowLow(combinations(seven, 5)));
      const n = 4 + (seed % 3);
      const hole = d.slice(7, 7 + n);
      const board = d.slice(20, 20 + 3 + (seed % 3));
      const all = combinations(hole, 2).flatMap((h) => combinations(board, 3).map((b) => [...h, ...b]));
      const got = bestLowEightOmaha(hole, board);
      if (got) lows++;
      expect(got?.ranks ?? null, `${hole.join(' ')} | ${board.join(' ')}`).toEqual(slowLow(all));
    }
    expect(lows).toBeGreaterThan(300);
  });
});

describe('splitting a pot', () => {
  /** Awards with the button in the last of eight seats, so seat 0 is first clockwise. */
  const award = (pots: Pot[], high: Record<number, number>, low: Record<number, number>, oddChip: SecondSide['oddChip'] = 'first-side') => {
    const map = (o: Record<number, number>) => new Map(Object.entries(o).map(([s, v]) => [Number(s), rank(v)]));
    return awardPots(pots, map(high), 7, 8, { ranks: map(low), sides: ['high', 'low'], oddChip });
  };
  const one = (amount: number, eligible: number[], high: Record<number, number>, low: Record<number, number>, odd?: SecondSide['oddChip']) =>
    award([{ amount, eligible }], high, low, odd)[0]!;

  it('halves it between two players', () => {
    const a = one(120, [0, 1], { 0: 9, 1: 2 }, { 1: 5 });
    expect(a.payouts).toEqual({ 0: 60, 1: 60 });
    expect(a.sides).toEqual([
      { side: 'high', amount: 60, winners: [0], payouts: { 0: 60 } },
      { side: 'low', amount: 60, winners: [1], payouts: { 1: 60 } },
    ]);
  });

  it('pays a scoop once', () => {
    expect(one(121, [0, 1], { 0: 9, 1: 2 }, { 0: 6, 1: 5 }).sides).toEqual([{ side: 'both', amount: 121, winners: [0], payouts: { 0: 121 } }]);
  });

  it('gives the high everything when there is no low', () => {
    expect(one(121, [0, 1], { 0: 9, 1: 2 }, {}).sides).toEqual([{ side: 'high', amount: 121, winners: [0], payouts: { 0: 121 } }]);
  });

  it('quarters, sixths and threes', () => {
    expect(one(100, [0, 1], { 0: 9, 1: 2 }, { 0: 5, 1: 5 }).payouts).toEqual({ 0: 75, 1: 25 });
    expect(one(120, [0, 1, 2], { 0: 9, 1: 2, 2: 2 }, { 0: 5, 1: 5, 2: 5 }).payouts).toEqual({ 0: 80, 1: 20, 2: 20 });
    expect(one(120, [0, 1, 2, 3], { 0: 9, 1: 2, 2: 2, 3: 2 }, { 1: 5, 2: 5, 3: 5 }).payouts).toEqual({ 0: 60, 1: 20, 2: 20, 3: 20 });
  });

  it('puts the odd chip on the high, and splits a half by position', () => {
    expect(one(101, [0, 1], { 0: 2, 1: 9 }, { 0: 5 }).payouts).toEqual({ 0: 50, 1: 51 });
    // 103: 52 to the high, 51 to the low, whose odd chip goes to the first seat left of the button.
    expect(one(103, [0, 1, 2], { 0: 2, 1: 2, 2: 9 }, { 0: 5, 1: 5 }).payouts).toEqual({ 0: 26, 1: 25, 2: 52 });
  });

  it('can give the odd chip by position instead', () => {
    expect(one(101, [0, 1], { 0: 2, 1: 9 }, { 0: 5 }, 'position').payouts).toEqual({ 0: 51, 1: 50 });
    expect(one(101, [0, 1], { 0: 9, 1: 2 }, { 1: 5 }, 'position').payouts).toEqual({ 0: 51, 1: 50 });
  });

  it('splits once between players who tie both ways', () => {
    expect(one(102, [0, 1], { 0: 9, 1: 9 }, { 0: 5, 1: 5 })).toMatchObject({ payouts: { 0: 51, 1: 51 }, sides: [{ side: 'both', winners: [0, 1] }] });
    expect(one(100, [0, 1, 2], { 0: 9, 1: 9, 2: 9 }, { 0: 5, 1: 5, 2: 5 }).payouts).toEqual({ 0: 34, 1: 33, 2: 33 });
  });

  it('splits the halves apart when the winners only overlap', () => {
    // 101: the high's 51 between 0 and 1, the low's 50 between 1 and 2.
    expect(one(101, [0, 1, 2], { 0: 9, 1: 9, 2: 1 }, { 1: 5, 2: 5 }).payouts).toEqual({ 0: 26, 1: 50, 2: 25 });
  });

  it('lists nobody who was paid nothing', () => {
    const a = one(3, [0, 1, 2], { 0: 9, 1: 2, 2: 2 }, { 1: 5, 2: 5 });
    expect(a.payouts).toEqual({ 0: 2, 1: 1 });
    expect(a.winners).toEqual([0, 1]);
    expect(a.sides![1]!.winners).toEqual([1, 2]);
    const plain = awardPots([{ amount: 1, eligible: [0, 1] }], new Map([[0, rank(1)], [1, rank(1)]]), 7, 8)[0]!;
    expect(plain).toEqual({ amount: 1, eligible: [0, 1], winners: [0], payouts: { 0: 1 } });
  });

  it('judges the low pot by pot', () => {
    // Seat 0 is short: its low wins half the main pot only, and the side pot has none.
    const [main, side] = award([{ amount: 90, eligible: [0, 1, 2] }, { amount: 200, eligible: [1, 2] }], { 0: 1, 1: 9, 2: 5 }, { 0: 5 });
    expect(main!.payouts).toEqual({ 0: 45, 1: 45 });
    expect(side!.sides).toEqual([{ side: 'high', amount: 200, winners: [1], payouts: { 1: 200 } }]);
  });
});

/** Play a hand to its end with checks and calls. */
function checkDown(t: Sim): void {
  for (let guard = 0; guard < 300 && t.state.hand!.stage === 'betting'; guard++) {
    const seat = t.actor()!;
    t.act(seat, legalActions(t.state, seat)!.canCheck ? { type: 'check' } : { type: 'call' });
  }
}
const results = (t: Sim): string[] => t.state.hand!.log.filter((l) => l.kind === 'result').map((l) => l.text);
const line = (t: Sim): string | null => splitSummary(summaryResults(summarizeHand(t.state)));
const o8: Partial<TableConfig> = { variantMode: { kind: 'locked', variantId: 'omaha8' } };
const s8: Partial<TableConfig> = { variantMode: { kind: 'locked', variantId: 'stud8' }, ante: 2, bringIn: 5, fixedLimit: { small: 10, big: 20 } };

/** A deck for `hands` (seat by seat) and a board, given who is dealt to first. */
function omahaDeck(hands: string[], board: string, button: number): Card[] {
  const order = hands.map((_, i) => hands[(button + 1 + i) % hands.length]!.split(' '));
  const top: Card[] = [];
  for (let c = 0; c < 4; c++) for (const h of order) top.push(h[c]!);
  return riggedDeck([...top, ...board.split(' ')]);
}
/** Deal a hand of Omaha Hi-Lo with exactly these cards; the button follows from the first card dealt. */
function omaha(names: string[], hands: string[], board: string, stacks?: number[]): Sim {
  const t = tableWith(names, 1000, o8);
  stacks?.forEach((stack, i) => { t.state.seats[i]!.stack = stack; });
  for (let button = 0; button < names.length; button++) {
    const deck = omahaDeck(hands, board, button);
    if (rankOf(deck[0]!) % names.length !== button) continue;
    return t.apply({ type: 'start-hand', deck });
  }
  // No button agrees with its own first card: set one, as a table past its first hand has.
  t.state.button = names.length - 1;
  return t.apply({ type: 'start-hand', deck: omahaDeck(hands, board, 0) });
}

describe('Omaha Hi-Lo', () => {
  it('splits, says who won what, and keeps it in the saved hand', () => {
    const t = omaha(['Ann', 'Bob'], ['Kc Kd Qh Js', 'Ac 2d 9h 9s'], '3h 4s 7c Kh Td');
    checkDown(t);
    expect(results(t)).toEqual([
      'Ann wins the high half of the pot, 10, with three of a kind, kings',
      'Bob wins the low half, 10, with seven low, 7-4-3-2-A',
    ]);
    const saved = JSON.parse(JSON.stringify(summarizeHand(t.state))) as ReturnType<typeof summarizeHand>;
    expect(saved.pots![0]!.sides!.map((s) => s.side)).toEqual(['high', 'low']);
    expect(saved.players.map((p) => p.secondLabel)).toEqual([undefined, 'Seven low, 7-4-3-2-A']);
    expect(saved.players.every((p) => p.wonShowdown)).toBe(true);
    expect(splitSummary(summaryResults(saved))).toBe('Ann won the high, Bob the low');
    expect(liveResults(t.state.hand!.results!, (s) => ['Ann', 'Bob'][s]!)).toEqual(summaryResults(saved));
  });

  it('scoops with two different hands', () => {
    const t = omaha(['Ann', 'Bob'], ['Ac 2d Kc Kd', 'Qc Qd Jh 9s'], '3h 4s 7c Kh Td');
    checkDown(t);
    expect(results(t)).toEqual(['Ann scoops the pot of 20 with three of a kind, kings, and seven low, 7-4-3-2-A']);
    const r = t.state.hand!.results!;
    expect(r.hands[0]!.cards).not.toEqual(r.seconds![0]!.cards);
    expect(line(t)).toBe('Ann scooped 20');
  });

  it('says when there was no low', () => {
    const t = omaha(['Ann', 'Bob'], ['Kc Kd Qh Js', 'Ac 2d 9h 9s'], '3h 4s Jc Kh Td');
    checkDown(t);
    expect(results(t)).toEqual(['Ann scoops the pot of 20 with three of a kind, kings. No low.']);
    expect(line(t)).toBe('Ann scooped 20, no low');
    expect(t.state.hand!.results!.seconds).toEqual({});
  });

  it('quarters', () => {
    const t = omaha(['Ann', 'Bob'], ['Ac 2d Kc Kd', 'Ad 2c Qh Js'], '3h 4s 7c Kh 9d');
    checkDown(t);
    expect(t.state.hand!.results!.net).toEqual({ 0: 5, 1: -5 });
    expect(results(t)).toEqual([
      'Ann wins the high half of the pot, 10, with three of a kind, kings',
      'Bob and Ann split the low half, 10, with seven low, 7-4-3-2-A',
    ]);
    expect(line(t)).toBe('Ann three quarters, Bob a quarter');
  });

  it('looks for no low when everyone else folds, before or after three low cards', () => {
    for (const calls of [0, 3]) {
      const t = omaha(['Ann', 'Bob'], ['Ac 2d Kc Kd', 'Ad 2c Qh Js'], '3h 4s 7c Kh 9d');
      for (let i = 0; i < calls; i++) {
        const seat = t.actor()!;
        t.act(seat, legalActions(t.state, seat)!.canCheck ? { type: 'check' } : { type: 'call' });
      }
      t.act(t.actor()!, { type: 'fold' });
      const r = t.state.hand!.results!;
      expect(r.showdown).toBe(false);
      expect(r.pots.every((p) => p.sides === undefined)).toBe(true);
      expect(r.seconds).toBeUndefined();
      expect(line(t)).toBeNull();
    }
  });

  it('has a low in the main pot and none in the side pot', () => {
    // Cid is all in for 10 with the only low.
    const t = omaha(['Ann', 'Bob', 'Cid'], ['Kc Kd Qh Js', 'Qc Qd Jh 9s', 'Ac 2d 8h 9h'], '3h 4s 7c Kh Td', [1000, 1000, 10]);
    for (let guard = 0; guard < 60 && t.state.hand!.stage === 'betting'; guard++) {
      const seat = t.actor()!;
      const legal = legalActions(t.state, seat)!;
      t.act(seat, legal.raise?.kind === 'bet' ? { type: 'bet', to: legal.raise.min } : legal.canCheck ? { type: 'check' } : { type: 'call' });
    }
    const [main, side] = t.state.hand!.results!.pots;
    expect(main!.payouts).toEqual({ 0: 15, 2: 15 });
    expect(side!.sides!.map((s) => s.side)).toEqual(['high']);
    expect(line(t)).toBe(`Main pot: Ann won the high, Cid the low; Side pot: Ann scooped ${side!.amount}, no low`);
  });

  it('says who took what when no pot had a low', () => {
    const high = (seat: number, amount: number) => ({ side: 'high' as const, amount, winners: [seat], payouts: { [seat]: amount } });
    const pot = (seat: number, amount: number) => ({ amount, eligible: [0, 1], winners: [seat], payouts: { [seat]: amount }, sides: [high(seat, amount)] });
    const players = ['Ann', 'Bob'].map((name, seat) => ({ seat, name, handLabel: 'Flush, ace high' }));
    expect(splitSummary(summaryResults({ pots: [pot(0, 60), pot(1, 40), pot(1, 1200)], players }))).toBe('No low: Ann won 60, Bob 1,240');
  });

  it('ignores a folded low', () => {
    const t = omaha(['Ann', 'Bob', 'Cid'], ['Kc Kd Qh Js', 'Qc Qd Jh 9s', 'Ac 2d 8h 9h'], '3h 4s 7c Kh Td');
    for (let guard = 0; guard < 60 && t.state.hand!.stage === 'betting'; guard++) {
      const seat = t.actor()!;
      const legal = legalActions(t.state, seat)!;
      t.act(seat, seat === 2 && t.state.hand!.streetIndex === 3 ? { type: 'fold' } : legal.canCheck ? { type: 'check' } : { type: 'call' });
    }
    expect(line(t)).toBe('Ann scooped 30, no low');
  });
});

describe('Stud Hi-Lo', () => {
  /** Three players in seats 0 to 2 with the button in seat 0, so cards go to Bob, Cid, then Ann. */
  const stud = (top: string, config: Partial<TableConfig> = {}, stacks: number[] = [500, 500, 500]): Sim => {
    const t = tableWith(['Ann', 'Bob', 'Cid'], 500, { ...s8, ...config });
    stacks.forEach((x, i) => { t.state.seats[i]!.stack = x; });
    t.state.button = 2;
    return t.apply({ type: 'start-hand', deck: riggedDeck(top.split(' ')) });
  };

  it('has the lowest card bring it in, an ace high, and ties go to the lower suit', () => {
    expect(stud('3c 4d 5h 6s 7c 8d Kh 2s 2d').state.hand!.players[0]!.streetBet).toBe(5); // Ann's 2d under Cid's 2s
    expect(stud('3c 4d 5h 6s 7c 8d Kh As 9d').state.hand!.players[0]!.streetBet).toBe(5); // the nine, not the ace
  });

  it('acts high first and keeps the small bet on fourth street, even with a pair showing', () => {
    const t = stud('3c 4d 5h 6s 7c 8d Kh 2s 9d Kd Ah As');
    t.act(0, { type: 'call' });
    t.act(1, { type: 'call' });
    expect(t.actor()).toBe(1);
    expect(legalActions(t.state, 1)!.raise).toEqual({ kind: 'bet', min: 10, max: 10, fixed: true });
  });

  it('makes everyone owe the whole bring-in when the low card is all in', () => {
    const forAnte = stud('3c 4d 5h 6s 7c 8d Kh 2s 9d', {}, [500, 500, 2]);
    expect(forAnte.state.hand!.players[2]!.streetBet).toBe(0);
    expect(legalActions(forAnte.state, 0)).toMatchObject({ canCheck: false, toCall: 5, raise: { min: 10, max: 10 } });
    const forPart = stud('3c 4d 5h 6s 7c 8d Kh 2s 9d', {}, [500, 500, 5]);
    expect(forPart.state.hand!.players[2]!.streetBet).toBe(3);
    expect(legalActions(forPart.state, 0)!.toCall).toBe(5);
    expect(forPart.state.hand!.log.some((l) => l.text === 'Cid has the bring-in and is all in for 3; it is 5 to call')).toBe(true);
    checkDown(forPart);
    expect(forPart.state.seats.reduce((a, s) => a + (s?.stack ?? 0), 0)).toBe(1005);
  });

  it('counts a shared last card for who acts first and for both halves', () => {
    let changed = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const t = tableWith(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'], 500, s8);
      t.apply({ type: 'start-hand', deck: seededDeck(seed) });
      for (let guard = 0; guard < 200 && t.state.hand!.stage === 'betting' && t.state.hand!.streetIndex < 4; guard++) {
        const seat = t.actor()!;
        t.act(seat, legalActions(t.state, seat)!.canCheck ? { type: 'check' } : { type: 'call' });
      }
      const h = t.state.hand!;
      expect(h.board).toHaveLength(1);
      const lead = (withBoard: boolean): number => {
        const v = h.players.map((p) => evaluateCards([...p!.holeUp, ...(withBoard ? h.board : [])]).value);
        const top = Math.max(...v);
        for (let k = 1; k <= 8; k++) if (v[(h.button + k) % 8] === top) return (h.button + k) % 8;
        return -1;
      };
      expect(h.round.actor, `seed ${seed}`).toBe(lead(true));
      if (lead(true) !== lead(false)) changed++;
      checkDown(t);
      for (const p of h.players) {
        const all = [...p!.holeDown, ...p!.holeUp, ...h.board];
        expect(t.state.hand!.results!.hands[p!.seat]!.value).toBe(bestHand(all).value);
        expect(t.state.hand!.results!.seconds![p!.seat]?.value).toBe(bestLowEight(all)?.value);
      }
    }
    expect(changed).toBeGreaterThan(0);
  });
});

describe('any hi-lo hand', () => {
  it('pays out exactly what went in, to people holding what won', () => {
    const wilds: Wild[] = [{ kind: 'none' }, { kind: 'none' }, { kind: 'jokers' }, { kind: 'rank', rank: 5 }];
    let split = 0;
    let sidePots = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const rng = mulberry32(seed);
      const id = seed % 2 ? 'omaha8' : 'stud8';
      const v = getVariant(id);
      const n = 2 + rng(5);
      const t = tableWith(Array.from({ length: n }, (_, i) => `P${i}`), 1, { ...(id === 'omaha8' ? o8 : s8), wild: wilds[seed % 4]! });
      let chips = 0;
      for (const s of t.state.seats) if (s) { s.stack = 5 + rng(150); chips += s.stack; }
      t.apply({ type: 'start-hand', deck: shuffle(fullDeck(2), rng) });
      for (let guard = 0; guard < 400 && t.state.hand!.stage === 'betting'; guard++) {
        const seat = t.actor()!;
        const legal = legalActions(t.state, seat)!;
        const roll = rng(10);
        t.act(seat, legal.raise && roll < 4 ? { type: legal.raise.kind, to: legal.raise.max } : legal.canCheck ? { type: 'check' } : roll === 9 ? { type: 'fold' } : { type: 'call' });
      }
      const r = t.state.hand!.results!;
      expect(t.state.seats.reduce((a, s) => a + (s?.stack ?? 0), 0)).toBe(chips);
      if (r.pots.length > 1) sidePots++;
      const sum = (o: Record<number, number>): number => Object.values(o).reduce((a, b) => a + b, 0);
      for (const pot of r.pots) {
        expect(sum(pot.payouts)).toBe(pot.amount);
        expect(!!pot.sides).toBe(r.showdown);
        if (!pot.sides) continue;
        if (pot.sides.length === 2) split++;
        expect(pot.sides.reduce((a, s) => a + s.amount, 0)).toBe(pot.amount);
        const lows = pot.eligible.filter((s) => r.seconds![s]);
        expect(pot.sides.length === 1 && pot.sides[0]!.side === 'high').toBe(lows.length === 0);
        for (const s of pot.sides) {
          expect(sum(s.payouts)).toBe(s.amount);
          const by = s.side === 'low' ? r.seconds! : r.hands;
          for (const w of s.winners) for (const e of pot.eligible) expect(by[w]!.value).toBeGreaterThanOrEqual(by[e]?.value ?? 0);
        }
      }
      for (const p of t.state.hand!.players) {
        if (!p || !r.showdown || p.folded) continue;
        const hole = [...p.holeDown, ...p.holeUp];
        expect(r.hands[p.seat]!.value).toBe(v.evaluate(hole, t.state.hand!.board, wildTest(t.state.hand!.wild)).value);
      }
      expect(r.winners.every((w) => r.pots.some((p) => p.payouts[w]! > 0))).toBe(true);
    }
    expect(split).toBeGreaterThan(60);
    expect(sidePots).toBeGreaterThan(60);
  });
});
