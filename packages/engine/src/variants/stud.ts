import { bestHand, bestLowEight } from '../evaluator.js';
import type { VariantDefinition } from './types.js';

export const stud7: VariantDefinition = {
  id: 'stud7',
  name: 'Seven-card Stud',
  family: 'stud',
  description: 'Two down, four up, one down. Antes and a bring-in, no board.',
  players: { min: 2, max: 8 },
  forcedBets: 'antes-bringin',
  defaultBetting: 'fixed-limit',
  streets: [
    { name: 'third', deal: { holeDown: 2, holeUp: 1 }, bet: true, fixedLimitTier: 'small' },
    { name: 'fourth', deal: { holeUp: 1 }, bet: true, fixedLimitTier: 'small' },
    { name: 'fifth', deal: { holeUp: 1 }, bet: true, fixedLimitTier: 'big' },
    { name: 'sixth', deal: { holeUp: 1 }, bet: true, fixedLimitTier: 'big' },
    { name: 'seventh', deal: { holeDown: 1 }, bet: true, fixedLimitTier: 'big' },
  ],
  evaluate: (hole, board, isWild) => bestHand([...hole, ...board], isWild),
  firstToAct: 'best-showing',
};

/**
 * Seven-card Stud Hi-Lo, eight or better: stud's deal, bring-in and betting,
 * with each pot split between the best high hand and the best low, each any
 * five of the seven. With no low of eight or under, the high takes it all.
 */
export const stud8: VariantDefinition = {
  ...stud7,
  id: 'stud8',
  name: 'Stud Hi-Lo',
  description: 'Seven-card stud where the best high hand and the best low, eight or better, split the pot.',
  split: {
    sides: ['high', 'low'],
    oddChip: 'first-side',
    evaluateSecond: (hole, board, isWild) => bestLowEight([...hole, ...board], isWild),
  },
};

export const stud5: VariantDefinition = {
  id: 'stud5',
  name: 'Five-card Stud',
  family: 'stud',
  description: 'One down, four up. The old one from the westerns.',
  players: { min: 2, max: 10 },
  forcedBets: 'antes-bringin',
  defaultBetting: 'fixed-limit',
  streets: [
    { name: 'second', deal: { holeDown: 1, holeUp: 1 }, bet: true, fixedLimitTier: 'small' },
    { name: 'third', deal: { holeUp: 1 }, bet: true, fixedLimitTier: 'small' },
    { name: 'fourth', deal: { holeUp: 1 }, bet: true, fixedLimitTier: 'big' },
    { name: 'fifth', deal: { holeUp: 1 }, bet: true, fixedLimitTier: 'big' },
  ],
  evaluate: (hole, board, isWild) => bestHand([...hole, ...board], isWild),
  firstToAct: 'best-showing',
};
