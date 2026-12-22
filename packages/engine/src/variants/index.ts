import { registerVariant } from '../registry.js';
import { atomic } from './atomic.js';
import { cincinnati } from './cincinnati.js';
import { draw5 } from './draw5.js';
import { holdem } from './holdem.js';
import { badugi, draw27 } from './lowdraw.js';
import { omaha, omaha8 } from './omaha.js';
import { pineapple } from './pineapple.js';
import { razz } from './razz.js';
import { stud5, stud7, stud8 } from './stud.js';
import { draw3, three } from './three.js';
import { bluff } from './bluff.js';

export { atomic, badugi, bluff, cincinnati, draw27, draw3, draw5, holdem, omaha, omaha8, pineapple, razz, stud5, stud7, stud8, three };
export type { SplitSpec, StreetSpec, VariantDefinition } from './types.js';

/** Registers the games that ship with Calliope, in the order the lobby lists them. */
export function registerBuiltinVariants(): void {
  for (const v of [holdem, omaha, omaha8, pineapple, atomic, cincinnati, stud7, stud8, razz, stud5, draw5, draw27, badugi, three, draw3, bluff]) registerVariant(v);
}
