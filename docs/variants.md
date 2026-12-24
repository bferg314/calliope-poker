# Adding a poker variant

Variants live in `packages/engine/src/variants/`. A variant is a plain object; most of the work is describing the streets. The engine handles seating, forced bets, betting rounds, side pots, showdown and stats for you.

## The shape

```ts
import { bestHand } from '../evaluator.js';
import type { VariantDefinition } from './types.js';

export const chicago: VariantDefinition = {
  id: 'chicago',                   // lowercase, digits and dashes; used in room settings and stats
  name: 'Chicago',
  description: 'An example: two down, five shared.',
  players: { min: 2, max: 8 },
  forcedBets: 'blinds',            // or 'antes-bringin' for stud-style games
  defaultBetting: 'no-limit',      // 'no-limit' | 'pot-limit' | 'fixed-limit'
  streets: [
    { name: 'preflop', deal: { holeDown: 2 }, bet: true, fixedLimitTier: 'small' },
    { name: 'flop', deal: { community: 3 }, bet: true, fixedLimitTier: 'small' },
    { name: 'turn', deal: { community: 1 }, bet: true, fixedLimitTier: 'big' },
    { name: 'river', deal: { community: 1 }, bet: true, fixedLimitTier: 'big' },
  ],
  evaluate: (hole, board) => bestHand([...hole, ...board]),
  firstToAct: 'left-of-button',    // or 'best-showing' for stud
};
```

### Streets

Each street says what is dealt and whether betting follows.

| Field | Meaning |
|---|---|
| `deal.holeDown` | face-down cards dealt to every player still in the hand |
| `deal.holeUp` | face-up cards dealt to every player (stud) |
| `deal.community` | shared cards dealt to the board |
| `draw` | players throw cards away at the start of this street, before anything is dealt |
| `bet` | whether a betting round follows |
| `fixedLimitTier` | which fixed-limit bet size (`small` or `big`) applies on this street |

### Throwing cards away

A street with a `draw` stops for it before it deals anything. Each player still in
the hand, starting left of the button, chooses cards to throw; the engine then
deals the rest of the street and opens the betting.

```ts
draw: { min: 1, max: 1, replace: false }   // Pineapple: throw exactly one, get nothing back
draw: { min: 0, max: 5, replace: true }    // Draw poker: throw up to five, get that many back
```

`replace: true` deals a replacement for every card thrown. If the deck runs out,
which a full table of five-card draw will do, the engine shuffles the discards
back in, never handing a player a card they have just thrown away.

Players who run out of time, or who are all in while the hand runs out, have the
choice made for them: draw games stand pat, and Pineapple keeps whichever cards
leave the best hand against the board.

The first street's betting round is where forced bets live. With `blinds`, the small and big blind are posted before the deal and action opens left of the big blind. With `antes-bringin`, everyone antes, the lowest up card brings it in, and action continues clockwise.

If the deck cannot supply everyone on a later street (seven-card stud with eight players) the engine deals one shared card to the board instead. Your `evaluate` function receives it in `board`.

### Evaluation

`evaluate(hole, board)` gets the player's cards (down and up, in deal order) and the board, and must return a `HandRank`. Two helpers cover most games:

- `bestHand(cards)` — best five of any number of cards (Hold'em, stud, Pineapple).
- `bestHandOmaha(hole, board)` — exactly two hole cards and three board cards.
- `bestLow(cards)` — the best ace-to-five low of any number of cards (Razz).
- `bestDeuceSeven(cards)` — deuce-to-seven low: aces high, straights and flushes count against you (2-7 Triple Draw).
- `bestBadugi(cards)` — the best badugi of four cards: different suits and ranks, aces low.

### Lowball

The engine awards each pot to the highest `HandRank` value, so a game where
the low hand wins needs an evaluator that gives lower hands higher values.
`bestLow` does: aces count 1, straights and flushes are ignored, and any pair
is worse than five different cards. A wild card becomes the lowest rank the
hand is missing. Its `ranks` count aces as 1, and its labels read "Seven low,
7-5-4-3-A" or "Wheel, 5-4-3-2-A".

The other two low rankings work the same way. `bestDeuceSeven` reads the
hand as ordinary poker (`category` 1 is a pair, 4 a straight) with aces only
high, so A-5-4-3-2 is ace high and not a straight, and turns `value` upside
down; a wild card never fills a flush. `bestBadugi` keeps the largest set of
cards with no suit or rank repeated, so more cards always win, then compares
from the top card down; its `category` is how many cards short of a badugi
the hand is.

Set `lowball: true` on the variant as well. In stud games that turns the
bring-in round, so the highest card showing brings it in (kings worst, aces
low, the higher suit on a tie), and the lowest hand showing acts first on
later streets. The bots read it too and switch to `lowStrength`, and in draw
games to the 2-7 and Badugi keep rules in `packages/bots/src/discard.ts`.

### Splitting the pot

A game that shares each pot between two hands adds a `split` (Omaha Hi-Lo and
Stud Hi-Lo do):

```ts
split: {
  sides: ['high', 'low'],
  oddChip: 'first-side',           // or 'position': whichever side's winner sits nearest the button's left
  evaluateSecond: (hole, board, isWild) => bestLowEightOmaha(hole, board, isWild),
}
```

`evaluate` ranks the first side as always. `evaluateSecond` ranks the other,
higher `value` winning, and returns `null` for a hand that does not qualify.
`bestLowEight` (any five) and `bestLowEightOmaha` (two from the hand, three
from the board) give an eight-or-better low.

The engine judges each pot on its own, side pots included:

- The cards speak, and the two sides may use different cards.
- If nobody in a pot qualifies for the second side, the first takes all of it.
- An odd chip from halving goes by `oddChip`; here, to the high. **Within a
  half, odd chips go one each clockwise from the button.** That is the rule in
  every game Calliope deals.
- The same players winning both sides are paid once, so a tie both ways loses
  nothing to rounding. Winning means being paid: a side too small to go round
  does not count as a win for whoever it missed.
- When everyone else folds, the last player takes the pot and no low is looked for.

Each pot keeps how it was divided in `sides`, and a saved hand keeps it too.
Read results through `packages/engine/src/outcome.ts` (`potResults`,
`splitSummary`), as the log, table, review, hand list and report all do, so
they cannot disagree. Set `holeCardsUsed: 2` on an Omaha-style game, so the
bots hold their estimates to it. A new split game also needs an entry in
`SPLIT_READS` (`packages/bots/src/strength.ts`) and a second chart in its guide.
## What ships

| id | game | notes |
|---|---|---|
| `holdem` | Texas Hold'em | 2 down, 5 shared |
| `omaha` | Omaha | 4 down, exactly two of them play |
| `omaha8` | Omaha Hi-Lo | Omaha, each pot split with the best low of eight or under; fixed limit |
| `pineapple` | Pineapple | 3 down, throw one away after the flop |
| `atomic` | Atomic Pineapple | 5 down, throw one away before the flop, the turn and the river; at most nine players |
| `cincinnati` | Cincinnati | 5 down, 5 shared turned one at a time with a bet after each; best five of ten; at most nine players |
| `stud7` | Seven-card Stud | antes and a bring-in, no board |
| `stud8` | Stud Hi-Lo | seven-card stud, each pot split with the best low of eight or under; fixed limit |
| `razz` | Razz | seven-card stud for the lowest hand; ace-to-five low |
| `stud5` | Five-card Stud | 1 down, 4 up |
| `draw5` | Five-card Draw | 5 down, one draw, at most six players |
| `draw27` | 2-7 Triple Draw | 5 down, three draws of up to five; deuce-to-seven low; at most six players |
| `badugi` | Badugi | 4 down, three draws of up to four; badugi ranks; at most six players |
| `three` | Three-card Poker | 3 down, one round of betting; three-card ranks |
| `draw3` | Three-card Draw | 3 down, one draw of up to three; three-card ranks |
| `bluff` | Blind Man's Bluff | 1 card each, seen by everyone but its owner; high card wins |

Three-card games rank hands with `evaluateThree`: straight flush, three of a
kind, straight, flush, pair, high card. With three cards a straight is rarer
than a flush and trips rarer than a straight, so they rank the other way round
from five-card poker. A-2-3 is the lowest straight. A variant's `evaluate` is
the one place its ranking lives: the showdown, the bots and the hand label on
the player's own seat all go through it.

## Wild cards

Any game can be played with wild cards (`packages/engine/src/wild.ts`): none,
jokers, deuces, the one-eyed jacks (J♥ and J♠), or any one rank. A table locked
to one game, or on a rotation, sets them in its config (`wild`); in dealer's choice the dealer
picks them with the game (`choose-variant` carries `wild`). The hand records
them as `hand.wild`, so every screen and every evaluator agrees.

The rule is "anything goes": a wild card stands for any card at all, even one
already in the hand, so two aces of spades make a flush, and five of a kind
ranks above a straight flush. Every evaluator takes an optional `isWild` test
and tries each wild as every rank, which stays quick even with five wilds.

Jokers are `*1` and `*2`. The server shuffles both into every deck, and the
engine takes them out as soon as the hand's wild cards are known, unless jokers
are wild. A variant's `evaluate` receives the test as its third argument.

Blind Man's Bluff deals its card face up and sets `ownUpCardsHidden: true`.
The engine plays it as any other up card; `viewFor` alone keeps each player's
own up cards out of what that player is sent, until the showdown. Bots decide
from the other players' cards only (`blindStrength`), and a test checks a bot
decides the same whatever its own card is.

## Rotations

A rotation is a list of variants, each with its betting, and needs nothing from
the variants themselves. To offer a new one by name, add it to `ROTATIONS` in
`packages/shared/src/rotations.ts`: the settings, the solo picker and the strip
all read that list. Its id must not be a variant's.

## Registering

Add the export to `packages/engine/src/variants/index.ts` and include it in `registerBuiltinVariants()`. Anything registered appears in the lobby's game list and can be locked or offered as a dealer's-choice option.

A variant defined outside the engine package can call `registerVariant()` from `@calliope/engine` before the server creates any rooms.

## Testing

Copy `packages/engine/test/stud.test.ts` as a starting point. `riggedDeck([...])` lets you script the exact cards; `tableWith([...names], stack, config)` seats players. Assert who acts first, how many cards each player holds after each street, and who wins a scripted showdown.

## Bots

Bots decide from the input the engine builds for their seat (`betInput`, `drawInput`, `chooseInput` in `packages/engine/src/inputs.ts`), which holds only what that seat can see. The classic bot uses hand strength from the public cards plus its own, so it plays any variant with `bestHand`-style evaluation without changes. If a variant uses an unusual evaluator, add a matching strength estimate in `packages/bots/src/strength.ts`.

The classic bot's decisions in the existing games are pinned by `packages/bots/test/fixtures/classic.json`. A new variant doesn't touch them. A change to an existing game's rules shows up there as engine drift; don't regenerate the fixtures to make it pass, since the code that recorded them is gone.
