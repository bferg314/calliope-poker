/**
 * How each game is played, in a few lines: for the player who has been dealt
 * into something new at dealer's choice. Written to match the engine's rules
 * (packages/engine/src/variants), not poker in general.
 */

export type Ranking = 'five' | 'three' | 'low' | 'deuce-seven' | 'badugi' | 'high-card';

export interface Guide {
  /** One line on what the game is. */
  summary: string;
  /** A hand from the first card to the showdown. */
  steps: string[];
  /** Which ranking decides the hand. */
  ranking: Ranking;
  /** In a game that splits the pot, what wins the other half. */
  second?: 'low-eight';
  /** What catches people out. */
  notes: string[];
}

const BLINDS = 'The two players left of the dealer post the small and big blinds.';

export const GUIDES: Record<string, Guide> = {
  holdem: {
    summary: 'Two cards of your own and five shared on the table.',
    steps: [
      BLINDS,
      'Everyone gets two cards face down. A round of betting.',
      'The flop: three shared cards face up. A round of betting.',
      'The turn: a fourth shared card. A round of betting.',
      'The river: a fifth. A last round of betting, then the showdown.',
    ],
    ranking: 'five',
    notes: ['Your hand is the best five of your two cards and the five shared, in any mix: you may even play the board alone.'],
  },
  omaha: {
    summary: "Like hold'em, but with four cards of your own, and exactly two of them play.",
    steps: [
      BLINDS,
      'Everyone gets four cards face down. A round of betting.',
      "Then the flop, the turn and the river, as in hold'em, each followed by a round of betting.",
    ],
    ranking: 'five',
    notes: [
      'Your hand is exactly two of your four cards with exactly three from the table. Never one, never three.',
      'Four hearts on the table is no flush for you unless two of your own cards are hearts.',
    ],
  },
  omaha8: {
    summary: 'Omaha with two winners: the best high hand and the best low hand split the pot.',
    steps: [
      BLINDS,
      'Everyone gets four cards face down. A round of betting.',
      "Then the flop, the turn and the river, as in hold'em, each followed by a round of betting.",
      'At the showdown the best high hand takes half and the best low hand the other half. The cards speak: nobody has to say which they are playing for.',
    ],
    ranking: 'five',
    second: 'low-eight',
    notes: [
      'A low is five different cards of eight or under, aces low. If nobody has one, the high hand takes the whole pot.',
      'Each half uses exactly two of your four cards with exactly three from the table, and the two halves may use different ones. So there is no low unless three different cards of eight or under are on the table.',
      'Winning both halves is a scoop, and it is what you are playing for. Tie for the low and you get only a quarter of the pot, which can be less than you put in: an ace and a two with nothing else is a hand to be careful with.',
      'When a pot does not halve evenly, the odd chip goes to the high.',
    ],
  },
  pineapple: {
    summary: "Hold'em dealt three cards, one of which you throw away after the flop.",
    steps: [
      BLINDS,
      'Everyone gets three cards face down. A round of betting.',
      'The flop, and a round of betting.',
      'Everyone throws one of their three cards away.',
      "From there it is hold'em: the turn and the river, each with a round of betting.",
    ],
    ranking: 'five',
    notes: ['Keep the two that go best with the flop: the throw comes before the turn, so you choose with three shared cards showing.'],
  },
  atomic: {
    summary: "Hold'em dealt five cards, whittled down to two by throwing one away before each of the flop, the turn and the river.",
    steps: [
      BLINDS,
      'Everyone gets five cards face down. A round of betting.',
      'Everyone throws one away. Then the flop, and a round of betting.',
      'Everyone throws another away. Then the turn, and a round of betting.',
      "Everyone throws a third away, leaving two. Then the river, a last round of betting, and it is hold'em at the showdown.",
    ],
    ranking: 'five',
    notes: [
      'The first throw comes before any shared card is out, so keep the cards that work together: pairs, suits, and connected ranks.',
      'At most nine players, so the deck lasts.',
    ],
  },
  cincinnati: {
    summary: 'Five cards of your own and five shared, turned over one at a time.',
    steps: [
      BLINDS,
      'Everyone gets five cards face down. A round of betting.',
      'The five shared cards are turned over one at a time, with a round of betting after each.',
      'The showdown, after the fifth shared card and its round of betting.',
    ],
    ranking: 'five',
    notes: [
      'Your hand is the best five of all ten cards, in any mix. With that many to choose from, big hands are common: a straight or a flush often loses.',
      'At most nine players, so the deck lasts.',
    ],
  },
  stud7: {
    summary: 'Seven cards each, some face up, and no shared cards at all.',
    steps: [
      'Everyone antes.',
      'Third street: two cards face down and one face up. The lowest card showing must bring it in (a small forced bet), then a round of betting.',
      'Fourth, fifth and sixth streets: one more face up each, each with a round of betting.',
      'Seventh street: a last card face down, a last round of betting, then the showdown.',
    ],
    ranking: 'five',
    notes: [
      'From fourth street on, whoever shows the best hand acts first.',
      'Your hand is the best five of your seven. Your face-down cards are marked "hidden" on your side: nobody else can see them.',
      'Bets are small on third and fourth streets and double from fifth.',
    ],
  },
  stud8: {
    summary: 'Seven-card stud with two winners: the best high hand and the best low hand split the pot.',
    steps: [
      'Everyone antes.',
      'Third street: two cards face down and one face up. The lowest card showing must bring it in (a small forced bet; aces are high for this), then a round of betting.',
      'Fourth, fifth and sixth streets: one more face up each, each with a round of betting.',
      'Seventh street: a last card face down, a last round of betting, then the showdown.',
      'The best high hand takes half and the best low hand the other half. The cards speak: nobody has to say which they are playing for.',
    ],
    ranking: 'five',
    second: 'low-eight',
    notes: [
      'A low is five different cards of eight or under, aces low. If nobody has one, the high hand takes the whole pot.',
      'Each half is any five of your seven cards, and the two may share cards: 6-5-4-3-2 is a six low and a straight.',
      'Winning both halves is a scoop, and it is what you are playing for. Tie for the low and you get only a quarter of the pot.',
      'From fourth street on, whoever shows the best high hand acts first. When a pot does not halve evenly, the odd chip goes to the high.',
    ],
  },
  razz: {
    summary: 'Seven-card stud where the lowest hand wins.',
    steps: [
      'Everyone antes.',
      'Third street: two cards face down and one face up. The highest card showing must bring it in (kings are worst, aces low), then a round of betting.',
      'Fourth, fifth and sixth streets: one more face up each, each with a round of betting.',
      'Seventh street: a last card face down, a last round of betting, then the showdown.',
    ],
    ranking: 'low',
    notes: [
      'Your hand is the lowest five of your seven. Aces are low, and straights and flushes do not count against you.',
      'Pairs do: any five different cards beat any pair. Compare from the top card down, so 8-6-4-3-2 beats 8-7-3-2-A.',
      'From fourth street on, whoever shows the lowest hand acts first.',
    ],
  },
  stud5: {
    summary: 'Five cards each, one face down and four up. The old one from the westerns.',
    steps: [
      'Everyone antes.',
      'One card face down and one face up. The lowest card showing brings it in, then a round of betting.',
      'Three more cards face up, one at a time, each with a round of betting.',
      'The showdown.',
    ],
    ranking: 'five',
    notes: ['Everyone can see four of your five cards, so your one hidden card is the whole story.', 'From the second round on, whoever shows the best hand acts first.'],
  },
  draw5: {
    summary: 'Five cards each, all face down, and one chance to swap.',
    steps: [
      BLINDS,
      'Everyone gets five cards face down. A round of betting.',
      'The draw: throw away as many as you like, from none to all five, and you are dealt that many back.',
      'A last round of betting, then the showdown.',
    ],
    ranking: 'five',
    notes: ['How many cards a player drew is shown at their seat, and it says a lot: standing pat usually means a made hand.', 'At most six players, so the deck lasts.'],
  },
  draw27: {
    summary: 'Five cards each, three draws, and the worst hand wins.',
    steps: [
      BLINDS,
      'Everyone gets five cards face down. A round of betting.',
      'Three draws: each time, throw away as many as you like and be dealt that many back, then a round of betting.',
      'After the third draw and its betting, the showdown.',
    ],
    ranking: 'deuce-seven',
    notes: [
      'Aces are high, and straights and flushes count against you: 7-5-4-3-2 of mixed suits is the best hand, and A-5-4-3-2 is only ace high.',
      'Any pair is worse than any five different cards. Compare from the top card down, so 8-6-5-4-2 beats 8-7-4-3-2.',
      'Bets are small for the first two rounds and double for the last two. At most six players, so the deck lasts.',
    ],
  },
  badugi: {
    summary: 'Four cards each, three draws, for four low cards of four different suits.',
    steps: [
      BLINDS,
      'Everyone gets four cards face down. A round of betting.',
      'Three draws: each time, throw away as many as you like and be dealt that many back, then a round of betting.',
      'After the third draw and its betting, the showdown.',
    ],
    ranking: 'badugi',
    notes: [
      'A badugi is four cards of four different suits and four different ranks. Aces are low, so A-2-3-4 of four suits is the best hand.',
      'Cards that repeat a suit or a rank do not play, so any badugi beats any hand of three cards, and three beat two.',
      'Compare hands of the same size from the top card down: 6-4-3-2 beats 6-5-2-A.',
      'Bets are small for the first two rounds and double for the last two. At most six players, so the deck lasts.',
    ],
  },
  three: {
    summary: 'Three cards each and a single round of betting.',
    steps: [BLINDS, 'Everyone gets three cards face down.', 'One round of betting, then the showdown.'],
    ranking: 'three',
    notes: ['With three cards a straight is harder to make than a flush, so a straight beats a flush here, and three of a kind beats both.'],
  },
  draw3: {
    summary: 'Three cards each, and one chance to swap.',
    steps: [
      BLINDS,
      'Everyone gets three cards face down. A round of betting.',
      'The draw: throw away as many as you like, from none to all three, and you are dealt that many back.',
      'A last round of betting, then the showdown.',
    ],
    ranking: 'three',
    notes: ['Three-card ranks: a straight beats a flush, and three of a kind beats both.'],
  },
  bluff: {
    summary: "One card each, held to your forehead: everyone can see it but you. Also called Indian poker.",
    steps: [BLINDS, 'Everyone gets one card, face up to everyone else and face down to you.', 'One round of betting, then everyone sees their own card.'],
    ranking: 'high-card',
    notes: [
      "Bet on what everyone else's cards say about yours: a table of low cards means yours is probably best.",
      'The highest card wins. Aces are high, suits do not count, and equal cards split the pot.',
    ],
  },
};

/** The hands in order, best first, each with a hand to show it. */
export const FIVE_CARD_RANKS: { name: string; example: string[]; wildOnly?: boolean }[] = [
  { name: 'Five of a kind', example: ['As', 'Ah', 'Ad', 'Ac', '*1'], wildOnly: true },
  { name: 'Royal flush', example: ['As', 'Ks', 'Qs', 'Js', 'Ts'] },
  { name: 'Straight flush', example: ['9h', '8h', '7h', '6h', '5h'] },
  { name: 'Four of a kind', example: ['Qc', 'Qd', 'Qh', 'Qs', '7c'] },
  { name: 'Full house', example: ['Kh', 'Kd', 'Ks', '4c', '4h'] },
  { name: 'Flush', example: ['Ad', 'Jd', '8d', '6d', '2d'] },
  { name: 'Straight', example: ['Tc', '9d', '8h', '7s', '6c'] },
  { name: 'Three of a kind', example: ['7c', '7d', '7h', 'Ks', '2c'] },
  { name: 'Two pair', example: ['Jh', 'Jc', '4d', '4s', 'Ac'] },
  { name: 'Pair', example: ['Th', 'Tc', 'Ks', '8d', '3h'] },
  { name: 'High card', example: ['Ah', 'Jd', '9c', '6s', '3h'] },
];

/** Ace-to-five low, best first: the top card decides, and a pair is worse than anything without one. */
export const LOW_RANKS: { name: string; example: string[] }[] = [
  { name: 'Wheel', example: ['5c', '4d', '3h', '2s', 'Ac'] },
  { name: 'Six low', example: ['6h', '5h', '4h', '3h', '2h'] },
  { name: 'Seven low', example: ['7s', '6h', '4d', '3c', '2h'] },
  { name: 'Eight low', example: ['8d', '7c', '5s', '3h', 'Ad'] },
  { name: 'King low', example: ['Kc', 'Jd', '9h', '6s', '4c'] },
  { name: 'Pair', example: ['Ah', 'Ac', '2d', '3s', '4h'] },
];

/** The lows that can win half of a hi-lo pot, best first. Anything over an eight, or with a pair, is no low at all. */
export const LOW_EIGHT_RANKS: { name: string; example: string[] }[] = [
  { name: 'Wheel', example: ['5c', '4d', '3h', '2s', 'Ac'] },
  { name: 'Six low', example: ['6h', '4h', '3d', '2h', 'As'] },
  { name: 'Seven low', example: ['7s', '6h', '4d', '3c', '2h'] },
  { name: 'Eight low', example: ['8d', '4c', '3s', '2h', 'Ad'] },
  { name: 'Eight low', example: ['8c', '7d', '6s', '5h', '4c'] },
];

/** Deuce-to-seven, best first: the worst poker hand wins, so a pair, a straight or a flush is bad. */
export const DEUCE_SEVEN_RANKS: { name: string; example: string[] }[] = [
  { name: 'Seven low', example: ['7c', '5d', '4h', '3s', '2c'] },
  { name: 'Eight low', example: ['8s', '6h', '4d', '3c', '2h'] },
  { name: 'King low', example: ['Kd', 'Jc', '9h', '6s', '4c'] },
  { name: 'Ace high', example: ['Ah', '5c', '4d', '3s', '2h'] },
  { name: 'Pair', example: ['2c', '2d', '3h', '4s', '5c'] },
  { name: 'Straight', example: ['7c', '6d', '5h', '4s', '3c'] },
  { name: 'Flush', example: ['7h', '5h', '4h', '3h', '2h'] },
];

/** Badugi, best first: more cards that play beat fewer, then the lower top card. */
export const BADUGI_RANKS: { name: string; example: string[] }[] = [
  { name: 'Badugi', example: ['4c', '3d', '2h', 'As'] },
  { name: 'Badugi', example: ['Kc', 'Qd', 'Jh', 'Ts'] },
  { name: 'Three cards', example: ['4c', '3d', '2s', 'As'] },
  { name: 'Two cards', example: ['4d', '3s', '2s', 'As'] },
];

export const THREE_CARD_RANKS: { name: string; example: string[] }[] = [
  { name: 'Straight flush', example: ['Qh', 'Jh', 'Th'] },
  { name: 'Three of a kind', example: ['8c', '8d', '8s'] },
  { name: 'Straight', example: ['5c', '4d', '3h'] },
  { name: 'Flush', example: ['Kd', '9d', '4d'] },
  { name: 'Pair', example: ['Js', 'Jh', '6c'] },
  { name: 'High card', example: ['Ac', 'Td', '4s'] },
];
