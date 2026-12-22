import type { HandRank } from './evaluator.js';
import type { HandPlayer, PotAward, SeatIndex, SideAward, SideName } from './types.js';

export interface Pot {
  amount: number;
  eligible: SeatIndex[];
}

function sameSet(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((x) => b.includes(x));
}

/**
 * Build main and side pots from each player's committed chips.
 * Folded players' chips stay in the pots they contributed to but they are not eligible.
 */
export function buildPots(players: readonly (HandPlayer | null)[]): Pot[] {
  const contributors = players.filter((p): p is HandPlayer => p !== null && p.committed > 0);
  const levels = [...new Set(contributors.map((p) => p.committed))].sort((a, b) => a - b);
  const layers: Pot[] = [];
  let prev = 0;
  for (const level of levels) {
    let amount = 0;
    const eligible: SeatIndex[] = [];
    for (const p of contributors) {
      if (p.committed >= level) {
        amount += level - prev;
        if (!p.folded) eligible.push(p.seat);
      }
    }
    layers.push({ amount, eligible });
    prev = level;
  }
  // Merge layers with identical eligibility. A layer nobody can win (only folded
  // players reached it) is folded into the previous pot.
  const pots: Pot[] = [];
  for (const layer of layers) {
    const last = pots[pots.length - 1];
    if (last && (layer.eligible.length === 0 || sameSet(last.eligible, layer.eligible))) {
      last.amount += layer.amount;
    } else {
      pots.push({ amount: layer.amount, eligible: [...layer.eligible] });
    }
  }
  return pots;
}

/** What a split-pot game adds to `awardPots`: each qualifying seat's hand for the second side, and how halves are cut. */
export interface SecondSide {
  ranks: ReadonlyMap<SeatIndex, HandRank>;
  sides: readonly [SideName, SideName];
  oddChip: 'first-side' | 'position';
}

/**
 * Award pots to the best eligible hand(s). Odd chips go one each to the
 * winners, clockwise from the button; nobody is listed with a payout of zero.
 *
 * With `second`, each pot is halved between the best hand of each side among
 * the players eligible for that pot. The first side takes it all when nobody
 * there has a hand for the second, and when exactly the same players win both
 * it is shared between them once, so no chip is lost to rounding twice.
 */
export function awardPots(
  pots: readonly Pot[],
  ranks: ReadonlyMap<SeatIndex, HandRank>,
  button: SeatIndex,
  seatCount: number,
  second?: SecondSide,
): PotAward[] {
  const distance = (s: SeatIndex): number => (s - button - 1 + seatCount) % seatCount;

  /** The best hands among `seats`, clockwise from the button. */
  const best = (seats: readonly SeatIndex[], by: ReadonlyMap<SeatIndex, HandRank>): SeatIndex[] => {
    const contenders = seats.filter((s) => by.has(s));
    const top = Math.max(-Infinity, ...contenders.map((s) => by.get(s)!.value));
    return contenders.filter((s) => by.get(s)!.value === top).sort((a, b) => distance(a) - distance(b));
  };

  const share = (amount: number, winners: readonly SeatIndex[]): Record<SeatIndex, number> => {
    const payouts: Record<SeatIndex, number> = {};
    const each = Math.floor(amount / winners.length);
    const odd = amount - each * winners.length;
    winners.forEach((w, i) => {
      const paid = each + (i < odd ? 1 : 0);
      if (paid > 0) payouts[w] = paid;
    });
    return payouts;
  };

  return pots.map((pot): PotAward => {
    const first = best(pot.eligible, ranks);
    const base = { amount: pot.amount, eligible: [...pot.eligible] };
    if (!second) {
      const payouts = share(pot.amount, first);
      return { ...base, winners: first.filter((w) => w in payouts), payouts };
    }
    const other = best(pot.eligible, second.ranks);
    let sides: SideAward[];
    if (other.length === 0 || sameSet(first, other)) {
      const side = other.length === 0 ? second.sides[0] : 'both';
      sides = [{ side, amount: pot.amount, winners: first, payouts: share(pot.amount, first) }];
    } else {
      const half = Math.floor(pot.amount / 2);
      const toFirst = second.oddChip === 'first-side' || distance(first[0]!) <= distance(other[0]!);
      const firstHalf = toFirst ? pot.amount - half : half;
      sides = [
        { side: second.sides[0], amount: firstHalf, winners: first, payouts: share(firstHalf, first) },
        { side: second.sides[1], amount: pot.amount - firstHalf, winners: other, payouts: share(pot.amount - firstHalf, other) },
      ];
    }
    const payouts: Record<SeatIndex, number> = {};
    const winners: SeatIndex[] = [];
    for (const s of sides) {
      for (const w of s.winners) {
        const paid = s.payouts[w];
        if (paid === undefined) continue;
        if (!winners.includes(w)) winners.push(w);
        payouts[w] = (payouts[w] ?? 0) + paid;
      }
    }
    return { ...base, winners, payouts, sides };
  });
}
