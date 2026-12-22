import { bestHandOmaha, bestLowEightOmaha } from '../evaluator.js';
import type { VariantDefinition } from './types.js';

export const omaha: VariantDefinition = {
  id: 'omaha',
  name: 'Omaha',
  family: 'community',
  description: 'Four down cards, use exactly two of them with three from the board.',
  players: { min: 2, max: 10 },
  forcedBets: 'blinds',
  defaultBetting: 'pot-limit',
  streets: [
    { name: 'preflop', deal: { holeDown: 4 }, bet: true, fixedLimitTier: 'small' },
    { name: 'flop', deal: { community: 3 }, bet: true, fixedLimitTier: 'small' },
    { name: 'turn', deal: { community: 1 }, bet: true, fixedLimitTier: 'big' },
    { name: 'river', deal: { community: 1 }, bet: true, fixedLimitTier: 'big' },
  ],
  evaluate: (hole, board, isWild) => bestHandOmaha(hole, board, isWild),
  firstToAct: 'left-of-button',
  holeCardsUsed: 2,
};

/**
 * Omaha Hi-Lo, eight or better: the best high hand and the best low split each
 * pot, each made from exactly two hole cards and three from the board, and not
 * always the same ones. With no low of eight or under, the high takes it all.
 */
export const omaha8: VariantDefinition = {
  ...omaha,
  id: 'omaha8',
  name: 'Omaha Hi-Lo',
  description: 'Omaha where the best high hand and the best low, eight or better, split the pot.',
  defaultBetting: 'fixed-limit',
  split: {
    sides: ['high', 'low'],
    oddChip: 'first-side',
    evaluateSecond: (hole, board, isWild) => bestLowEightOmaha(hole, board, isWild),
  },
};
