import type { ComponentProps } from 'react';
import type { StoryObj } from '@storybook/react-vite';
import type { ContestDetailDto } from '@/lib/api';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { BracketView } from '../bracket-view';
import { bracketContestFixture, bracketStandingFixture } from '../test/bracket-fixtures';
import { ContestPageScene } from '../test/contest-page-scene';
import { pickEmPicks, rosterPicks, standingWith, survivorPicks } from '../test/entry-standing-fixtures';
import { golfLineup, rosterContestFixture } from '../test/leaderboard-fixtures';
import { pickEmBoardContestFixture } from '../test/pick-em-fixtures';
import { EntryRows, EntryStandingBody, LineupTable } from './index';

function BodyStory({ contest, ...props }: ComponentProps<typeof EntryStandingBody> & { contest: ContestDetailDto }) {
  return <ContestPageScene contest={contest}><EntryStandingBody contest={contest} {...props} /></ContestPageScene>;
}

const meta = {
  title: 'Contests/EntryStandingBody',
  component: BodyStory,
  args: { contest: rosterContestFixture(), entry: standingWith(golfLineup()), isMine: true },
  parameters: {
    inventory: [
      {
        piece: { EntryStandingBody },
        kind: 'composite',
        job: 'How one entry\'s picks in one slot are doing, for every kind of pick the API sends: a lineup, a pick\'em week, a survivor week or a bracket.',
        useWhen: 'An entry is opened, on its own page or under its leaderboard row.',
        notWhen: [
          { when: 'the board\'s rows open on it: they draw it themselves', use: { EntryRows } },
          { when: 'a bracket is picked or seated rather than read', use: { BracketView } },
        ],
        builtFrom: [{ LineupTable }, { BracketView }],
      },
    ],
  },
} satisfies GalleryMeta<typeof BodyStory>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A lineup, in its sport's columns. */
export const Lineup: Story = {};

/** A pick'em week: each game, the pick and what it earned. */
export const PickEmWeek: Story = { args: { contest: pickEmBoardContestFixture({ status: 'ACTIVE' }), entry: standingWith(pickEmPicks({ tiebreakerValue: 41 })) } };

/** A survivor week: the team picked and how its game went. */
export const SurvivorWeek: Story = { args: { contest: pickEmBoardContestFixture({ status: 'ACTIVE', contestType: 'SURVIVOR' }), entry: standingWith(survivorPicks()) } };

/** A whole bracket, with its tiebreaker. */
export const Bracket: Story = { args: { contest: bracketContestFixture({ status: 'ACTIVE' }), entry: bracketStandingFixture() } };

/** Nothing to show yet, said in a line. */
export const NoPicks: Story = { args: { entry: standingWith(rosterPicks({ picks: [] })) } };
