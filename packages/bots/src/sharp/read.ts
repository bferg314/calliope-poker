/**
 * What sharp reads off a betting decision: its cards, the board, where it
 * sits, and what each opponent has done this hand. All of it comes from the
 * seat's own input, so nothing here can see a card the seat could not.
 */
import type { BetInput, HandPlayerView } from '@calliope/engine';
import { cardId, type CardId } from './eval7.js';

export interface OpponentRead {
  seat: number;
  /** Chips still behind, plus what is already bet this street. */
  chips: number;
  allIn: boolean;
  /** Preflop: which raise of the hand each of theirs was (1 the open, 2 the three-bet, ...). Empty if none. */
  preflopRaises: number[];
  /** Preflop calls, with how many raises were in front of each. */
  preflopCalls: number[];
  /** Bets and raises after the flop. */
  postflopAggression: number;
  /** Calls after the flop. */
  postflopCalls: number;
  /** Bets and raises on the street being played. */
  aggressionThisStreet: number;
  /** Has not acted yet this street. */
  yetToAct: boolean;
  /** Put chips in preflop by choice (a raise, a call, or the big blind's check is not one). */
  voluntary: boolean;
}

export interface Read {
  hole: [CardId, CardId];
  board: CardId[];
  /** 0 preflop, 1 flop, 2 turn, 3 river. */
  street: number;
  bigBlind: number;
  /** The bot's chips behind plus what it already has in front of it this street. */
  chips: number;
  /** The smaller of the bot's chips and the biggest opponent's, in big blinds. */
  effectiveBB: number;
  opponents: OpponentRead[];
  /** Bets and raises this street so far (the blinds are not counted). */
  raisesThisStreet: number;
  /** Preflop calls of the big blind with no raise in front: limps. */
  limpers: number;
  /** Players yet to act behind the bot this street. */
  behind: number;
  /** The bot acts last after the flop. */
  inPosition: boolean;
}

/** Seats in the order they act after the flop: from the button's left round to the button. */
function postflopOrder(players: (HandPlayerView | null)[], button: number): number[] {
  const n = players.length;
  const order: number[] = [];
  for (let i = 1; i <= n; i++) {
    const s = (button + i) % n;
    if (players[s]) order.push(s);
  }
  return order;
}

export function readInput(input: BetInput): Read {
  const { table, seat } = input;
  const h = table.hand!;
  const me = h.players[seat]!;
  const hole = me.holeDown as string[];
  const bigBlind = table.config.blinds.big;

  const opp = new Map<number, OpponentRead>();
  for (const p of h.players) {
    if (!p || p.seat === seat || p.folded) continue;
    opp.set(p.seat, {
      seat: p.seat,
      chips: (table.seats[p.seat]?.stack ?? 0) + p.streetBet,
      allIn: p.allIn,
      preflopRaises: [],
      preflopCalls: [],
      postflopAggression: 0,
      postflopCalls: 0,
      aggressionThisStreet: 0,
      yetToAct: !p.acted && !p.allIn,
      voluntary: false,
    });
  }

  // The log starts each street with a 'street' entry, preflop included.
  let street = -1;
  let raises = 0;
  let raisesThisStreet = 0;
  let limpers = 0;
  for (const e of h.log) {
    if (e.kind === 'street') {
      street++;
      raisesThisStreet = 0;
      for (const o of opp.values()) o.aggressionThisStreet = 0;
      continue;
    }
    if (e.kind !== 'action' || !e.action || e.seat === null) continue;
    const a = e.action.type;
    const aggressive = a === 'bet' || a === 'raise';
    if (aggressive) raisesThisStreet++;
    const o = opp.get(e.seat);
    if (o && aggressive) o.aggressionThisStreet++;
    if (street <= 0) {
      if (aggressive) raises++;
      if (a === 'call' && raises === 0) limpers++;
      if (!o) continue;
      if (aggressive) { o.preflopRaises.push(raises); o.voluntary = true; }
      if (a === 'call') { o.preflopCalls.push(raises); o.voluntary = true; }
    } else if (o) {
      if (aggressive) o.postflopAggression++;
      if (a === 'call') o.postflopCalls++;
    }
  }

  const chips = (table.seats[seat]?.stack ?? 0) + me.streetBet;
  const opponents = [...opp.values()];
  const biggest = Math.max(0, ...opponents.map((o) => o.chips));
  const order = postflopOrder(h.players.map((p) => (p && !p.folded ? p : null)), h.button);
  return {
    hole: [cardId(hole[0]!), cardId(hole[1]!)],
    board: h.board.map(cardId),
    street: h.streetIndex,
    bigBlind,
    chips,
    effectiveBB: Math.min(chips, biggest) / bigBlind,
    opponents,
    raisesThisStreet: h.streetIndex === 0 ? raises : raisesThisStreet,
    limpers,
    behind: opponents.filter((o) => o.yetToAct).length,
    inPosition: order[order.length - 1] === seat,
  };
}
