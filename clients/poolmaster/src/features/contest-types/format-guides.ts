import type { ContestType } from '@poolmaster/shared/domain';

/**
 * How one way to play goes, on the How to Play page: a line on its card, at most two lines on a
 * phone tile (#1701), then three steps.
 */
export interface FormatGuide {
  summary: string;
  steps: readonly [string, string, string];
}

/**
 * Each way to play's guide on the How to Play page (#878). A `Record` over the contest types,
 * so a new way to play gains its guide with its definition, as a sport gains its line in
 * `SPORT_BLURBS`.
 */
export const FORMAT_GUIDES: Record<ContestType, FormatGuide> = {
  TIERED: {
    summary: 'One pick per tier, from favorites to long shots.',
    steps: [
      'The field is ranked into tiers, with the favorites in the first.',
      'Pick from every tier, so every entry has a contender and a dark horse.',
      'Your picks’ finishes add up on the live leaderboard.',
    ],
  },
  BUDGET_PICK: {
    summary: 'Every pick has a price. Stay under the cap.',
    steps: [
      'Each player or team has a price, and the best cost the most.',
      'Spend your budget however you like: one star, or a lineup of bargains.',
      'The best total score wins.',
    ],
  },
  RANDOM_DRAW: {
    summary: 'No homework. Your picks are drawn for you.',
    steps: [
      'Join the contest. There is nothing to research.',
      'When the commissioner runs the draw, every entry is dealt its picks at random.',
      'Cheer on whoever you got.',
    ],
  },
  PICK_EM: {
    summary: 'Pick the winner of every game.',
    steps: [
      'Each week, pick a winner in every game.',
      'Change a pick any time before its game kicks off.',
      'Whoever gets the most picks right wins the week.',
    ],
  },
  BRACKET: {
    summary: 'Fill in the bracket before it starts.',
    steps: [
      'Pick every game, from the first round to the final.',
      'Later rounds are worth more, and some contests add a bonus for upsets.',
      'Watch your bracket hold up, round by round.',
    ],
  },
  SURVIVOR: {
    summary: 'One pick a round. Lose and you’re out.',
    steps: [
      'Each round, pick one team to win.',
      'You can’t pick the same team twice.',
      'A loss knocks you out, unless your pool gives you a second life. The last entry standing wins.',
    ],
  },
  SQUARES: {
    summary: 'Claim squares on a 10 × 10 grid.',
    steps: [
      'Claim your squares on the grid.',
      'The numbers for each row and column are drawn when the grid fills, or 5 minutes before kickoff.',
      'The last digit of each team’s score picks the winning square.',
    ],
  },
  CLUTCH_CARD: {
    summary: 'Pick stars from the teams still playing, one per tier.',
    steps: [
      'The stars of the teams still in are ranked into tiers. Picks close when the first game your card covers starts.',
      'Pick one star from every tier.',
      'Every game, your stars score from their real box scores, and your best stars count on the live leaderboard.',
    ],
  },
};
