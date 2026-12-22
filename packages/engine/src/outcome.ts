import { labelInSentence } from './evaluator.js';
import type { HandResult, HandSummary, PotAward, SeatIndex, SideName } from './types.js';

/**
 * Who won what, read from the pots as they were paid. Everything that tells a
 * player how a hand came out goes through here (the log, the table, the last
 * hand, the hand list, the review and the report), so none can disagree.
 */

export interface ShareWinner {
  seat: SeatIndex;
  name: string;
  amount: number;
  /** The hand that won it, or null when nobody had to show one. */
  label: string | null;
  /** On a `both` share, the hand that won the second side. */
  secondLabel?: string;
}

/** Part of a pot and who was paid it. */
export interface PotShare {
  /** `all` in a game with one winning hand; `both` when the same players won both sides. */
  side: SideName | 'both' | 'all';
  amount: number;
  winners: ShareWinner[];
}

export interface PotResult {
  amount: number;
  /** The names of everyone who could have won it. */
  between: string[];
  /** A split-pot game that got to a showdown. */
  split: boolean;
  /** In a split-pot game, nobody's hand qualified for the second side, which is this one. */
  missing: SideName | null;
  shares: PotShare[];
}

interface Who {
  name: string;
  label: string | null;
  second?: string | undefined;
}

export function potResults(pots: readonly PotAward[], who: (seat: SeatIndex) => Who): PotResult[] {
  return pots.map((pot) => {
    const winner = (seat: SeatIndex, amount: number, side: PotShare['side']): ShareWinner => {
      const w = who(seat);
      const label = side === 'low' ? w.second ?? null : w.label;
      return { seat, name: w.name, amount, label, ...(side === 'both' && w.second ? { secondLabel: w.second } : {}) };
    };
    const paid = (x: { winners: readonly SeatIndex[]; payouts: Record<SeatIndex, number> }, side: PotShare['side']): ShareWinner[] =>
      x.winners.filter((s) => (x.payouts[s] ?? 0) > 0).map((s) => winner(s, x.payouts[s]!, side));
    const shares: PotShare[] = pot.sides
      ? pot.sides.map((s) => ({ side: s.side, amount: s.amount, winners: paid(s, s.side) })).filter((s) => s.winners.length > 0)
      : [{ side: 'all', amount: pot.amount, winners: paid(pot, 'all') }];
    return {
      amount: pot.amount,
      between: pot.eligible.map((s) => who(s).name),
      split: !!pot.sides,
      missing: pot.sides?.length === 1 && pot.sides[0]!.side !== 'both' ? 'low' : null,
      shares,
    };
  });
}

/** A saved hand's pots. Empty for a hand saved before its pots were kept. */
export function summaryResults(h: { pots?: PotAward[]; players: Pick<HandSummary['players'][number], 'seat' | 'name' | 'handLabel' | 'secondLabel'>[] }): PotResult[] {
  return potResults(h.pots ?? [], (seat) => {
    const p = h.players.find((x) => x.seat === seat);
    return { name: p?.name ?? '?', label: p?.handLabel ?? null, second: p?.secondLabel };
  });
}

/** The pots of the hand just settled on the table. */
export function liveResults(r: HandResult, nameOf: (seat: SeatIndex) => string): PotResult[] {
  return potResults(r.pots, (seat) => ({ name: nameOf(seat), label: r.hands[seat]?.label ?? null, second: r.seconds?.[seat]?.label }));
}

/** "Ann", "Ann and Bob", "Ann, Bob and Cid". */
export function nameList(names: readonly string[]): string {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** The hand or hands a share was won with, set mid-sentence; empty when none was shown. */
export function shareHand(s: PotShare): string {
  const w = s.winners[0];
  if (!w?.label) return '';
  const first = labelInSentence(w.label);
  return w.secondLabel ? `${first}, and ${labelInSentence(w.secondLabel)}` : first;
}

/** The log's lines for one split pot. `potName` is "the pot", "the main pot" or "a side pot". */
export function splitLines(pot: PotResult, potName: string): { seat: SeatIndex | null; text: string }[] {
  return pot.shares.map((s, i) => {
    const names = nameList(s.winners.map((w) => w.name));
    const one = s.winners.length === 1;
    const seat = one ? s.winners[0]!.seat : null;
    const hand = shareHand(s);
    const withHand = hand ? ` with ${hand}` : '';
    if (s.side === 'both' || pot.missing) {
      const what = one ? `${names} scoops ${potName}` : `${names} split ${potName}${s.side === 'both' ? ' both ways' : ''}`;
      return { seat, text: `${what} of ${s.amount}${withHand}${pot.missing ? `. No ${pot.missing}.` : ''}` };
    }
    const half = `the ${s.side} half${i === 0 ? ` of ${potName}` : ''}`;
    return { seat, text: `${names} ${one ? 'wins' : 'split'} ${half}, ${s.amount},${withHand}` };
  });
}

const FRACTIONS: [number, number, string][] = [
  [1, 2, 'half'], [1, 4, 'a quarter'], [3, 4, 'three quarters'], [1, 3, 'a third'], [2, 3, 'two thirds'], [1, 6, 'a sixth'],
];

/** One split pot in a few words: "Ann won the high, Bob the low", "Ann three quarters, Bob a quarter". */
function splitPhrase(pot: PotResult): string {
  const [a, b] = pot.shares;
  if (!a) return 'nobody won';
  const names = (s: PotShare): string => nameList(s.winners.map((w) => w.name));
  if (!b) {
    if (a.winners.length === 1) return `${names(a)} scooped ${pot.amount.toLocaleString('en-US')}${pot.missing ? `, no ${pot.missing}` : ''}`;
    return `${names(a)} split it${pot.missing ? `, no ${pot.missing}` : a.side === 'both' ? ' both ways' : ''}`;
  }
  const inBoth = a.winners.some((w) => b.winners.some((x) => x.seat === w.seat));
  if (!inBoth) {
    const half = (s: PotShare, verb: string): string => (s.winners.length > 1 ? `${names(s)} split the ${s.side}` : `${names(s)}${verb} the ${s.side}`);
    return `${half(a, ' won')}, ${half(b, a.winners.length > 1 ? ' won' : '')}`;
  }
  // Someone won in both halves without scooping, so their fraction says it best.
  const parts = new Map<SeatIndex, { name: string; n: number; amount: number }>();
  const whole = 2 * a.winners.length * b.winners.length;
  for (const [s, each] of [[a, b.winners.length], [b, a.winners.length]] as const) {
    for (const w of s.winners) {
      const p = parts.get(w.seat) ?? { name: w.name, n: 0, amount: 0 };
      parts.set(w.seat, { name: w.name, n: p.n + each, amount: p.amount + w.amount });
    }
  }
  const said = [...parts.values()].sort((x, y) => y.n - x.n).map((p) => {
    const f = FRACTIONS.find(([n, d]) => n * whole === d * p.n);
    return f ? `${p.name} ${f[2]}` : null;
  });
  if (said.every((x) => x !== null)) return said.join(', ');
  return [...parts.values()].sort((x, y) => y.amount - x.amount).map((p) => `${p.name} ${p.amount.toLocaleString('en-US')}`).join(', ');
}

/**
 * A split-pot hand in one line, or null for a game with one winning hand (or
 * one where everybody else folded), which reads as it always has.
 */
export function splitSummary(pots: readonly PotResult[]): string | null {
  if (!pots.some((p) => p.split)) return null;
  const winners = new Map(pots.flatMap((p) => p.shares.flatMap((s) => s.winners)).map((w) => [w.seat, w.name]));
  // One player took every pot, however many there were.
  if (winners.size === 1) {
    const total = pots.reduce((a, p) => a + p.amount, 0);
    return `${[...winners.values()][0]} scooped ${total.toLocaleString('en-US')}${pots.every((p) => p.missing) ? ', no low' : ''}`;
  }
  if (pots.length === 1) return splitPhrase(pots[0]!);
  // No low in any of them: nothing was split, so it reads as who took what.
  if (pots.every((p) => p.missing)) {
    const took = new Map<SeatIndex, { name: string; amount: number }>();
    for (const w of pots.flatMap((p) => p.shares.flatMap((s) => s.winners))) took.set(w.seat, { name: w.name, amount: (took.get(w.seat)?.amount ?? 0) + w.amount });
    return `No low: ${[...took.values()].map((p, i) => `${p.name}${i === 0 ? ' won' : ''} ${p.amount.toLocaleString('en-US')}`).join(', ')}`;
  }
  return pots.map((p, i) => `${i === 0 ? 'Main pot' : pots.length > 2 ? `Side pot ${i}` : 'Side pot'}: ${splitPhrase(p)}`).join('; ');
}
