/**
 * The trainer's coach panel (docs/design.md, "The coach"). One line under the
 * game strip, always there at a trainer table, with what sharp would do at
 * your turn (or, if this device asks for advice after you act, once you have
 * acted, beside what you did); opened, it says why: your equity against the
 * ranges it reads, the price, and after each hand the spots where you and
 * sharp differed.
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
import { kindOf, reviewHand, yourAction, type Review, type Snapshot } from './review.js';
import type { CoachReply, CoachRequest } from './coach.worker.js';

const STORE = 'calliope.coach';
const TIMING_STORE = 'calliope.coach.timing';

/**
 * When the coach shows sharp's answer: at your turn (the default), or only once
 * you have made your own decision, so you can play a spot cold and check after.
 */
export type CoachTiming = 'before' | 'after';

function savedTiming(): CoachTiming {
  try { return localStorage.getItem(TIMING_STORE) === 'after' ? 'after' : 'before'; } catch { return 'before'; }
}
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
  const [timing, setTimingState] = useState<CoachTiming>(savedTiming);
  const setTiming = (t: CoachTiming): void => {
    setTimingState(t);
    try { localStorage.setItem(TIMING_STORE, t); } catch { /* ignore */ }
  };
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
  // Your latest decision and sharp's answer to it, kept past your turn so that,
  // with advice after you act, it can be shown beside what you did.
  const [last, setLast] = useState<{ key: string; hand: number; logAt: number; advice: Advice | null; failed: boolean } | null>(null);

  const worker = useMemo(() => new Worker(new URL('./coach.worker.ts', import.meta.url), { type: 'module' }), []);
  useEffect(() => () => worker.terminate(), [worker]);
  useEffect(() => {
    worker.onmessage = (e: MessageEvent<CoachReply>) => {
      const reply = e.data;
      const at = pending.current.get(reply.key);
      pending.current.delete(reply.key);
      // Kept for showing after you act, even if you acted before it came.
      setLast((l) => (l && l.key === reply.key ? { ...l, ...('error' in reply ? { failed: true } : { advice: reply.advice }) } : l));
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
    setLast({ key, hand: hand.number, logAt: hand.log.length, advice: null, failed: false });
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
  // Advice after you act: at your turn nothing that gives the answer away
  // (the worker has already been asked, so the reveal is instant).
  const held = live && timing === 'after';
  // What you just did, while the hand it was in is still being played.
  const mineEntry = !live && timing === 'after' && last && hand && hand.number === last.hand && hand.stage !== 'settled'
    ? hand.log.slice(last.logAt).find((e) => e.kind === 'action' && e.seat === seat && e.action)
    : undefined;
  const reveal = mineEntry?.action && last ? { mine: yourAction(mineEntry.action), same: last.advice ? kindOf(mineEntry.action) === last.advice.kind : false, advice: last.advice, failed: last.failed } : null;
  const figures = (a: Advice): JSX.Element => (
    <span className="coach-figures">· equity {pct(a.equity)}{a.price ? `, price ${pct(a.price.needs)}` : ''}</span>
  );
  const summary = held
    ? 'your call'
    : reveal
      ? reveal.advice
        ? <>{reveal.mine}; sharp would <strong>{reveal.advice.label}</strong> {figures(reveal.advice)}</>
        : `${reveal.mine}; ${reveal.failed ? 'no advice for that one' : 'sharp is thinking'}`
      : live
    ? advice
      ? <>sharp would <strong>{advice.label}</strong> {figures(advice)}</>
      : failed ? 'no advice for this one' : 'thinking'
    : review
      ? review.spots.length === 0
        ? `hand ${review.hand}: you played it as sharp would`
        : `hand ${review.hand}: ${review.spots.length === 1 ? 'one spot' : `${review.spots.length} spots`} where you and sharp differed`
      : timing === 'after' ? 'advice comes after you act' : 'advice comes at your turn';

  const why = (a: Advice): JSX.Element => (
    <>
      <p>{a.reason}</p>
      <dl className="coach-facts">
        <dt>your equity</dt>
        <dd>
          <span className="num">{pct(a.equity)}</span> against
          {a.ranges.length === 1 ? ' ' : ':'}
          {a.ranges.length === 1 ? (
            <> {a.ranges[0]!.name}, {a.ranges[0]!.text}</>
          ) : (
            <ul>{a.ranges.map((r) => <li key={r.seat}>{r.name}, {r.text}</li>)}</ul>
          )}
        </dd>
        <dt>the price</dt>
        <dd>
          {a.price
            ? <><span className="num">{fmt(a.price.toCall)}</span> to call into <span className="num">{fmt(a.price.pot)}</span>: needs <span className="num">{pct(a.price.needs)}</span></>
            : 'checking is free'}
        </dd>
      </dl>
      <p className="micro">Equity is your share of the pot at a showdown against those hands, by simulation. It is not a count of chips.</p>
    </>
  );
  const sentence = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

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
          {held ? (
            <p className="muted coach-held">Your call. The coach's view shows here once you have acted.</p>
          ) : reveal ? (
            <div className="coach-advice coach-reveal">
              <p className="coach-call">{sentence(reveal.mine)}. {reveal.advice ? `Sharp would ${reveal.advice.label}${reveal.same ? ' too' : ''}.` : ''}</p>
              {reveal.advice ? why(reveal.advice) : <p className="muted">{reveal.failed ? 'The coach has nothing to say about that one.' : 'Working it out.'}</p>}
            </div>
          ) : live && advice ? (
            <div className="coach-advice">
              <p className="coach-call">Sharp would {advice.label}.</p>
              {why(advice)}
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
            <p className="muted">
              {timing === 'after' ? 'Advice shows here once you have acted' : 'Advice shows here when it is your turn'}, and after each hand, where you and sharp differed.
            </p>
          )}
          <div className="coach-timing" role="radiogroup" aria-label="When the coach advises">
            <span className="label">advice</span>
            {(['before', 'after'] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="radio"
                aria-checked={timing === t}
                className={`btn btn-small ${timing === t ? 'btn-ink' : 'btn-quiet'}`}
                onClick={() => setTiming(t)}
              >
                {t === 'before' ? 'before I act' : 'after I act'}
              </button>
            ))}
          </div>
        </div>,
      )}
    </section>
  );
}
