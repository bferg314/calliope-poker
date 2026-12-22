import { getVariant, hasVariant, type HandSummaryView, labelInSentence, nameList, type PotResult, shareHand, summaryResults, wildLabel, wildTest } from '@calliope/engine';
import { stakesLabel } from '@calliope/shared';
import { fmt } from '../format.js';
import { Card } from './Card.js';

const BETTING: Record<string, string> = { 'no-limit': 'no limit', 'pot-limit': 'pot limit', 'fixed-limit': 'fixed limit' };

/** "Ann takes it", "Ann and Bob split it: Ann 30, Bob 30", with the hand when it is wanted. */
function takers(share: PotResult['shares'][number] | undefined, withHand: boolean): string {
  if (!share || share.winners.length === 0) return 'nobody';
  const hand = withHand ? shareHand(share) : '';
  const names = nameList(share.winners.map((w) => w.name));
  const who = share.winners.length > 1 ? `${names} split it: ${share.winners.map((w) => `${w.name} ${fmt(w.amount)}`).join(', ')}` : `${names} takes it`;
  return hand ? `${who}, with ${hand}` : who;
}

const SIDE_NAMES = { high: 'High', low: 'Low', both: 'High and low', all: '' } as const;

/**
 * A settled hand laid out to be read at leisure: the board, what everyone held
 * (folded hands stay face down, as they would at a real table), who won each
 * pot and by how much, and every action in order. Built for the payout that
 * went by too fast, so the pots are spelled out one by one.
 */
export function HandReview({ hand, variantName }: { hand: HandSummaryView; variantName: string }): JSX.Element {
  const isWild = wildTest(hand.wild);
  const wild = wildLabel(hand.wild);
  const nameOf = (seat: number): string => hand.players.find((p) => p.seat === seat)?.name ?? '?';
  const pots = summaryResults(hand);
  const splits = hasVariant(hand.variantId) && !!getVariant(hand.variantId).split;
  const potName = (i: number): string => (pots.length > 1 ? (i === 0 ? 'Main pot' : `Side pot ${i}`) : 'Pot');

  return (
    <div className="hand-review">
      <p className="micro hand-review-sub">
        {variantName} · {BETTING[hand.betting] ?? hand.betting}
        {hand.stakes && ` · ${stakesLabel(hand.stakes)}`}
        {wild && ` · ${wild}`}
      </p>

      {hand.board.length > 0 && (
        <div className="hand-review-board" aria-label="The board">
          {hand.board.map((c) => <Card key={c} card={c} width={36} mode="tile" wild={!!isWild?.(c)} />)}
        </div>
      )}

      <ul className="hand-review-players">
        {hand.players.map((p) => {
          const cards = [...p.holeDown, ...p.holeUp];
          const won = hand.winners.some((w) => w.seat === p.seat);
          return (
            <li key={p.seat} className={`${won ? 'won' : ''} ${p.folded ? 'folded' : ''}`}>
              <span className="who">
                <span className="name">{p.name}</span>
                {hand.button === p.seat && <span className="dealer-button" title="Dealer">D</span>}
              </span>
              <span className="cards">
                {cards.map((c, i) => (
                  <Card key={`${c ?? 'x'}${i}`} card={c} width={c ? 30 : 26} mode="tile" wild={!!c && !!isWild?.(c)} title={c ? undefined : 'Not shown'} />
                ))}
              </span>
              <span className="what micro">
                {p.folded ? 'folded' : p.handLabel ?? (hand.showdown ? '' : 'the rest folded')}
                {splits && p.handLabel && <span className="second">{p.secondLabel ?? 'No low'}</span>}
              </span>
              <span className={`net num ${p.net > 0 ? 'up' : p.net < 0 ? 'down' : ''}`}>
                {p.net > 0 ? `+${fmt(p.net)}` : p.net < 0 ? `−${fmt(-p.net)}` : '±0'}
              </span>
            </li>
          );
        })}
      </ul>

      <div className="hand-review-pots">
        {pots.length > 0
          ? pots.map((pot, i) => (
            <div key={i} className="pot-result">
              <p>
                <strong>{potName(i)} {fmt(pot.amount)}</strong>
                {!pot.split && ` · ${takers(pot.shares[0], false)}`}
                {pots.length > 1 && <span className="micro"> (between {nameList(pot.between)})</span>}
              </p>
              {pot.split && (
                <ul>
                  {pot.shares.map((s) => (
                    <li key={s.side}><strong>{SIDE_NAMES[s.side]} {fmt(s.amount)}</strong> · {takers(s, true)}</li>
                  ))}
                  {pot.missing && <li>No low, so the high takes it all</li>}
                </ul>
              )}
            </div>
          ))
          : hand.winners.map((w) => (
            <p key={w.seat}><strong>{nameOf(w.seat)}</strong> won {fmt(w.amount)}{w.handLabel ? ` with ${labelInSentence(w.handLabel)}` : ''}</p>
          ))}
      </div>

      <details className="hand-review-log">
        <summary>Every action</summary>
        <ol>
          {hand.log.map((l, i) => <li key={i} className={l.kind === 'result' ? 'result' : ''}>{l.text}</li>)}
        </ol>
      </details>
    </div>
  );
}
