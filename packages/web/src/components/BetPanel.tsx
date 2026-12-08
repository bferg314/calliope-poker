import { useEffect, useRef, useState } from 'react';
import { fmt } from '../format.js';
import {
  isAllIn, isLegal, leaves, maxLabel, minLabel, presets, putsIn, stopAmount, stopCount, stopIndex, type BetSpot,
} from '../betSizing.js';

interface BetPanelProps {
  spot: BetSpot;
  onConfirm: (to: number) => void;
  onCancel: () => void;
}

/**
 * The bet slip: how much to bet or raise to. Presets say what they bet, the
 * slider steps a big blind at a time with a last stop at Max, and the confirm
 * button says what the bet does to your stack. Sizing lives in betSizing.ts.
 */
export function BetPanel({ spot, onConfirm, onCancel }: BetPanelProps): JSX.Element {
  const { min, max, kind } = spot;
  const [value, setValue] = useState(min);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setValue(min);
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [min, max]);

  const valid = isLegal(spot, value);
  const allIn = valid && isAllIn(spot, value);
  const sizes = [
    { id: 'min', label: minLabel(spot), amount: min },
    ...presets(spot),
    { id: 'max', label: maxLabel(spot), amount: max },
  ];

  const submit = (): void => {
    if (valid) onConfirm(value);
  };

  return (
    <div
      className="bet-panel"
      onKeyDown={(e) => {
        // Enter on a button presses that button; on the amount or the slider it places the bet.
        if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); submit(); }
        if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
      }}
    >
      <div className="amount-row">
        <span className="label">{kind === 'bet' ? 'bet' : 'raise to'}</span>
        <input
          ref={inputRef}
          className="input num"
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          step={spot.step}
          value={value}
          onChange={(e) => setValue(Number(e.target.value))}
          aria-label={kind === 'bet' ? 'Bet amount' : 'Raise to amount'}
        />
      </div>
      <input
        type="range"
        min={0}
        max={stopCount(spot) - 1}
        step={1}
        value={stopIndex(spot, value)}
        onChange={(e) => setValue(stopAmount(spot, Number(e.target.value)))}
        aria-label="Amount slider"
        aria-valuetext={fmt(stopAmount(spot, stopIndex(spot, value)))}
      />
      <div className="presets">
        {sizes.map((p) => (
          <button key={p.id} type="button" className={`btn preset ${valid && value === p.amount ? 'on' : ''}`} aria-pressed={valid && value === p.amount} onClick={() => setValue(p.amount)}>
            <span>{p.label}</span>
            <span className="num">{fmt(p.amount)}</span>
          </button>
        ))}
      </div>
      <div className="confirm-row">
        <button type="button" className="btn btn-red bet-confirm" onClick={submit} disabled={!valid}>
          {kind === 'bet' ? 'Bet' : 'Raise to'} {valid ? fmt(value) : `${fmt(min)}–${fmt(max)}`}
          {allIn ? ' · all in' : ''}
        </button>
        <button type="button" className="btn btn-quiet" onClick={onCancel}>cancel</button>
      </div>
      <p className="micro bet-effect" aria-live="polite">
        {valid ? `puts in ${fmt(putsIn(spot, value))} · leaves ${fmt(leaves(spot, value))}` : `between ${fmt(min)} and ${fmt(max)}`}
      </p>
    </div>
  );
}
