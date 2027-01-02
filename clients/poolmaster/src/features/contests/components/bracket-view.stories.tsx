import type { StoryObj } from '@storybook/react-vite';
import { DataGrid, PickChoice, TeamLine } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { TEAMS, beforeStart, byeBracketGames, emptyBracketGames, filledBracketGames } from '../test/bracket-fixtures';
import { seatBracketGames } from '../test/bracket-seat-fixture';
import { midTournamentBracket, tournamentBracket } from '../test/bracket-tournament-fixture';
import { BracketView } from './index';

const meta = {
  title: 'Contests/BracketView',
  component: BracketView,
  args: {
    ...midTournamentBracket(),
    isOwnEntry: true,
    tiebreaker: { value: 148, format: 'SINGLE_GAME', sport: 'BASKETBALL' },
  },
  parameters: {
    inventory: [
      {
        piece: { BracketView },
        kind: 'composite',
        job: 'The one drawing of a knockout bracket, for every size the API sends. A page hands it the games, the round the bracket is on and the champion picked, and it arranges them: the whole bracket on a wide screen, one region at a time on a phone. Its mode says what its lines do. View: nothing is a button. Pick: each line the API still takes a pick of is a pick choice that saves on the press. Seat: each line whose seat the API offers is a button that opens the page\'s chooser for that seat, and a seat nobody holds reads "Empty seat"; until the root admin seeds screen is built, only this gallery feeds seat mode.',
        useWhen: 'Showing, picking or seating a single-elimination knockout the API sends as rounds of games: a bracket entry, a leaderboard\'s bracket, a setup preview, a root admin\'s seeds.',
        notWhen: [
          { when: 'the games are a list with no tree, such as a week of pick\'em', use: { PickChoice } },
          { when: 'one team is shown in a table\'s row', use: { DataGrid } },
        ],
        builtFrom: [{ TeamLine }, { PickChoice }],
      },
    ],
  },
} satisfies GalleryMeta<typeof BracketView>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * After the Sweet 16, read-only as the leaderboard's dialog shows it: right picks green, wrong
 * ones struck through with the real winner in grey, a later pick whose team is out struck too.
 * The whole bracket at desktop width; one region at a time, with its round row, on a phone.
 */
export const MidTournament: Story = {};

/** Before the first game: every pick still to play, nothing marked. */
export const BeforeTipOff: Story = {
  args: { ...tournamentBracket({ playedRounds: 0 }), tiebreaker: undefined },
};

/** The champion went out: the trophy greys and the name is struck through. */
export const ChampionOut: Story = {
  args: tournamentBracket({ playedRounds: 5, realUpsets: [[5, 'Duke']] }),
};

/** Another member's bracket: its champion is not called the viewer's. */
export const SomeoneElses: Story = { args: { isOwnEntry: false } };

/**
 * Pick mode: an empty bracket, each first-round team a choice of its game and later lines
 * waiting. Here a press is a setup preview's trial, which saves nothing; on an entry it saves.
 */
export const Picking: Story = {
  args: {
    ...beforeStart(emptyBracketGames()),
    mode: { kind: 'pick', pressOf: () => ({ trial: { choose: () => undefined, isHeld: false } }) },
    tiebreaker: undefined,
  },
};

/** Pick mode with every game picked: each pick's line has the chosen edge all the way round, in the first column too. */
export const Picked: Story = {
  args: {
    ...beforeStart(filledBracketGames()),
    champion: { team: TEAMS.duke, fedSeat: null, isOut: false },
    mode: { kind: 'pick', pressOf: () => ({ trial: { choose: () => undefined, isHeld: false } }) },
    tiebreaker: undefined,
  },
};

/** Byes: each region's top seed sits out the first round, so its second-round game shows it beside a line still waiting. */
export const Byes: Story = {
  args: {
    ...beforeStart(byeBracketGames()),
    mode: { kind: 'pick', pressOf: () => ({ trial: { choose: () => undefined, isHeld: false } }) },
    tiebreaker: undefined,
  },
};

/** Seat mode: the seats the API offers are buttons that open the page's chooser, one of them still empty; every other line is plain. */
export const Seats: Story = {
  args: {
    ...beforeStart([]),
    games: seatBracketGames(),
    isOwnEntry: false,
    mode: { kind: 'seat', onChooseSeat: () => undefined },
    tiebreaker: undefined,
  },
};
