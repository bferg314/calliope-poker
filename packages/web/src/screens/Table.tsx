import { Fragment, lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  betInputFromView, chooseInputFromView, gameFits, getVariant, labelInSentence, liveResults, rotationStatus, seatBlock, splitSummary, summaryResults, variantIdsOf, wildTest, type Action, type HandView, type Wild,
} from '@calliope/engine';
import { isPractice, MAX_HANDS_LIMIT, SERVER_LIMIT_WARNING_MINUTES, stakesLabel, type RoomView } from '@calliope/shared';
import { spotFrom } from '../betSizing.js';
import { Board, Pot, SharedCard } from '../components/Board.js';
import { Card } from '../components/Card.js';
import { shortLow, winningRows, winWords, type WinWord } from '../splitPot.js';
import { useActiveDeck } from '../decks.js';
import { SeatCard } from '../components/Seat.js';
import { ActionBar } from '../components/ActionBar.js';
import { DrawBar } from '../components/DrawBar.js';
import { FillBots } from '../components/FillBots.js';
import { GameStrip } from '../components/GameStrip.js';
import { Invite } from '../components/Invite.js';
import { HandReview } from '../components/HandReview.js';
import { useGameGuide } from '../components/GameGuide.js';
import { useConfirm } from '../components/Modal.js';
import { ThemePicker } from '../components/ThemePicker.js';
import { Toast } from '../components/Toast.js';
import { TurnPop } from '../components/TurnPop.js';
import { LastHandPop } from '../components/LastHandPop.js';
import { BELL_SOUND_LABEL, BELL_SOUNDS, bellOn, bellSound, ringBell, setBellOn, setBellSound } from '../bell.js';
import { useChooseKeys } from '../chooseKeys.js';
import { copyText } from '../clipboard.js';
import { absoluteUrl, fmt, fmtDuration, fmtMoney } from '../format.js';
import { Link } from '../router.js';
import { useNow, type RoomSocket } from '../ws.js';
import { Icon } from '../components/Icon.js';
import type { Ahead } from '../preActions.js';
import { WildSelect } from '../components/WildSelect.js';
import { useChipFlights, useDealFromDeck } from '../tableMotion.js';

/** The trainer's coach, in a chunk of its own that only a trainer table loads. */
const CoachPanel = lazy(() => import('../coach/CoachPanel.js'));

/**
 * How the table is laid out, decided once here and handed to CSS as
 * `data-layout` so the two can never disagree (docs/design.md §4):
 *
 * - `phone`: portrait, narrower than 900px. Seats in a horseshoe grid.
 * - `short`: a phone on its side or any window under 520px tall. The table on
 *   the left, your own seat and the action bar in a column on the right.
 * - `wide`: 900px and up. Seats on an ellipse round the felt.
 */
type TableLayout = 'phone' | 'short' | 'wide';

const LAYOUT_QUERIES: [TableLayout, string][] = [
  ['short', '(max-height: 519px) and (min-aspect-ratio: 1/1)'],
  ['wide', '(min-width: 900px)'],
];

function currentLayout(): TableLayout {
  for (const [layout, q] of LAYOUT_QUERIES) if (window.matchMedia(q).matches) return layout;
  return 'phone';
}

/** Wide enough for the hand log's rail beside the table (the rail's own CSS uses the same width). */
const RAIL_QUERY = '(min-width: 1200px)';
/**
 * Wide enough for the coach to take a rail of its own: the felt keeps at least
 * 724px, the least at which the board clears a 6-handed table's side seats.
 */
const COACH_RAIL_QUERY = '(min-width: 1024px)';

function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = (): void => setMatches(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

function useTableLayout(): TableLayout {
  const [layout, setLayout] = useState(currentLayout);
  useEffect(() => {
    const mqs = LAYOUT_QUERIES.map(([, q]) => window.matchMedia(q));
    const onChange = (): void => setLayout(currentLayout());
    for (const mq of mqs) mq.addEventListener('change', onChange);
    return () => { for (const mq of mqs) mq.removeEventListener('change', onChange); };
  }, []);
  return layout;
}

/** The size of an element, kept up to date. */
function useSize(): [(el: HTMLElement | null) => void, { width: number; height: number }] {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    if (!el) return;
    const measure = (): void => {
      const r = el.getBoundingClientRect();
      setSize((s) => (Math.abs(s.width - r.width) < 1 && Math.abs(s.height - r.height) < 1 ? s : { width: r.width, height: r.height }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, size];
}

/**
 * Which opponents sit up the left side, across the top and down the right, in
 * the phone's horseshoe. Clockwise from the player, who is at the bottom: the
 * first opponent is at the bottom of the left column.
 */
function horseshoe(m: number): { left: number; top: number; right: number } {
  if (m <= 2) return { left: 0, top: m, right: 0 };
  if (m <= 5) return { left: 1, top: m - 2, right: 1 };
  return { left: 2, top: m - 4, right: 2 };
}

/**
 * Where opponent k of m sits on the wide table's ellipse: evenly round it, with
 * the player's own place at the bottom counted as one of the positions.
 */
function ellipsePosition(k: number, m: number): CSSProperties {
  const angle = (90 + (360 * k) / (m + 1)) * (Math.PI / 180);
  return { '--cos': Math.cos(angle).toFixed(4), '--sin': Math.sin(angle).toFixed(4) } as CSSProperties;
}

/** Board card width: as big as the room allows, never smaller than a card can be read at. */
function boardCardWidth(layout: TableLayout, area: { width: number; height: number }, slots: number, opponents: number): number {
  if (!area.width || slots === 0) return layout === 'wide' ? 72 : 48;
  if (layout === 'wide') {
    // The biggest board that clears every seat on the upper half of the
    // ellipse. Mirrors the CSS: seats are --seat-w (168px) by about 2 ×
    // --seat-hh (104px), inset 8px; the board's bottom edge is at 48%.
    const { width: W, height: H } = area;
    const seatHalfW = 84;
    const seatHalfH = 52;
    const fits = (cw: number): boolean => {
      const boardHalfW = (slots * cw + (slots - 1) * 4) / 2;
      const boardTop = H * 0.48 - cw * 1.4;
      for (let k = 1; k <= opponents; k++) {
        const a = ((90 + (360 * k) / (opponents + 1)) * Math.PI) / 180;
        const cy = H / 2 + (H / 2 - seatHalfH - 8) * Math.sin(a);
        if (cy + seatHalfH < boardTop - 4) continue; // clear above the board
        const dx = Math.abs((W / 2 - seatHalfW - 8) * Math.cos(a));
        if (dx - seatHalfW - 8 < boardHalfW) return false;
      }
      return true;
    };
    let cw = Math.round(Math.min(120, H * 0.18, (W * 0.5) / slots));
    while (cw > 56 && !fits(cw)) cw -= 2;
    return cw;
  }
  const byWidth = (area.width - 16 - (slots - 1) * 4) / slots;
  // Two seats stacked in each side column take most of the height a phone has.
  const crowded = horseshoe(opponents).left >= 2;
  const byHeight = (area.height * (crowded ? 0.19 : 0.24)) / 1.4;
  return Math.round(Math.min(64, Math.max(48, Math.min(byWidth, byHeight))));
}

/**
 * The player's own cards: the loudest thing on the screen, as big as the seat
 * allows. Sized for the most cards this game can deal, so they do not shrink
 * street by street, and overlapped only when even the smallest readable size
 * will not fit side by side. Returns the width and the step from one card to the next.
 */
function ownCardSize(layout: TableLayout, width: number, count: number): { cw: number; step: number; beside: boolean } {
  const gap = 6;
  if (layout === 'wide') {
    const cw = count <= 3 ? 112 : count <= 5 ? 88 : 76;
    return { cw, step: cw + gap, beside: true };
  }
  const avail = Math.max(0, width - 24);
  if (count <= 2) {
    const cw = Math.round(Math.min(88, Math.max(72, (avail - 132 - gap * (count - 1)) / count)));
    return { cw, step: cw + gap, beside: true };
  }
  const max = count >= 4 ? 64 : 72;
  const fit = (avail - gap * (count - 1)) / count;
  if (fit >= 64) {
    const cw = Math.round(Math.min(max, fit));
    return { cw, step: cw + gap, beside: false };
  }
  return { cw: 64, step: Math.floor((avail - 64) / (count - 1)), beside: false };
}

/** The most cards a player holds in this game, face up and down together. */
function maxHoleCards(variantId: string | null | undefined): number {
  if (!variantId) return 2;
  try {
    return getVariant(variantId).streets.reduce((a, s) => a + (s.deal.holeDown ?? 0) + (s.deal.holeUp ?? 0), 0) || 2;
  } catch {
    return 2;
  }
}

/**
 * Whether this game deals some cards face up, as stud does. Only then is it
 * worth marking which of a player's own cards the table cannot see: in hold'em
 * or draw every one of them is hidden, and a mark on each says nothing.
 */
function dealsUpCards(variantId: string | null | undefined): boolean {
  if (!variantId) return false;
  try {
    return getVariant(variantId).streets.some((s) => (s.deal.holeUp ?? 0) > 0);
  } catch {
    return false;
  }
}

/** Blind Man's Bluff and the like: your own up cards are the ones you cannot see. */
function hidesOwnUpCards(variantId: string | null | undefined): boolean {
  if (!variantId) return false;
  try {
    return !!getVariant(variantId).ownUpCardsHidden;
  } catch {
    return false;
  }
}

/**
 * A player's cards in the order they were dealt. Down and up cards are kept
 * apart, so stud's seventh-street down card would otherwise sit beside the
 * first two; walking the streets puts each card back where it came.
 */
function dealOrder<T>(variantId: string | null | undefined, down: T[], up: T[]): { c: T; k: string; down: boolean }[] {
  const out: { c: T; k: string; down: boolean }[] = [];
  let d = 0;
  let u = 0;
  const take = (n: number, from: T[], at: number, tag: string): number => {
    const end = Math.min(from.length, at + n);
    for (let i = at; i < end; i++) out.push({ c: from[i]!, k: `${tag}${i}`, down: tag === 'd' });
    return end;
  };
  try {
    if (variantId) {
      for (const s of getVariant(variantId).streets) {
        d = take(s.deal.holeDown ?? 0, down, d, 'd');
        u = take(s.deal.holeUp ?? 0, up, u, 'u');
      }
    }
  } catch {
    // Unknown variant: fall through and show what's left, down then up.
  }
  take(Infinity, down, d, 'd');
  take(Infinity, up, u, 'u');
  return out;
}

/** The player's hand in words, and in a hi-lo game the low it makes, when it makes one. */
interface OwnLabel {
  high: string;
  low: string | null;
}

function ownHandLabel(hand: HandView | null, seat: number | null): OwnLabel | null {
  if (!hand || seat === null) return null;
  const p = hand.players[seat];
  if (!p || p.folded) return null;
  const hole = [...p.holeDown, ...p.holeUp].filter((c): c is string => c !== null);
  if (hole.length === 0) return null;
  // The game's own rules, so three-card hands rank as three-card hands. A game
  // that cannot rank yet (Omaha before the flop) throws, and shows nothing.
  try {
    const v = getVariant(hand.variantId);
    const isWild = wildTest(hand.wild);
    const low = v.split?.evaluateSecond(hole, hand.board, isWild);
    return { high: v.evaluate(hole, hand.board, isWild).label, low: low ? shortLow(low) : null };
  } catch {
    return null;
  }
}

export function Table({ room, socket }: { room: RoomView; socket: RoomSocket }): JSX.Element {
  const now = useNow(250) + socket.skew;
  const confirm = useConfirm();
  const layout = useTableLayout();
  const wide = layout === 'wide';
  const railed = useMedia(RAIL_QUERY);
  const coachRailFits = useMedia(COACH_RAIL_QUERY);
  const [coachSide, setCoachSide] = useState<HTMLDivElement | null>(null);
  const [coachOpen, setCoachOpen] = useState(false);
  const [tableAreaRef, area] = useSize();
  const [betSlot, setBetSlot] = useState<HTMLDivElement | null>(null);
  const [noteSlot, setNoteSlot] = useState<HTMLDivElement | null>(null);
  const table = room.table;
  const hand = table.hand;
  const me = room.me;
  const mySeat = me?.seat ?? null;
  const [menuOpen, setMenuOpen] = useState(false);
  const [fillOpen, setFillOpen] = useState(false);
  const [botsOpen, setBotsOpen] = useState(false);
  // The bot fill and the list of bots fold back up each time the menu closes.
  useEffect(() => { if (!menuOpen) { setFillOpen(false); setBotsOpen(false); } }, [menuOpen]);
  const [confirmFold, setConfirmFold] = useState(() => {
    try { return localStorage.getItem('calliope.confirmFold') === '1'; } catch { return false; }
  });
  // The hand log on the right, which a wide screen can fold away for a bigger table.
  const [logOpen, setLogOpen] = useState(() => {
    try { return localStorage.getItem('calliope.log') !== '0'; } catch { return true; }
  });
  const toggleLog = (open: boolean): void => {
    setLogOpen(open);
    try { localStorage.setItem('calliope.log', open ? '1' : '0'); } catch { /* ignore */ }
  };
  const [bell, setBell] = useState(bellOn);
  const [sound, setSound] = useState(bellSound);
  const [announce, setAnnounce] = useState('');
  const [levelUp, setLevelUp] = useState<string | null>(null);
  const [turnPop, setTurnPop] = useState(false);
  const [lastHandPop, setLastHandPop] = useState(false);
  const seenPhase = useRef(room.phase);
  const [selected, setSelected] = useState<string[]>([]);
  // What the dealer will call wild with the game, starting from the table's setting.
  const [pickWild, setPickWild] = useState<Wild>(() => room.settings.wild ?? { kind: 'none' });
  const [copyNote, setCopyNote] = useState<string | null>(null);
  const seenLevel = useRef(room.level.index);
  const screenRef = useRef<HTMLDivElement>(null);
  const wasMyTurn = useRef(false);

  const legal = useMemo(() => {
    if (mySeat === null || !hand || hand.stage !== 'betting' || hand.round.actor !== mySeat) return null;
    try {
      return betInputFromView(table, mySeat)?.legal ?? null;
    } catch {
      return null;
    }
  }, [table, hand, mySeat]);

  // In dealer's choice the hand exists before anyone has picked a game, and
  // variantId is empty until they do. Asking the engine for '' throws.
  const variant = hand && hand.variantId ? getVariant(hand.variantId) : null;
  // Between hands the table still shows the game it is set to, so the board
  // keeps its slots (or has none, for stud and draw) and nothing moves.
  const mode = room.settings.variantMode;
  const rotation = rotationStatus(room.table);
  const tableVariant = variant ?? (mode.kind === 'locked' ? getVariant(mode.variantId) : rotation ? getVariant(rotation.game.variantId) : null);
  // What the bet slip needs beyond the legal range: the bet it raises over and the player's own chips.
  const betSpot = useMemo(() => {
    if (!legal || !hand || !variant || mySeat === null) return null;
    return spotFrom(legal, {
      currentBet: hand.round.currentBet,
      streetBet: hand.players[mySeat]?.streetBet ?? 0,
      stack: table.seats[mySeat]?.stack ?? 0,
      betting: hand.betting,
      family: variant.family,
      forcedBets: variant.forcedBets,
      streetIndex: hand.streetIndex,
    });
  }, [legal, hand, variant, mySeat, table]);
  const boardSlots = tableVariant ? tableVariant.streets.reduce((a, s) => a + (s.deal.community ?? 0), 0) : 5;
  const drawSpec = variant && hand?.stage === 'discarding' ? variant.streets[hand.streetIndex]?.draw ?? null : null;
  const myDraw = drawSpec && hand?.round.actor === mySeat && mySeat !== null ? drawSpec : null;
  const actorSeat = hand?.stage === 'betting' || hand?.stage === 'discarding'
    ? hand.round.actor
    : hand?.stage === 'choosing' ? hand.chooser : null;
  const actorName = actorSeat !== null && actorSeat !== undefined ? table.seats[actorSeat]?.name ?? null : null;
  const myTurn = mySeat !== null && actorSeat === mySeat;
  useChooseKeys(myTurn && hand?.stage === 'choosing');
  // Someone else is betting and you are still in with chips behind: you may choose ahead.
  const turnKey = hand ? `${hand.number}:${hand.streetIndex}` : '';
  const mine = mySeat !== null && hand ? hand.players[mySeat] : null;
  const ahead: Ahead | null =
    hand?.stage === 'betting' && mine && !mine.folded && !mine.allIn && !myTurn && hand.round.actor !== null
      ? {
        key: turnKey,
        toCall: Math.max(0, hand.round.currentBet - mine.streetBet),
        raiseKind: hand.round.currentBet === 0 ? 'bet' : 'raise',
        canRaise: (table.seats[mySeat!]?.stack ?? 0) > hand.round.currentBet - mine.streetBet,
      }
      : null;
  // What the turn is actually asking for, so the popup is worth more than a nudge.
  const turnHint = hand?.stage === 'choosing'
    ? 'pick the game'
    : myDraw
      ? myDraw.replace ? 'pick cards to swap' : myDraw.max === 1 ? 'throw one away' : 'the discard'
      : legal
        ? legal.canCheck
          // The big blind can check and *raise*, not bet, so ask the engine
          // rather than guessing: the hint has to match the button beneath it.
          ? legal.raise ? `check or ${legal.raise.kind}` : 'check'
          : `${fmt(legal.callAmount)} to call`
        : null;
  const timerFraction = room.deadline ? Math.max(0, (room.deadline - now) / (room.settings.actionSeconds * 1000)) : null;
  const settled = hand?.stage === 'settled';
  const winners = new Set(settled ? hand!.results!.winners : []);
  const winAmounts: Record<number, number> = {};
  if (settled) for (const pot of hand!.results!.pots) for (const [s, a] of Object.entries(pot.payouts)) winAmounts[Number(s)] = (winAmounts[Number(s)] ?? 0) + a;

  const potsWon = useMemo(
    () => (settled ? liveResults(hand!.results!, (s) => hand!.players[s]?.name ?? table.seats[s]?.name ?? '?') : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settled, hand?.number],
  );
  const words = winWords(potsWon);
  const splitLine = splitSummary(potsWon);

  useDealFromDeck(screenRef, hand?.number ?? null);
  const flights = useChipFlights(screenRef, hand, winAmounts, room.settings.chips.denominations);

  // Screen reader announcements from the log.
  const lastLog = hand?.log[hand.log.length - 1]?.text ?? '';
  useEffect(() => {
    if (legal) setAnnounce('Your turn');
    else if (lastLog) setAnnounce(lastLog);
  }, [legal, lastLog]);

  /*
   * The table going into its last hand is announced once, on the change itself:
   * someone who reconnects partway through it gets the strip, not the plate.
   * After the log's announcement, so the same deal does not talk over it.
   */
  useEffect(() => {
    const was = seenPhase.current;
    seenPhase.current = room.phase;
    if (room.phase === 'final-hand' && was !== 'final-hand') {
      setLastHandPop(true);
      setAnnounce('Last hand');
    }
  }, [room.phase]);

  useEffect(() => {
    if (!lastHandPop) return;
    const hide = (): void => setLastHandPop(false);
    const timer = window.setTimeout(hide, 3000);
    window.addEventListener('pointerdown', hide, { passive: true });
    window.addEventListener('keydown', hide);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointerdown', hide);
      window.removeEventListener('keydown', hide);
    };
  }, [lastHandPop]);

  /*
   * The action reaching you is the one thing you may have looked away for, so
   * ring a bell and stamp "your turn" onto the table. Edge-triggered on the turn
   * itself: a redraw mid-turn must not ring again, and two turns in the same
   * hand must both ring. Acting takes the stamp down with it.
   */
  useEffect(() => {
    if (myTurn === wasMyTurn.current) return;
    wasMyTurn.current = myTurn;
    setTurnPop(myTurn);
    if (myTurn) ringBell();
  }, [myTurn]);

  /*
   * How long it hangs about. This is kept apart from the ring above so that the
   * timer is owned by the stamp being up rather than by the edge that raised it:
   * an effect that both rings once and times out cannot survive its own cleanup,
   * and would leave the stamp on the table for the rest of the hand in dev.
   * A tap or a keypress lifts it early, so somebody already watching gets the
   * board straight back. While the last-hand plate is up the stamp waits its
   * turn behind it, so the two never sit on the table at once.
   */
  useEffect(() => {
    if (!turnPop || lastHandPop) return;
    const hide = (): void => setTurnPop(false);
    const timer = window.setTimeout(hide, 1600);
    window.addEventListener('pointerdown', hide, { passive: true });
    window.addEventListener('keydown', hide);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointerdown', hide);
      window.removeEventListener('keydown', hide);
    };
  }, [turnPop, lastHandPop]);

  useEffect(() => {
    if (room.level.index <= seenLevel.current) {
      seenLevel.current = room.level.index;
      return;
    }
    seenLevel.current = room.level.index;
    setLevelUp(stakesLabel(room.level.stakes));
    const timer = window.setTimeout(() => setLevelUp(null), 9000);
    return () => window.clearTimeout(timer);
  }, [room.level.index, room.level.stakes]);

  useEffect(() => {
    setSelected([]);
  }, [hand?.number, hand?.streetIndex, hand?.stage, hand?.round.actor]);

  const showInvite = async (): Promise<void> => {
    await confirm({
      title: 'Invite someone',
      body: <Invite code={room.code} joinUrl={room.joinUrl} hasPassword={room.hasPassword} qrSize={200} />,
      confirmLabel: 'Done',
      hideCancel: true,
    });
  };

  // The game in hand, or the table's; in dealer's choice or a rotation, every game it may deal.
  const openGuide = useGameGuide();
  const guideGames = variantIdsOf(mode)
    .map((id) => ({ id, name: room.variants.find((v) => v.id === id)?.name ?? id }));
  const howToPlay = (): void => openGuide(guideGames, hand?.variantId || rotation?.game.variantId || guideGames[0]?.id, hand?.wild ?? room.settings.wild);

  /** The last settled hand, laid out to be read: the payout that went by too fast. */
  const reviewLastHand = (): void => {
    const last = room.lastHand;
    if (!last) return;
    const variantName = room.variants.find((v) => v.id === last.variantId)?.name ?? last.variantId;
    void confirm({
      title: `Hand ${last.number}`,
      body: <HandReview hand={last} variantName={variantName} />,
      confirmLabel: 'Done',
      hideCancel: true,
      wide: true,
    });
  };

  const copyLink = async (): Promise<void> => {
    const ok = await copyText(absoluteUrl(room.joinUrl));
    if (ok) {
      setCopyNote('Join link copied');
      setTimeout(() => setCopyNote(null), 2000);
    } else {
      void showInvite(); // clipboard is blocked, so show it to copy by hand
    }
  };

  const send = (a: Action): void => socket.send({ type: 'action', action: a });
  const toggleCard = (card: string): void => {
    if (!myDraw) return;
    setSelected((cur) => {
      if (cur.includes(card)) return cur.filter((c) => c !== card);
      if (cur.length >= myDraw.max) return myDraw.max === 1 ? [card] : cur;
      return [...cur, card];
    });
  };
  const chips = room.settings.chips;
  const rebuy = async (): Promise<void> => {
    const worth = chips.buyInValue > 0 ? ` That is ${fmtMoney(chips.buyInValue, chips.currency)} into the ledger.` : '';
    if (await confirm({
      title: `Re-buy ${fmt(chips.buyInChips)} chips?`,
      body: <p>You buy back in for another {fmt(chips.buyInChips)} chips.{worth}</p>,
      confirmLabel: 'Re-buy',
    })) socket.send({ type: 'rebuy' });
  };
  const isHost = !!me?.isHost;
  /** A solo or trainer table: one person and the bots, with nothing to share. */
  const practice = isPractice(room.mode);
  // At a trainer table 1024px wide or more, the opened coach takes the top of the rail beside the felt, never covering it.
  // The log itself shows only where the screen is wide enough for it.
  const coachInRail = room.mode === 'trainer' && coachRailFits && wide && coachOpen;
  const showLog = railed && logOpen;
  const railOpen = showLog || coachInRail;
  const n = table.seats.length;
  const viewer = mySeat ?? 0;
  const denoms = room.settings.chips.denominations;
  const clockLeft = room.clock.endsAt !== null ? room.clock.endsAt - now : room.clock.remainingMs;
  const level = room.level;
  const msToLevel = level.nextAt !== null ? level.nextAt - now : level.msUntilNext;

  // Everyone else at the table, clockwise from the player. Empty seats are not
  // drawn: the host adds bots from the menu, and a watcher takes the next seat
  // from their own panel, so an open chair is not worth the room on the felt.
  const opponents: number[] = [];
  for (let k = mySeat === null ? 0 : 1; k < n; k++) {
    const idx = (viewer + k) % n;
    if (table.seats[idx]) opponents.push(idx);
  }
  const m = opponents.length;
  const split = wide ? { left: 0, top: m, right: 0 } : horseshoe(m);
  const shoe = {
    // The left column is filled bottom to top, so it is listed top first.
    left: opponents.slice(0, split.left).reverse(),
    top: opponents.slice(split.left, split.left + split.top),
    right: opponents.slice(split.left + split.top),
  };
  const sides = split.left + split.right > 0;
  const boardCardW = boardCardWidth(layout, area, boardSlots, m);
  const seatCardW = wide ? 30 : 22;
  const seatEl = (idx: number): JSX.Element => {
    const seat = table.seats[idx]!;
    const member = room.members.find((mm) => mm.id === seat.playerId);
    return (
      <div key={idx} className="seat" data-seat={idx} style={wide ? ellipsePosition(opponents.indexOf(idx) + 1, m) : undefined}>
        <SeatCard
          seat={seat}
          player={hand?.players[idx] ?? null}
          isButton={!!hand && hand.button === idx}
          toAct={actorSeat === idx}
          timerFraction={actorSeat === idx ? timerFraction : null}
          connected={member?.connected ?? true}
          isWinner={winners.has(idx)}
          winAmount={winAmounts[idx] ?? 0}
          winWord={words[idx] ?? ''}
          handLabel={settled && hand!.results!.hands[idx] ? hand!.results!.hands[idx]!.label : null}
          denoms={denoms}
          cardWidth={seatCardW}
          isWild={wildTest(hand?.wild)}
        />
      </div>
    );
  };

  // The strip under the top bar carries whatever the table is waiting on, in
  // place of the notice bars that used to push the table down every hand.
  const seatedWithChips = table.seats.filter((st) => st && st.stack > 0 && !st.sittingOut).length;
  // Out of chips, the next thing to do is buy back in, so it goes where the
  // buttons are rather than in a corner of the seat.
  const canRebuyNow = !!me?.canRebuy && mySeat !== null && table.seats[mySeat]?.stack === 0 && !legal;
  // A practice table deals only while its owner is in (the server holds the next hand).
  const ownerWaitedOn = practice && mySeat !== null && (!!table.seats[mySeat]?.sittingOut || table.seats[mySeat]?.stack === 0);
  // More players than any of the table's games seats: nothing is dealt until that changes.
  const blocked = room.phase === 'playing' && !hand ? seatBlock(table) : null;
  const canDeal = isHost && room.phase === 'playing' && !hand && !room.settings.autoDeal && seatedWithChips >= 2 && !blocked;
  // Bots do not sit out on their own, so the host can send the last ones seated away.
  const spareBots = blocked && isHost
    ? table.seats.filter((st) => st && st.kind === 'bot' && st.stack > 0 && !st.sittingOut).slice(-blocked.over).map((st) => st!.playerId)
    : [];
  /** Send one bot away, for good, in the middle of a hand if need be. */
  const removeBot = async (bot: { playerId: string; name: string }): Promise<void> => {
    const others = table.seats.filter((st) => st && st.playerId !== bot.playerId && st.stack > 0).length;
    if (await confirm({
      title: `Remove ${bot.name}?`,
      body: (
        <p>
          Their chips come off the table and the seat opens up.
          {hand && !settled ? ' If they are in the hand, they fold, and what they have bet stays in the pot.' : ''}
          {others < 2 ? ' With nobody left to play against, the session can end.' : ''}
        </p>
      ),
      confirmLabel: 'Remove',
      tone: 'danger',
    })) socket.send({ type: 'host', command: { kind: 'remove-player', playerId: bot.playerId } });
  };
  // A public table the server will close soon says so, well before it happens.
  const closesIn = room.serverLimit ? room.serverLimit.expiresAt - now : null;
  const closingSoon = closesIn !== null && closesIn <= SERVER_LIMIT_WARNING_MINUTES * 60_000;
  // Triple draw says which of its three draws this is.
  const drawStreets = variant ? variant.streets.flatMap((st, i) => (st.draw ? [i] : [])) : [];
  const drawName = drawStreets.length > 1 && hand
    ? `draw ${drawStreets.indexOf(hand.streetIndex) + 1} of ${drawStreets.length}`
    : 'the draw';
  const stripNote = hand?.stage === 'discarding'
    ? (drawSpec?.replace ? drawName : 'everyone throws one away')
    : levelUp
      ? `stakes are up: ${levelUp}`
      : room.phase === 'final-hand'
        ? 'last hand'
        : closingSoon
          ? `the server closes this table in ${fmtDuration(Math.max(0, closesIn!))}`
        : room.phase === 'paused'
          ? isHost ? 'paused. resume from the menu' : 'paused, and so is the clock'
          : room.phase === 'playing' && !hand
            ? seatedWithChips < 2
              ? 'waiting for a second player'
              : blocked
                ? 'too many players for the game'
              : ownerWaitedOn
                ? table.seats[mySeat!]?.sittingOut ? 'dealing waits until you sit back in' : 'dealing waits for your re-buy'
              : room.settings.autoDeal
                ? 'shuffling'
                : isHost ? 'deal when you are ready' : 'waiting for the host to deal'
            : null;
  const stripAlert = !!levelUp || room.phase === 'final-hand' || closingSoon || !!blocked;

  const lastSplit = room.lastHand ? splitSummary(summaryResults(room.lastHand)) : null;
  const resultLine = settled
    ? splitLine ?? hand!.log.filter((l) => l.kind === 'result').map((l) => l.text).join(' · ')
    : null;
  // After a showdown, the cards that won the main pot are laid out in the middle
  // of the table. A pot nobody contested has no hand to show.
  const winIsWild = wildTest(hand?.wild);
  const rows = settled ? winningRows(hand!.results!, potsWon[0], winIsWild) : [];
  // Two rows on a phone are drawn small, to clear the player's own seat.
  const winningCardW = rows.length > 1 && !wide ? seatCardW : Math.max(seatCardW, Math.round(boardCardW * 0.5));

  return (
    <div className="table-screen" data-layout={layout} ref={screenRef}>
      <header className="table-top">
        <Link to="/" className="brand">Calliope</Link>
        {practice ? (
          // A practice table is nobody else's to join, so its code is not a link to hand out.
          <span className="room-code smallcaps">{room.mode === 'trainer' ? 'trainer' : 'solo'}</span>
        ) : (
          <button
            className="room-code smallcaps room-code-button hit"
            onClick={() => void copyLink()}
            title="Copy the join link"
            aria-label={`Room ${room.code}. Copy the join link.`}
          >
            {room.code}
          </button>
        )}
        {room.handsLimit !== null && (
          // A session of so many hands counts them where a timed one shows its clock.
          <span
            className={`clock ${room.phase === 'final-hand' ? 'final' : ''}`}
            title="Hands in this session"
            data-hands={`${room.handsPlayed}/${room.handsLimit}`}
          >
            {room.phase === 'final-hand' ? 'last hand' : `hand ${Math.max(1, room.handsPlayed)} of ${room.handsLimit}`}
          </span>
        )}
        {clockLeft !== null && (
          <span
            className={`clock ${room.phase === 'final-hand' ? 'final' : ''}`}
            title={room.clock.running ? 'Time left' : 'Paused'}
            style={room.clock.running ? undefined : { opacity: 0.6 }}
          >
            {room.phase === 'final-hand' ? 'last hand' : fmtDuration(clockLeft)}
          </span>
        )}
        {level.rising && (
          <span className={`level-chip ${msToLevel !== null && msToLevel <= 60_000 ? 'due' : ''}`} title="Stakes are rising">
            <span className="label">lvl {level.index + 1}</span>
            <span className="stake">{stakesLabel(level.stakes)}</span>
            {level.next && (
              <span className="until">
                {msToLevel !== null
                  ? `up in ${fmtDuration(Math.max(0, msToLevel))}`
                  : level.handsUntilNext !== null
                    ? `up in ${level.handsUntilNext} ${level.handsUntilNext === 1 ? 'hand' : 'hands'}`
                    : ''}
              </span>
            )}
          </span>
        )}
        <span className="grow" />
        <span className="micro hand-count">hand {room.handCount + (hand ? 1 : 0)}</span>
        <div className="menu-wrap">
          <button className="btn btn-quiet btn-small" onClick={() => setMenuOpen((o) => !o)} aria-expanded={menuOpen} aria-haspopup="menu">
            <span className="topbar-name">{me?.name ?? 'menu'}</span>
            <Icon name="chevron-down" />
          </button>
          {menuOpen && (
            <div className="menu" role="menu" onClick={() => setMenuOpen(false)}>
              {me && mySeat !== null && (
                <button className="btn" onClick={() => socket.send({ type: 'sit-out', out: !table.seats[mySeat]?.sittingOut })}>
                  {table.seats[mySeat]?.sittingOut ? 'Deal me back in' : 'Sit out a while'}
                </button>
              )}
              {me && mySeat !== null && (
                <button
                  className="btn"
                  onClick={() => void (async () => {
                    const capped = room.settings.rebuys.maxCount !== null;
                    if (await confirm({
                      title: 'Stand up?',
                      body: (
                        <p>
                          Your {fmt(table.seats[mySeat]?.stack ?? 0)} chips come off the table and the seat opens up.
                          {capped ? ' Sitting back down later spends one of your re-buys.' : ' You can sit back down later.'}
                        </p>
                      ),
                      confirmLabel: 'Stand up',
                      tone: 'danger',
                    })) socket.send({ type: 'stand' });
                  })()}
                >
                  Stand up
                </button>
              )}
              {room.lastHand && (
                <button className="btn" onClick={reviewLastHand}>Review the last hand</button>
              )}
              <button className="btn" onClick={howToPlay}>How to play</button>
              {me?.canRebuy && (
                <button className="btn" onClick={() => void rebuy()}>
                  Re-buy {fmt(room.settings.chips.buyInChips)} chips
                </button>
              )}
              {/*
                * Toggles stay put: closing the menu on this click would unmount
                * the label before the browser gets to activate the checkbox
                * inside it, and the tick would never move.
                */}
              <div className="menu-checks" onClick={(e) => e.stopPropagation()}>
                <label className="check">
                  <input type="checkbox" checked={confirmFold} onChange={(e) => { setConfirmFold(e.target.checked); try { localStorage.setItem('calliope.confirmFold', e.target.checked ? '1' : '0'); } catch { /* ignore */ } }} />
                  Confirm folds
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={bell}
                    onChange={(e) => {
                      setBell(e.target.checked);
                      setBellOn(e.target.checked);
                      if (e.target.checked) ringBell(); // so you hear what you just chose
                    }}
                  />
                  Turn bell
                </label>
                {bell && (
                  <div className="bell-sounds" role="radiogroup" aria-label="Bell sound">
                    {BELL_SOUNDS.map((s) => (
                      <label key={s} className="check">
                        <input
                          type="radio"
                          name="bell-sound"
                          checked={sound === s}
                          onChange={() => {
                            setSound(s);
                            setBellSound(s);
                            ringBell(s); // so you hear what you just chose
                          }}
                        />
                        {BELL_SOUND_LABEL[s]}
                      </label>
                    ))}
                  </div>
                )}
              </div>
              {isHost && (
                <>
                  <div className="menu-head label">host</div>
                  {room.phase === 'playing' ? (
                    <button className="btn" onClick={() => socket.send({ type: 'host', command: { kind: 'pause' } })}>Pause after this hand</button>
                  ) : room.phase === 'paused' ? (
                    <button className="btn" onClick={() => socket.send({ type: 'host', command: { kind: 'start' } })}>Resume dealing</button>
                  ) : null}
                  {!room.settings.autoDeal && room.phase === 'playing' && !hand && (
                    <button className="btn" onClick={() => socket.send({ type: 'host', command: { kind: 'deal' } })}>Deal the next hand</button>
                  )}
                  {room.settings.end.kind === 'hands' ? (
                    room.settings.end.hands + 10 <= MAX_HANDS_LIMIT && (
                      <button className="btn" onClick={() => socket.send({ type: 'host', command: { kind: 'extend', hands: 10 } })}>Add 10 hands</button>
                    )
                  ) : (
                    <button className="btn" onClick={() => socket.send({ type: 'host', command: { kind: 'extend', minutes: 15 } })}>Add 15 minutes</button>
                  )}
                  {table.seats.some((s) => s === null) && (
                    // Folded to one line until asked for, so the menu stays short enough
                    // on a phone not to cover the action bar. The slider needs clicks of
                    // its own, so the menu closes only on "Add".
                    <div onClick={(e) => e.stopPropagation()}>
                      {fillOpen ? (
                        <FillBots
                          open={table.seats.filter((s) => s === null).length}
                          onFill={(count) => { socket.send({ type: 'host', command: { kind: 'fill-bots', count } }); setMenuOpen(false); }}
                        />
                      ) : (
                        <button className="btn" onClick={() => setFillOpen(true)}>Fill seats with bots</button>
                      )}
                    </div>
                  )}
                  {table.seats.some((s) => s?.kind === 'bot') && (botsOpen ? (
                    // Choosing one closes the menu, and the dialog asks before it goes.
                    <div className="menu-bots" role="group" aria-label="Remove a bot">
                      <div className="label">remove which bot?</div>
                      {table.seats.flatMap((s) => (s?.kind === 'bot' ? [s] : [])).map((s, i) => (
                        // The line that opened the list is gone, so the keyboard or controller goes on from the first bot.
                        <button key={s.playerId} className="btn" autoFocus={i === 0} onClick={() => void removeBot(s)}>{s.name}</button>
                      ))}
                    </div>
                  ) : (
                    <button className="btn" onClick={(e) => { e.stopPropagation(); setBotsOpen(true); }}>Remove a bot</button>
                  ))}
                  <button
                    className="btn"
                    onClick={() => void (async () => {
                      if (await confirm({
                        title: 'End the session?',
                        body: (
                          <p>
                            {hand ? 'The hand in progress finishes first, then the' : 'The'} results are worked out and the
                            table closes. Nobody can play another hand afterwards.
                          </p>
                        ),
                        confirmLabel: 'End the session',
                        tone: 'danger',
                      })) socket.send({ type: 'host', command: { kind: 'end-night' } });
                    })()}
                  >
                    End the session
                  </button>
                </>
              )}
              <div className="menu-head label">look</div>
              <div onClick={(e) => e.stopPropagation()}>
                <ThemePicker compact />
              </div>
              {!practice && <button className="btn" onClick={() => void showInvite()}>Invite someone</button>}
              <Link to="/me" className="btn">My profile</Link>
            </div>
          )}
        </div>
      </header>

      <div className={`table-layout ${railed || coachInRail ? 'railed' : ''} ${railOpen ? '' : 'log-closed'}`}>
        <div className="table-column">
          {/* The strip heads the table's own column, so the game's name sits over the table's middle. */}
          <div className="table-head">
            {/* The strip's own row: the coach's line may sit under it in the head,
                and the log's button belongs beside the strip, never across the two. */}
            <div className="strip-row">
              <GameStrip room={room} note={stripNote} alert={stripAlert} onHelp={howToPlay} />
              {!logOpen && (
                <button type="button" className="btn btn-quiet btn-small log-open" onClick={() => toggleLog(true)} aria-label="Show the hand log" title="Show the hand log">
                  <Icon name="chevron-left" /> log
                </button>
              )}
            </div>
            {room.mode === 'trainer' && (
              // The placeholder holds the coach's line, so the table does not move when it arrives.
              <Suspense fallback={<div className="coach"><div className="coach-line" /></div>}>
                <CoachPanel room={room} rail={coachRailFits && wide} side={coachInRail ? coachSide : null} onOpenChange={setCoachOpen} />
              </Suspense>
            )}
          </div>
          <div className={`table-main ${layout === 'short' ? 'side-by-side' : ''}`}>
            <div
              className={`table-area ${sides ? 'has-sides' : ''}`}
              ref={tableAreaRef}
              style={{ '--board-card': `${boardCardW}px`, '--seat-card': `${seatCardW}px` } as CSSProperties}
            >
              <div className="table-surface" aria-hidden="true" />
              <div className="seats seats-top">{shoe.top.map(seatEl)}</div>
              <Board hand={hand} slots={boardSlots} cardWidth={boardCardW} />
              <div className="seats seats-left">{shoe.left.map(seatEl)}</div>
              <div className="middle">
                <Pot hand={hand} denoms={denoms} />
                <SharedCard hand={hand} slots={boardSlots} cardWidth={seatCardW + 4} />
                <div className="stage">
                  {resultLine && (
                    // The result is the hand's last word, and a tap on it opens the whole hand.
                    <button type="button" className={`result-review ${rows.length > 0 ? 'has-hand' : ''} ${rows.length > 1 ? 'two-hands' : ''}`} onClick={reviewLastHand} disabled={!room.lastHand} title="Review this hand">
                      {rows.map((row) => (
                        <Fragment key={row.side ?? 'all'}>
                        {row.side && <span className="result-side" aria-hidden="true"><span className="smallcaps">{row.side}</span> · {row.names}</span>}
                        <span className="result-hand" aria-hidden="true">
                          {row.cards.map((c) => (
                            <span key={c} className="up-slot">
                              <Card card={c} width={winningCardW} mode="tile" wild={!!winIsWild?.(c)} />
                            </span>
                          ))}
                        </span>
                        </Fragment>
                      ))}
                      <span className="result-line">{resultLine}</span>
                    </button>
                  )}
                  {blocked && <p className="result-line seat-block" role="status">{blocked.message}.</p>}
                  {turnPop && !lastHandPop && <TurnPop hint={turnHint} />}
                </div>
              </div>
              <div className="seats seats-right">{shoe.right.map(seatEl)}</div>
              <div className="bet-slot" ref={setBetSlot} />
              {lastHandPop && <LastHandPop />}
              {hand?.stage === 'choosing' && (
                <div className="choose-panel">
                  <div className="choose-head">
                    <div className="label">{hand.chooser === mySeat ? 'your deal. pick the game' : `${actorName ?? 'the dealer'} is choosing the game`}</div>
                    {hand.chooser === mySeat && (
                      <button type="button" className="btn btn-quiet btn-small" onClick={howToPlay}>How to play these</button>
                    )}
                  </div>
                  {hand.chooser === mySeat && (
                    <label className="field">
                      <span className="label">wild cards</span>
                      <WildSelect value={pickWild} onChange={setPickWild} />
                    </label>
                  )}
                  {hand.chooser === mySeat && (
                    <div className="choose-games">
                    {(mode.kind === 'dealers-choice' ? mode.allowed : chooseInputFromView(table, mySeat!)?.allowed ?? []).map((id) => {
                      const v = room.variants.find((x) => x.id === id);
                      const seated = hand.players.filter(Boolean).length;
                      const tooMany = !!v && !gameFits(id, seated);
                      return (
                        <button
                          key={id}
                          className="btn choose-game"
                          disabled={tooMany}
                          title={tooMany ? `${v?.name} seats at most ${v?.players.max}` : v?.description}
                          onClick={() => socket.send({ type: 'choose-variant', variantId: id, wild: pickWild })}
                        >
                          <span className="choose-name">{v?.name ?? id}</span>
                          <span className="micro">
                            {tooMany ? `needs ${v?.players.max} or fewer` : v?.description}
                          </span>
                        </button>
                      );
                    })}
                    </div>
                  )}
                </div>
              )}
            </div>

            <OwnSeat room={room} socket={socket} layout={layout} maxCards={maxHoleCards(tableVariant?.id)} mySeat={mySeat} toAct={myTurn} winAmount={mySeat !== null ? winAmounts[mySeat] ?? 0 : 0} winWord={mySeat !== null ? words[mySeat] ?? '' : ''} timerFraction={actorSeat === mySeat ? timerFraction : null} selectable={!!myDraw} selected={selected} onToggleCard={toggleCard} noteRef={setNoteSlot} />

            {mySeat !== null && (myDraw ? (
              <DrawBar
                spec={myDraw}
                selected={selected}
                onClear={() => setSelected([])}
                onConfirm={(cards) => socket.send({ type: 'discard', cards })}
              />
            ) : (
              <ActionBar
                legal={legal}
                waitingFor={legal ? null : actorName}
                ahead={ahead}
                turnKey={turnKey}
                onAction={send}
                confirmFold={confirmFold}
                spot={betSpot}
                panelHost={betSlot}
                footed={layout === 'phone'}
                noteHost={noteSlot}
                primary={
                  canRebuyNow
                    ? { label: `Re-buy ${fmt(chips.buyInChips)} chips`, onClick: () => void rebuy() }
                    : spareBots.length > 0
                      ? {
                        label: spareBots.length === 1 ? 'Send a bot away' : `Send ${spareBots.length} bots away`,
                        onClick: () => { for (const playerId of spareBots) socket.send({ type: 'host', command: { kind: 'remove-player', playerId } }); },
                      }
                    : canDeal
                      ? { label: 'Deal the next hand', onClick: () => socket.send({ type: 'host', command: { kind: 'deal' } }) }
                      : null
                }
              />
            ))}
          </div>
        </div>

        {railOpen && (
          <aside className="hand-rail">
            <div className="rail-head">
              <span className="label">{showLog ? 'this hand' : 'coach'}</span>
              {showLog && (
                <button type="button" className="btn btn-quiet btn-small" onClick={() => toggleLog(false)} aria-label="Hide the hand log" title="Hide the hand log">
                  <Icon name="chevron-right" />
                </button>
              )}
            </div>
            <div className="rail-body">
              {coachInRail && <div className="coach-side" ref={setCoachSide} />}
              {showLog && (<>
              {hand ? (
                <div>
                  <div className="italic">{variant?.name}</div>
                  {hand.log.slice(-14).map((l, i) => (
                    <div key={i} className={`log-line ${l.kind === 'result' ? 'result' : ''}`}>{l.text}</div>
                  ))}
                </div>
              ) : (
                <div className="muted">Between hands.</div>
              )}
              {room.lastHand && room.lastHand.number !== hand?.number && (
                <>
                  <div className="row row-between">
                    <div className="label">last hand</div>
                    <button className="btn btn-quiet btn-small" onClick={reviewLastHand}>review</button>
                  </div>
                  {lastSplit ? <div className="log-line result">{lastSplit}</div> : room.lastHand.winners.map((w) => (
                    <div key={w.seat} className="log-line result">
                      {room.lastHand!.players.find((p) => p.seat === w.seat)?.name} won {fmt(w.amount)}{w.handLabel ? ` with ${labelInSentence(w.handLabel)}` : ''}
                    </div>
                  ))}
                </>
              )}
              </>)}
            </div>
          </aside>
        )}
      </div>

      {flights}
      <div className="sr-only" aria-live="polite">{announce}</div>
      <Toast text={copyNote ?? socket.error?.message ?? (socket.status !== 'open' ? 'Reconnecting…' : null)} />
    </div>
  );
}

function OwnSeat({ room, socket, layout, maxCards, mySeat, toAct, winAmount, winWord, timerFraction, selectable, selected, onToggleCard, noteRef }: {
  room: RoomView;
  socket: RoomSocket;
  layout: TableLayout;
  /** The most cards this game deals a player, which is what the seat is sized for. */
  maxCards: number;
  mySeat: number | null;
  toAct: boolean;
  winAmount: number;
  /** In a split pot, what it was won with. */
  winWord: WinWord;
  timerFraction: number | null;
  selectable: boolean;
  selected: string[];
  onToggleCard: (card: string) => void;
  /** Receives the slot on the seat's top rule where the action bar says whose turn it is. */
  noteRef?: (el: HTMLDivElement | null) => void;
}): JSX.Element {
  const table = room.table;
  const hand = table.hand;
  const me = room.me;
  const art = useActiveDeck();
  const [seatRef, box] = useSize();
  // Ranking a hand with wild cards in it both ways is slow, and the table draws
  // several times a second, so it is worked out only when the cards change.
  const mine = mySeat === null ? null : hand?.players[mySeat] ?? null;
  const cardsKey = mine && !mine.folded ? [...mine.holeDown, '/', ...mine.holeUp, '/', ...hand!.board].join(' ') : '';
  const liveLabel = useMemo(
    () => ownHandLabel(hand, mySeat),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hand?.variantId, JSON.stringify(hand?.wild), cardsKey, mySeat],
  );
  if (mySeat === null) {
    const open = table.seats.findIndex((s) => s === null);
    return (
      <div className="own-seat watching">
        <div className="who">
          <div className="name">{me?.name ?? 'Watching'}</div>
          <div className="muted">You're watching.</div>
        </div>
        {me && open !== -1 && room.phase !== 'ended' && (
          <button className="btn btn-ink" onClick={() => socket.send({ type: 'sit', seat: open })}>Take a seat</button>
        )}
      </div>
    );
  }
  const seat = table.seats[mySeat]!;
  const p = hand?.players[mySeat] ?? null;
  const cards = p && !p.folded ? dealOrder(hand?.variantId, p.holeDown, p.holeUp) : [];
  const markDown = !!p && !p.revealed && dealsUpCards(hand?.variantId);
  // In Blind Man's Bluff your own card is face down to you and up to everyone else.
  const blind = !!p && hidesOwnUpCards(hand?.variantId);
  const isWild = wildTest(hand?.wild);
  const drewNote = p && p.drew > 0 ? `drew ${p.drew}` : null;
  const shown = hand?.stage === 'settled' ? hand.results?.hands[mySeat] : undefined;
  const shownLow = hand?.results?.seconds?.[mySeat];
  const label: OwnLabel | null = shown ? { high: shown.label, low: shownLow ? shortLow(shownLow) : null } : liveLabel;
  const { cw, step, beside } = ownCardSize(layout, box.width, Math.max(maxCards, cards.length));
  const cardH = Math.round(cw * (art?.meta.geometry.aspect ?? 7 / 5));
  const status = p?.folded
    ? 'Folded'
    : seat.sittingOut && !p
      ? 'Sitting out'
      : label?.high ?? (blind && !p!.revealed ? 'Everyone sees your card but you' : seat.stack === 0 ? 'Out of chips' : '');
  return (
    <div
      ref={seatRef}
      className={`own-seat ${toAct ? 'to-act' : ''} ${beside ? 'beside' : 'above'}`}
      data-seat={mySeat}
      data-max-cards={Math.max(maxCards, cards.length)}
      style={{ '--own-card-h': `${cardH}px` } as CSSProperties}
    >
      <div className="own-note" ref={noteRef} />
      <div className="who">
        <div className="name">
          <span className="who-name">{seat.name}</span>
          {hand && hand.button === mySeat && <span className="dealer-button" title="Dealer">D</span>}
          {p?.allIn && <span className="allin">all in</span>}
        </div>
        {toAct && timerFraction !== null && (
          <div className="timer" aria-hidden="true">
            <i style={{ width: `${Math.max(0, Math.min(100, timerFraction * 100))}%` }} />
          </div>
        )}
        <div className="own-stack num">
          {fmt(seat.stack)}
          {winAmount > 0 && <span className="win-delta"> +{fmt(winAmount)}{winWord && ` ${winWord}`}</span>}
          {p && p.streetBet > 0 && <span className="micro bet"> · bet {fmt(p.streetBet)}</span>}
        </div>
        <div className={`hand-label ${label?.low && status === label.high ? 'with-low' : ''}`}>
          {label?.low && status === label.high ? <><span className="high">{status}</span><span className="low"> · {label.low}</span></> : status}
          {drewNote && <span className="micro"> · {drewNote}</span>}
        </div>
      </div>
      <div className={`cards ${selectable ? 'selectable' : ''} ${step < cw ? 'overlapped' : ''}`}>
        {cards.map(({ c, k, down }, i) => (
          <button
            // A blind card shown at the end is a new card to draw: it turns over.
            key={`${hand?.number ?? 0}-${k}${blind && !down && c ? '-shown' : ''}`}
            type="button"
            disabled={!selectable || !c}
            className={`card-pick ${c && selected.includes(c) ? 'tossed' : ''}`}
            aria-pressed={!!c && selected.includes(c)}
            style={i > 0 ? { marginLeft: step - cw } : undefined}
            onClick={() => c && onToggleCard(c)}
          >
            <Card
              card={c}
              width={cw}
              delay={i * 60}
              wild={!!c && !!isWild?.(c)}
              className={blind && !down && c ? 'flip-in' : ''}
              title={blind && !down && !c ? 'Your card, which everyone else can see' : undefined}
            />
            {blind && !down && !c && (
              <span className="down-mark" style={{ animationDelay: `${i * 60}ms` }}>
                <Icon name="eye" />
                <span className="smallcaps">they see it</span>
              </span>
            )}
            {markDown && down && (
              <span className="down-mark" style={{ animationDelay: `${i * 60}ms` }}>
                <Icon name="eye-off" />
                <span className="smallcaps">hidden</span>
              </span>
            )}
            {selectable && <span className="toss-mark" aria-hidden="true">throw</span>}
            {selectable && <kbd className="card-key" aria-hidden="true">{i + 1}</kbd>}
          </button>
        ))}
      </div>
    </div>
  );
}
