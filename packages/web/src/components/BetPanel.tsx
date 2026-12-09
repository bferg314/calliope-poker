import { createPortal } from 'react-dom';
import { useEffect, useId, useRef, useState, type MouseEvent as ReactMouseEvent, type MutableRefObject, type PointerEvent as ReactPointerEvent } from 'react';
import { fmt } from '../format.js';
import {
  clampTo, isAllIn, isLegal, leaves, maxLabel, minLabel, nudge, presets, putsIn, stopAmount, stopCount, stopIndex, type BetSpot,
} from '../betSizing.js';
import { Icon } from './Icon.js';

interface BetPanelProps {
  spot: BetSpot;
  onConfirm: (to: number) => void;
  onCancel: () => void;
  /** Set to the slip's own "place the bet", for the raise key and a controller's Y. */
  confirmRef?: MutableRefObject<(() => void) | null>;
  /**
   * On a phone: the action bar's row, where "place the bet" and cancel go while
   * the slip is open, so what lies over the felt is only the amount and the
   * presets (or the keypad). The slider is left out there. Null until the row
   * is laid out; undefined everywhere else.
   */
  foot?: HTMLElement | null;
}

const MAX_DIGITS = 9;
/** How long a held − or + waits before it repeats, and then how often: as a controller's D-pad does. */
const REPEAT_AFTER = 380;
const REPEAT_EVERY = 110;

/** A button that does its thing once when pressed, then again and again while held. */
function useHold(fn: () => void): {
  onPointerDown: (e: ReactPointerEvent) => void;
  onPointerUp: () => void;
  onPointerLeave: () => void;
  onPointerCancel: () => void;
  onClick: (e: ReactMouseEvent) => void;
  onContextMenu: (e: ReactMouseEvent) => void;
} {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const timer = useRef<number | null>(null);
  const stop = (): void => {
    if (timer.current !== null) { window.clearTimeout(timer.current); window.clearInterval(timer.current); }
    timer.current = null;
  };
  useEffect(() => stop, []);
  return {
    onPointerDown: (e) => {
      if (e.button !== 0) return;
      fnRef.current();
      stop();
      timer.current = window.setTimeout(() => {
        timer.current = window.setInterval(() => fnRef.current(), REPEAT_EVERY);
      }, REPEAT_AFTER);
    },
    onPointerUp: stop,
    onPointerLeave: stop,
    onPointerCancel: stop,
    // A press from the keyboard (Enter, Space) or a controller's A has no pointer: step once.
    onClick: (e) => { if (e.detail === 0) fnRef.current(); },
    // A long press on a phone would open the system's menu.
    onContextMenu: (e) => e.preventDefault(),
  };
}

/**
 * The bet slip: how much to bet or raise to. The amount is not a text field, so
 * a phone never raises its keyboard over the table: − and + move it a big blind,
 * the keypad (tap the amount) types it, and from a keyboard digits type, the
 * arrows step and Enter places the bet. Presets say what they bet; the confirm
 * button says what the bet does to your stack. Sizing lives in betSizing.ts.
 */
export function BetPanel({ spot, onConfirm, onCancel, confirmRef, foot }: BetPanelProps): JSX.Element {
  const { min, max, kind } = spot;
  // What has been typed or chosen, as digits; empty while the player clears it to type afresh.
  const [draft, setDraft] = useState(String(min));
  // Set after a preset, a step or opening: the next digit replaces the amount rather than adding to it.
  const [fresh, setFreshState] = useState(true);
  // Read by the typing handlers, which may run twice before a render.
  const freshRef = useRef(true);
  const setFresh = (f: boolean): void => { freshRef.current = f; setFreshState(f); };
  const [keypad, setKeypad] = useState(false);
  const amountRef = useRef<HTMLDivElement>(null);
  const sliderRef = useRef<HTMLInputElement>(null);
  const keypadId = useId();
  // On a phone the confirm row is in the action bar, and there is no slider.
  const footed = foot !== undefined;

  const value = draft === '' ? Number.NaN : Number(draft);
  const valid = isLegal(spot, value);
  const allIn = valid && isAllIn(spot, value);

  useEffect(() => {
    setDraft(String(min));
    setFresh(true);
    setKeypad(false);
    amountRef.current?.focus({ preventScroll: true });
  }, [min, max]);

  const choose = (n: number): void => { setDraft(String(n)); setFresh(true); };
  const step = (steps: number): void => choose(nudge(spot, value, steps));
  const type = (d: string): void => {
    const replace = freshRef.current;
    setDraft((cur) => (replace || cur === '0' ? d : cur + d).slice(0, MAX_DIGITS));
    setFresh(false);
  };
  const erase = (): void => {
    const clear = freshRef.current;
    setDraft((cur) => (clear ? '' : cur.slice(0, -1)));
    setFresh(false);
  };
  const stepRef = useRef(step);
  stepRef.current = step;
  const submit = (): void => {
    if (valid) onConfirm(value);
  };
  if (confirmRef) confirmRef.current = submit;

  const closeKeypad = (): void => {
    setKeypad(false);
    amountRef.current?.focus({ preventScroll: true });
  };

  // The wheel steps the amount, but only while the amount or slider has focus:
  // scrolling past the slip must never change a bet. A native listener, so it may stop the page scrolling.
  useEffect(() => {
    const els = [amountRef.current, sliderRef.current].filter((x): x is HTMLDivElement => !!x) as HTMLElement[];
    const onWheel = (e: WheelEvent): void => {
      if (document.activeElement !== e.currentTarget || e.deltaY === 0) return;
      e.preventDefault();
      stepRef.current(e.deltaY < 0 ? 1 : -1);
    };
    for (const el of els) el.addEventListener('wheel', onWheel, { passive: false });
    return () => { for (const el of els) el.removeEventListener('wheel', onWheel); };
  }, [keypad]);

  const down = useHold(() => stepRef.current(-1));
  const up = useHold(() => stepRef.current(1));

  const sizes = [
    { id: 'min', label: minLabel(spot), amount: min },
    ...presets(spot),
    { id: 'max', label: maxLabel(spot), amount: max },
  ];
  const range = `${fmt(min)} to ${fmt(max)}`;
  const confirmLabel = `${kind === 'bet' ? 'Bet' : 'Raise to'} ${valid ? fmt(value) : `${fmt(min)}–${fmt(max)}`}${allIn ? ' · all in' : ''}`;
  const effect = valid ? `puts in ${fmt(putsIn(spot, value))} · leaves ${fmt(leaves(spot, value))}` : `between ${range}`;
  const label = kind === 'bet' ? 'Bet amount' : 'Raise to amount';

  return (
    <div
      className="bet-panel"
      onKeyDown={(e) => {
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        // Digits type the amount wherever focus is in the slip, even if a digit is one of the table keys.
        if (/^[0-9]$/.test(e.key)) { e.preventDefault(); type(e.key); return; }
        if (e.key === 'Backspace') { e.preventDefault(); erase(); return; }
        // Enter on a button presses that button; anywhere else it places the bet.
        if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); if (!e.repeat) submit(); return; }
        if (e.key === 'Escape') {
          e.preventDefault();
          if (keypad) closeKeypad(); else onCancel();
        }
      }}
    >
      <div className="amount-row">
        <span className="label">
          {kind === 'bet' ? 'bet' : 'raise to'}
          {/* On a phone the slip may lie over the pot, so it says the pot itself. */}
          {footed && <span className="slip-pot"><span className="label">pot</span> <span className="num">{fmt(spot.potTotal)}</span></span>}
        </span>
        {/* − and + are for a finger or a mouse; from a keyboard or a controller the amount steps itself, as a spinbutton's buttons do. */}
        <div className="stepper">
          <button type="button" className="btn step-down" tabIndex={-1} aria-label="One big blind less" title="One big blind less" disabled={valid && value <= min} {...down}>
            <Icon name="minus" />
          </button>
          <div
            ref={amountRef}
            className="amount num"
            role="spinbutton"
            tabIndex={0}
            aria-label={label}
            aria-valuemin={min}
            aria-valuemax={max}
            aria-valuenow={valid ? value : undefined}
            aria-valuetext={valid ? `${fmt(value)}${allIn ? ', all in' : ''}` : `${draft === '' ? 'nothing' : fmt(value)} typed; ${range} allowed`}
            aria-invalid={!valid}
            data-fresh={fresh || undefined}
            onClick={() => (keypad ? closeKeypad() : setKeypad(true))}
            onKeyDown={(e) => {
              const keys: Record<string, () => void> = {
                ArrowUp: () => step(1),
                ArrowRight: () => step(1),
                ArrowDown: () => step(-1),
                ArrowLeft: () => step(-1),
                PageUp: () => step(10),
                PageDown: () => step(-10),
                Home: () => choose(min),
                End: () => choose(max),
              };
              const k = keys[e.key];
              if (k) { e.preventDefault(); e.stopPropagation(); k(); }
            }}
          >
            <span>{draft === '' ? '' : fmt(value)}</span>
          </div>
          <button type="button" className="btn step-up" tabIndex={-1} aria-label="One big blind more" title="One big blind more" disabled={valid && value >= max} {...up}>
            <Icon name="plus" />
          </button>
          <button
            type="button"
            className="btn amount-toggle"
            aria-expanded={keypad}
            aria-controls={keypadId}
            aria-label={keypad ? 'Hide the keypad' : 'Type an amount'}
            title={keypad ? 'Hide the keypad' : 'Type an amount'}
            onClick={() => (keypad ? closeKeypad() : setKeypad(true))}
          >
            <Icon name="keypad" />
          </button>
        </div>
      </div>

      {keypad ? (
        <div className="keypad" id={keypadId} role="group" aria-label="Keypad">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'].map((d) => (
            <button key={d} type="button" className="btn num" onClick={() => type(d)}>{d}</button>
          ))}
          <button type="button" className="btn" aria-label="Delete a digit" title="Delete a digit" onClick={erase}>
            <Icon name="backspace" />
          </button>
          <button type="button" className="btn keypad-done" onClick={closeKeypad}>Done</button>
        </div>
      ) : (
        <>
          {!footed && <input
            ref={sliderRef}
            type="range"
            min={0}
            max={stopCount(spot) - 1}
            step={1}
            value={stopIndex(spot, valid ? value : clampTo(spot, Number.isFinite(value) ? value : min))}
            onChange={(e) => choose(stopAmount(spot, Number(e.target.value)))}
            aria-label="Amount slider"
            aria-valuetext={fmt(stopAmount(spot, stopIndex(spot, Number.isFinite(value) ? value : min)))}
          />}
          <div className="presets">
            {sizes.map((p) => (
              <button key={p.id} type="button" className={`btn preset ${valid && value === p.amount ? 'on' : ''}`} aria-pressed={valid && value === p.amount} onClick={() => choose(p.amount)}>
                <span>{p.label}</span>
                <span className="num">{fmt(p.amount)}</span>
              </button>
            ))}
          </div>
        </>
      )}

      {footed ? (
        // Raise's own third of the bar becomes cancel, so a double tap on Raise opens the slip and closes it, never bets.
        foot && createPortal(
          <>
            <button type="button" className="btn btn-red bet-confirm" onClick={submit} disabled={!valid}>
              <span>{confirmLabel}</span>
              <span className="bet-effect">{effect}</span>
            </button>
            <button type="button" className="btn bet-cancel" onClick={onCancel}><span>Cancel</span></button>
          </>,
          foot,
        )
      ) : (
        <>
          <div className="confirm-row">
            <button type="button" className="btn btn-red bet-confirm" onClick={submit} disabled={!valid}>
              {confirmLabel}
            </button>
            <button type="button" className="btn btn-quiet bet-cancel" onClick={onCancel}>cancel</button>
          </div>
          <p className="micro bet-effect" aria-live="polite">{effect}</p>
        </>
      )}
    </div>
  );
}
