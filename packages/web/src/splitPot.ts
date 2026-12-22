/** What the table shows when a pot is split between a high hand and a low one. */
import { nameList, type Card, type HandRank, type HandResult, type PotResult, type SeatIndex, type WildTest } from '@calliope/engine';
import { lowOrder, readingOrder } from './handOrder.js';

/** The word after a winner's "+60": what they won it with. Empty for a mix, and in games with one winner. */
export type WinWord = 'high' | 'low' | 'scoop' | '';

export function winWords(pots: readonly PotResult[]): Record<SeatIndex, WinWord> {
  const out: Record<SeatIndex, WinWord> = {};
  for (const pot of pots) {
    if (!pot.split) continue;
    for (const share of pot.shares) {
      const word: WinWord = share.side === 'both' || pot.missing ? (share.winners.length === 1 ? 'scoop' : '') : share.side === 'all' ? '' : share.side;
      for (const w of share.winners) out[w.seat] = w.seat in out && out[w.seat] !== word ? '' : word;
    }
  }
  return out;
}

export interface WinningRow {
  /** Which half these cards won. Null when they won the whole pot. */
  side: 'high' | 'low' | null;
  /** Who won that half. */
  names: string;
  cards: Card[];
}

/**
 * The cards that won the main pot, for the middle of the table: one row, or
 * one for each half when different cards won them (even in the same player's
 * hand).
 */
export function winningRows(results: HandResult, main: PotResult | undefined, isWild?: WildTest): WinningRow[] {
  const first = main?.shares[0]?.winners[0];
  const high = first && results.hands[first.seat]?.cards;
  if (!main || !high || !results.showdown) return [];
  const whole: WinningRow = { side: null, names: '', cards: readingOrder(high, isWild) };
  if (!main.split || main.missing) return [whole];
  const lowSeat = main.shares.find((s) => s.side === 'low')?.winners[0]?.seat ?? first.seat;
  const low = results.seconds?.[lowSeat]?.cards;
  if (!low) return [whole];
  if (lowSeat === first.seat && low.every((c) => high.includes(c))) return [whole];
  // A pot too small to halve can leave one side with nothing to pay out.
  const row = (side: 'high' | 'low', cards: Card[]): WinningRow[] => {
    const share = main.shares.find((s) => s.side === side || s.side === 'both');
    return share ? [{ side, names: nameList(share.winners.map((w) => w.name)), cards }] : [];
  };
  return [...row('high', whole.cards), ...row('low', lowOrder(low, isWild))];
}

/** A low in as few words as say which it is: "8-6 low", or "wheel". */
export function shortLow(low: HandRank): string {
  const [a, b] = low.ranks;
  return a === 5 ? 'wheel' : `${a}-${b} low`;
}
