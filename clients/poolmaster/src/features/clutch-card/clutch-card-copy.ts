/**
 * The Clutch Card page's words (#2507), as approved for its concept (hype copy, not mechanics).
 * Display strings only: every number, list, date and formula on the page comes from the API.
 * Never "fantasy", "DFS", "bet", "odds", "props", "win cash" or "prizes" (`ux-rules.md` §13
 * item 4); players are "stars".
 */
export const CLUTCH_CARD_COPY = {
  eyebrow: 'A new kind of pool for championship games',
  tagline: 'The biggest stars on the biggest stage.',
  taglineQuestion: 'Who will come in clutch?',
  lede: 'Championship games hit different. Now your pool does too. Back the stars you trust on the biggest stage, then sweat every bucket, goal and touchdown until the trophy goes up.',
  start: 'Start a Clutch Card pool',
  seeCards: 'See the cards',
  heroNote: 'For your office, family or group chat. Picks take two minutes.',
  cardTypes: {
    eyebrow: 'Card types',
    title: 'Every sport has its own Clutch Card',
    intro: 'Each card scores one fixed formula, so nobody has to learn a rulebook. Bigger games, bigger numbers.',
  },
  calendar: {
    eyebrow: 'Championship calendar',
    title: 'A title round almost every month',
    intro: 'Each round is its own Clutch Card, so a new one opens as soon as its teams are set.',
    open: 'Open now',
    notYet: 'Opens soon',
    picksClose: 'Picks close',
  },
  why: {
    eyebrow: 'Why groups love it',
    title: 'Built for the games everybody watches',
    reasons: [
      { title: 'Live to the last whistle', body: 'A blowout doesn\'t end your night. Your stars keep piling up points in garbage time, and the card behind you is one big quarter away.' },
      { title: 'Easy for the casual fan', body: 'One star from each tier, from the headliners down to the role players. Nobody needs to study a season of box scores to join in.' },
      { title: 'Deep for the diehard', body: 'The tiers reward knowing who gets the minutes, the touches and the power-play time.' },
      { title: 'A pool type you won\'t find anywhere else', body: 'Run it next to your bracket or squares. It\'s a second way into the same game, for the same group.' },
    ],
  },
  howItPlays: {
    eyebrow: 'How it plays',
    title: 'One title round. A few stars. Every game counts.',
    intro: 'Brackets ask who wins. A Clutch Card asks who shows up. You pick stars from the teams still playing, and their stat lines are your score.',
  },
  faq: {
    eyebrow: 'Questions',
    title: 'The short answers',
    items: [
      { question: 'When do picks close?', answer: 'At the start of the first game your card covers. Picks stay hidden until then, so nobody copies anybody.' },
      { question: 'What if a star sits out a game?', answer: 'They score nothing for that game. That is why your best stars count, so one quiet night doesn\'t sink your card.' },
      { question: 'Does a series that ends early hurt my card?', answer: 'Everyone\'s stars play the same games, so a sweep is short for the whole group. The leaderboard settles when the title is decided.' },
      { question: 'Who can join?', answer: 'Anyone the commissioner invites. Each pool runs in your own private league, for your office, family or friends.' },
    ],
  },
  closing: { title: 'The next title round is coming.', question: 'Who are your stars?' },
  noCards: 'No Clutch Card is on the calendar right now. How to Play lists every way to play and what\'s coming up.',
  seeHowToPlay: 'See every way to play',
  disclaimer: 'Not affiliated with any sports league.',
} as const;
