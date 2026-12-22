import { registerBuiltinVariants } from './variants/index.js';

registerBuiltinVariants();

export * from './cards.js';
export * from './evaluator.js';
export * from './wild.js';
export * from './betting.js';
export * from './pots.js';
export * from './fit.js';
export * from './registry.js';
export * from './table.js';
export * from './summary.js';
export * from './view.js';
export * from './inputs.js';
export * from './types.js';
export { atomic, badugi, bluff, cincinnati, draw27, draw3, draw5, holdem, omaha, pineapple, razz, stud5, stud7, three } from './variants/index.js';
export type { StreetSpec, VariantDefinition } from './variants/index.js';
