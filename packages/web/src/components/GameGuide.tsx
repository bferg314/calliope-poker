import { useState } from 'react';
import { isJoker, wildLabel, type Wild } from '@calliope/engine';
import { BADUGI_RANKS, DEUCE_SEVEN_RANKS, FIVE_CARD_RANKS, GUIDES, LOW_EIGHT_RANKS, LOW_RANKS, THREE_CARD_RANKS } from '../guides.js';
import { Card } from './Card.js';
import { useConfirm } from './Modal.js';

/**
 * How to play: for one game, or for each game a dealer might call, with a row
 * of names to move between them. What wins is shown with cards, best first,
 * because "does a flush beat a straight here?" is the question people ask.
 *
 * The games may change while it is open (the host ticking games in the
 * lobby): a game just added is shown, and one taken away falls back to the first.
 */
export function GameGuide({ games, first, wild }: { games: { id: string; name: string }[]; first?: string; wild?: Wild | null }): JSX.Element {
  const known = games.filter((g) => GUIDES[g.id]);
  const [picked, setId] = useState(first);
  const ids = known.map((g) => g.id).join(' ');
  // Set during render, not in an effect, so the old game never flashes first.
  const [seen, setSeen] = useState(ids);
  let shown = picked;
  if (ids !== seen) {
    const was = seen.split(' ');
    const added = known.find((g) => !was.includes(g.id))?.id;
    setSeen(ids);
    if (added) {
      setId(added);
      shown = added;
    }
  }
  const id = known.some((g) => g.id === shown) ? shown! : known[0]?.id ?? '';
  const guide = GUIDES[id];
  const wilds = wildLabel(wild);
  if (!guide) return <p>No guide for this game yet.</p>;
  const charts = { three: THREE_CARD_RANKS, low: LOW_RANKS, 'deuce-seven': DEUCE_SEVEN_RANKS, badugi: BADUGI_RANKS } as const;
  const ranks = guide.ranking in charts ? charts[guide.ranking as keyof typeof charts] : FIVE_CARD_RANKS.filter((r) => !r.wildOnly || wilds);
  const lowGame = guide.ranking === 'low' || guide.ranking === 'deuce-seven' || guide.ranking === 'badugi';

  return (
    <div className="game-guide">
      {known.length > 1 && (
        <div className="game-guide-tabs" role="tablist" aria-label="Games">
          {known.map((g) => (
            <button key={g.id} type="button" role="tab" aria-selected={g.id === id} className={`btn btn-small ${g.id === id ? 'btn-ink' : 'btn-quiet'}`} onClick={() => setId(g.id)}>
              {g.name}
            </button>
          ))}
        </div>
      )}
      {known.length > 1 && <h3>{known.find((g) => g.id === id)?.name}</h3>}
      <p className="game-guide-summary">{guide.summary}</p>

      <div>
        <div className="label">a hand</div>
        <ol className="game-guide-steps">
          {guide.steps.map((s, i) => <li key={i}>{s}</li>)}
        </ol>
      </div>

      <div>
        <div className="label">{guide.second ? 'what wins the high' : 'what wins'}</div>
        {guide.ranking === 'high-card' ? (
          <p>The highest card. Aces are high and suits do not count, so two kings split the pot.</p>
        ) : (
          <RankChart ranks={ranks} />
        )}
      </div>

      {guide.second && (
        <div>
          <div className="label">what wins the low</div>
          <RankChart ranks={LOW_EIGHT_RANKS} />
        </div>
      )}

      {(guide.notes.length > 0 || wilds) && (
        <ul className="game-guide-notes">
          {guide.notes.map((n, i) => <li key={i}>{n}</li>)}
          {wilds && (
            <li>
              <strong>{wilds.charAt(0).toUpperCase() + wilds.slice(1)}.</strong> A wild card stands for any card at all, even one you already
              hold, and is ringed on the table.{' '}
              {lowGame ? 'In a low game it plays as whatever card leaves your lowest hand.' : 'With wild cards, five of a kind beats a straight flush.'}
              {guide.second && ' For the low it plays as the lowest card your hand is missing.'}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

function RankChart({ ranks }: { ranks: readonly { name: string; example: string[] }[] }): JSX.Element {
  return (
    <ol className="game-guide-ranks">
      {ranks.map((r, i) => (
        <li key={i}>
          <span className="name">{r.name}</span>
          <span className="cards">
            {r.example.map((c, k) => <Card key={k} card={c} width={26} mode="tile" wild={isJoker(c)} />)}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Open the guide in the app's dialog. */
export function useGameGuide(): (games: { id: string; name: string }[], first?: string, wild?: Wild | null) => void {
  const confirm = useConfirm();
  return (games, first, wild) => {
    const title = games.length === 1 ? `How to play ${games[0]!.name}` : 'How to play';
    void confirm({ title, body: <GameGuide games={games} first={first} wild={wild} />, confirmLabel: 'Done', hideCancel: true, wide: true });
  };
}
