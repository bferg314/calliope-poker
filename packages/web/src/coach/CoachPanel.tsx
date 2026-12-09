/**
 * The trainer's coach panel (docs/design.md, "The coach"). One line under the
 * game strip, always there at a trainer table, with what sharp would do at
 * your turn; opened, it says why: your equity against the ranges it reads,
 * the price, and after each hand the spots where you and sharp differed.
 *
 * Loaded on its own, only at trainer tables, and it asks a Web Worker for
 * advice so sharp's simulation never runs on the page's own thread.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { betInputFromView, type HandLogEntry } from '@calliope/engine';
import type { Advice } from '@calliope/bots/coach';
import type { RoomView } from '@calliope/shared';
import { Icon } from '../components/Icon.js';
import { reviewHand, type Review, type Snapshot } from './review.js';
import type { CoachReply, CoachRequest } from './coach.worker.js';

const STORE = 'calliope.coach';
const pct = (x: number): string => `${Math.round(x * 100)}%`;
const fmt = (n: number): string => n.toLocaleString('en-US');

/** Open unless folded on this device before; a phone starts folded, since the table needs the room. */
function startsOpen(): boolean {
  try {
    const saved = localStorage.getItem(STORE);
    if (saved !== null) return saved === '1';
  } catch { /* ignore */ }
  return !window.matchMedia('(max-width: 899px)').matches;
}

/**
 * `side` is the top of the rail beside the felt, from 1024px wide: the opened
 * coach goes there, so it never covers a seat, the board or the pot. Narrower,
 * it drops over the top of the felt under its line.
 * `rail` says the table has the rail; until its slot is there the body waits,
 * rather than flash over the felt. `onOpenChange` tells the table, which makes
 * room for it in the rail.
 */
export default function CoachPanel({ room, rail = false, side = null, onOpenChange }: { room: RoomView; rail?: boolean; side?: HTMLElement | null; onOpenChange?: (open: boolean) => void }): JSX.Element {
  const [open, setOpen] = useState(startsOpen);
  useEffect(() => { onOpenChange?.(open); }, [open, onOpenChange]);
  const toggle = (): void => {
    setOpen((o) => {
      try { localStorage.setItem(STORE, o ? '0' : '1'); } catch { /* ignore */ }
      return !o;
    });
  };

  const table = room.table;
  const hand = table.hand;
  const seat = room.me?.seat ?? null;

  // The decision in front of you, as your own seat sees it: nothing else goes to the coach.
  const input = useMemo(() => {
    if (seat === null || !hand || hand.stage !== 'betting' || hand.round.actor !== seat) return null;
    try { return betInputFromView(table, seat); } catch { return null; }
  }, [table, hand, seat]);
  const key = input && hand ? `${hand.number}:${hand.streetIndex}:${hand.log.length}` : null;

  const [advice, setAdvice] = useState<Advice | null>(null);
  const [failed, setFailed] = useState(false);
  const keyRef = useRef<string | null>(key);
  keyRef.current = key;
  const snapshots = useRef<Snapshot[]>([]);
  const pending = useRef(new Map<string, { hand: number; street: number; logAt: number }>());
  const [review, setReview] = useState<Review | null>(null);

  const worker = useMemo(() => new Worker(new URL('./coach.worker.ts', import.meta.url), { type: 'module' }), []);
  useEffect(() => () => worker.terminate(), [worker]);
  useEffect(() => {
    worker.onmessage = (e: MessageEvent<CoachReply>) => {
      const reply = e.data;
      const at = pending.current.get(reply.key);
      pending.current.delete(reply.key);
      // A reply for a decision that has passed is dropped, from the panel and from the review.
      if (reply.key !== keyRef.current || !at) return;
      if ('error' in reply) { setFailed(true); return; }
      setAdvice(reply.advice);
      snapshots.current.push({ ...at, advice: reply.advice });
    };
  }, [worker]);

  useEffect(() => {
    setAdvice(null);
    setFailed(false);
    if (!key || !input || !hand) return;
    pending.current.set(key, { hand: hand.number, street: hand.streetIndex, logAt: hand.log.length });
    worker.postMessage({ key, input } satisfies CoachRequest);
    // Only a new decision asks again; the same decision redrawn does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, worker]);

  // The hand's log as last seen, so the review can be built when the hand is gone.
  const lastLog = useRef<{ number: number; log: readonly HandLogEntry[] } | null>(null);
  useEffect(() => {
    const finish = (number: number, log: readonly HandLogEntry[]): void => {
      if (seat === null) return;
      const r = reviewHand(number, snapshots.current, log, seat);
      snapshots.current = snapshots.current.filter((s) => s.hand > number);
      if (r.advised > 0) setReview(r);
    };
    const prev = lastLog.current;
    if (prev && (!hand || hand.number !== prev.number) && snapshots.current.some((s) => s.hand === prev.number)) {
      finish(prev.number, prev.log);
    }
    if (hand && hand.stage === 'settled' && snapshots.current.some((s) => s.hand === hand.number)) finish(hand.number, hand.log);
    lastLog.current = hand ? { number: hand.number, log: hand.log } : null;
  }, [hand, seat]);

  const portal = (body: JSX.Element): JSX.Element | null => (rail ? (side ? createPortal(body, side) : null) : body);

  const live = key !== null;
  const summary = live
    ? advice
      ? <>sharp would <strong>{advice.label}</strong> <span className="coach-figures">· equity {pct(advice.equity)}{advice.price ? `, price ${pct(advice.price.needs)}` : ''}</span></>
      : failed ? 'no advice for this one' : 'thinking'
    : review
      ? review.spots.length === 0
        ? `hand ${review.hand}: you played it as sharp would`
        : `hand ${review.hand}: ${review.spots.length === 1 ? 'one spot' : `${review.spots.length} spots`} where you and sharp differed`
      : 'advice comes at your turn';

  return (
    <section className="coach" data-open={open} aria-label="Coach">
      <div className="coach-line">
        <span className="label">coach</span>
        <span className="coach-summary" aria-live="polite">{summary}</span>
        <button
          type="button"
          className="btn btn-quiet btn-small coach-toggle"
          onClick={toggle}
          aria-expanded={open}
          aria-label={open ? 'Hide the coach' : 'Show the coach'}
          title={open ? 'Hide the coach' : 'Show the coach'}
        >
          <Icon name={open ? 'chevron-up' : 'chevron-down'} />
        </button>
      </div>
      {open && portal(
        <div className="coach-body">
          {live && advice ? (
            <div className="coach-advice">
              <p className="coach-call">Sharp would {advice.label}.</p>
              <p>{advice.reason}</p>
              <dl className="coach-facts">
                <dt>your equity</dt>
                <dd>
                  <span className="num">{pct(advice.equity)}</span> against
                  {advice.ranges.length === 1 ? ' ' : ':'}
                  {advice.ranges.length === 1 ? (
                    <> {advice.ranges[0]!.name}, {advice.ranges[0]!.text}</>
                  ) : (
                    <ul>{advice.ranges.map((r) => <li key={r.seat}>{r.name}, {r.text}</li>)}</ul>
                  )}
                </dd>
                <dt>the price</dt>
                <dd>
                  {advice.price
                    ? <><span className="num">{fmt(advice.price.toCall)}</span> to call into <span className="num">{fmt(advice.price.pot)}</span>: needs <span className="num">{pct(advice.price.needs)}</span></>
                    : 'checking is free'}
                </dd>
              </dl>
              <p className="micro">Equity is your share of the pot at a showdown against those hands, by simulation. It is not a count of chips.</p>
            </div>
          ) : live ? (
            <p className="muted">{failed ? 'The coach has nothing to say about this one.' : 'Working it out.'}</p>
          ) : review ? (
            <div className="coach-review">
              {review.spots.length === 0 ? (
                <p>Hand {review.hand}: every decision the coach saw, you made as sharp would.</p>
              ) : (
                <>
                  <p>Hand {review.hand}: where you and sharp differed.</p>
                  <ol>
                    {review.spots.map((s, i) => (
                      <li key={i}>
                        <strong>{s.street}, {s.mine}; {s.sharp}.</strong> {s.reason}
                      </li>
                    ))}
                  </ol>
                </>
              )}
              <p className="micro">This review lives in this page only: a refresh loses this hand&apos;s review.</p>
            </div>
          ) : (
            <p className="muted">Advice shows here when it is your turn, and after each hand, where you and sharp differed.</p>
          )}
        </div>,
      )}
    </section>
  );
}
