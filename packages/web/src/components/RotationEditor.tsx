import {
  MAX_ROTATION_GAMES, presetOf, ROTATION_FIXED_HANDS, ROTATIONS, rotationMode, type RoomSettings, type VariantInfo,
} from '@calliope/shared';
import { Icon } from './Icon.js';

type Rotation = Extract<RoomSettings['variantMode'], { kind: 'rotation' }>;
type Game = Rotation['games'][number];

/**
 * The games a table plays in turn: a named rotation in one press, and under it
 * the list itself, to change, reorder or build from scratch. Each game keeps
 * its own betting. At least one game is always left.
 */
export function RotationEditor({ mode, variants, disabled, onChange }: {
  mode: Rotation;
  variants: VariantInfo[];
  disabled: boolean;
  onChange: (mode: Rotation) => void;
}): JSX.Element {
  const { games, every } = mode;
  const named = presetOf(games);
  const put = (next: Game[]): void => onChange({ ...mode, games: next });
  const change = (i: number, game: Game): void => put(games.map((g, k) => (k === i ? game : g)));
  const swap = (i: number, k: number): void => put(games.map((g, n) => (n === i ? games[k]! : n === k ? games[i]! : g)));
  const usual = (id: string): Game['betting'] => variants.find((v) => v.id === id)?.defaultBetting ?? 'fixed-limit';
  const nameOf = (id: string): string => variants.find((v) => v.id === id)?.name ?? id;

  return (
    <div className="rotation-editor">
      {!disabled && (
        <div className="row">
          {ROTATIONS.map((r) => (
            <button key={r.id} type="button" className={`btn btn-small ${named?.id === r.id ? 'btn-ink' : ''}`} aria-pressed={named?.id === r.id} onClick={() => onChange(rotationMode(r, every))}>
              {r.name}
            </button>
          ))}
        </div>
      )}
      <ol className="rotation-list">
        {games.map((g, i) => (
          <li key={i}>
            <span className="rotation-number" aria-hidden="true">{i + 1}</span>
            <select className="select rotation-game" aria-label={`Game ${i + 1}`} disabled={disabled} value={g.variantId} onChange={(e) => change(i, { variantId: e.target.value, betting: usual(e.target.value) })}>
              {variants.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
            <select className="select rotation-betting" aria-label={`Betting for game ${i + 1}`} disabled={disabled} value={g.betting} onChange={(e) => change(i, { ...g, betting: e.target.value as Game['betting'] })}>
              <option value="no-limit">No limit</option>
              <option value="pot-limit">Pot limit</option>
              <option value="fixed-limit">Fixed limit</option>
            </select>
            {!disabled && (
              <span className="rotation-moves">
                <button type="button" className="btn btn-quiet btn-small" disabled={i === 0} aria-label={`Move ${nameOf(g.variantId)} up`} onClick={() => swap(i, i - 1)}><Icon name="chevron-up" /></button>
                <button type="button" className="btn btn-quiet btn-small" disabled={i === games.length - 1} aria-label={`Move ${nameOf(g.variantId)} down`} onClick={() => swap(i, i + 1)}><Icon name="chevron-down" /></button>
                <button type="button" className="btn btn-quiet btn-small" disabled={games.length === 1} aria-label={`Remove ${nameOf(g.variantId)}`} onClick={() => put(games.filter((_, k) => k !== i))}><Icon name="close" /></button>
              </span>
            )}
          </li>
        ))}
      </ol>
      {!disabled && games.length < MAX_ROTATION_GAMES && (
        <div>
          <button type="button" className="btn btn-small" onClick={() => put([...games, { variantId: 'holdem', betting: usual('holdem') }])}>+ game</button>
        </div>
      )}
      <div className="row" role="radiogroup" aria-label="How long each game lasts">
        <label className="check">
          <input type="radio" name="every" disabled={disabled} checked={every === 'orbit'} onChange={() => onChange({ ...mode, every: 'orbit' })} />
          A hand per player each
        </label>
        <label className="check">
          <input type="radio" name="every" disabled={disabled} checked={every !== 'orbit'} onChange={() => onChange({ ...mode, every: ROTATION_FIXED_HANDS })} />
          Eight hands each
        </label>
      </div>
      <p className="micro" style={{ margin: 0 }}>A game that cannot seat everyone is skipped until it can.</p>
    </div>
  );
}
