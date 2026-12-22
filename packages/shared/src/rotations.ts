import { getVariant, hasVariant, type BettingStructure, type RotationGame, type VariantMode } from '@calliope/engine';

/**
 * The rotations a host can pick by name. Both are Calliope's own: HORSE in the
 * usual order, and 8-game in an order of ours, since the rule books list the
 * same eight games without saying which comes first.
 */
export interface RotationPreset {
  id: string;
  name: string;
  /** One line for a tile. */
  description: string;
  games: readonly RotationGame[];
}

const limit = (variantId: string): RotationGame => ({ variantId, betting: 'fixed-limit' });

export const ROTATIONS: readonly RotationPreset[] = [
  {
    id: 'horse',
    name: 'HORSE',
    description: "Hold'em, Omaha Hi-Lo, Razz, stud and Stud Hi-Lo in turn, all fixed limit.",
    games: [limit('holdem'), limit('omaha8'), limit('razz'), limit('stud7'), limit('stud8')],
  },
  {
    id: 'eight-game',
    name: '8-game',
    description: "2-7 Triple Draw, the HORSE games, then no-limit Hold'em and pot-limit Omaha.",
    games: [
      limit('draw27'), limit('holdem'), limit('omaha8'), limit('razz'), limit('stud7'), limit('stud8'),
      { variantId: 'holdem', betting: 'no-limit' }, { variantId: 'omaha', betting: 'pot-limit' },
    ],
  },
];

/** The fixed number of hands a game can last, in place of one per player. */
export const ROTATION_FIXED_HANDS = 8;

export function rotationPreset(id: string): RotationPreset | undefined {
  return ROTATIONS.find((r) => r.id === id);
}

/** A named rotation as a table's games: one hand per player dealt in, unless told otherwise. */
export function rotationMode(preset: RotationPreset, every: 'orbit' | 8 = 'orbit'): { kind: 'rotation'; games: RotationGame[]; every: 'orbit' | 8 } {
  return { kind: 'rotation', games: preset.games.map((g) => ({ ...g })), every };
}

/** The named rotation this list is, game for game, if it is one. */
export function presetOf(games: readonly RotationGame[]): RotationPreset | undefined {
  return ROTATIONS.find((r) => r.games.length === games.length
    && r.games.every((g, i) => g.variantId === games[i]!.variantId && g.betting === games[i]!.betting));
}

/** "HORSE", or "Rotation of 4" for a host's own list. */
export function rotationName(mode: Extract<VariantMode, { kind: 'rotation' }>): string {
  return presetOf(mode.games)?.name ?? `Rotation of ${mode.games.length}`;
}

const BETTING_PREFIX: Record<BettingStructure, string> = { 'no-limit': 'No-limit', 'pot-limit': 'Pot-limit', 'fixed-limit': 'Limit' };

/** A game's name as players say it, with its betting in front only when the rotation deals it at more than one. */
export function rotationGameName(game: RotationGame, games: readonly RotationGame[]): string {
  const name = game.variantId === 'holdem' ? "Hold'em" : hasVariant(game.variantId) ? getVariant(game.variantId).name : game.variantId;
  const twice = games.some((g) => g.variantId === game.variantId && g.betting !== game.betting);
  return twice ? `${BETTING_PREFIX[game.betting]} ${name}` : name;
}
