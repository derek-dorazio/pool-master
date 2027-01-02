import type { ComponentProps } from 'react';
import type { StoryObj } from '@storybook/react-vite';
import { DetailsPeek, EnumBadge, SectionCard, SimpleTable } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { ContestPageScene } from '../test/contest-page-scene';
import { compositeLineup, golfLineup, knockoutLineup, raceLineup, rosterContestFixture } from '../test/leaderboard-fixtures';
import { EntryStandingBody, LineupTable } from './index';

function LineupStory(props: ComponentProps<typeof LineupTable>) {
  return <ContestPageScene contest={rosterContestFixture({ sport: props.sport })} picks={props.lineup}><LineupTable {...props} /></ContestPageScene>;
}

const meta = {
  title: 'Contests/LineupTable',
  component: LineupStory,
  args: { entryId: 'entry-1', eventId: 'event-1', lineup: golfLineup(), participant: 'golfer', sport: 'GOLF' },
  parameters: {
    inventory: [
      {
        piece: { LineupTable },
        kind: 'composite',
        job: 'One entry\'s lineup as the API scored it: each pick\'s place, name and total, then the columns its scoring family has, with a line under them for what the cells need explained. On a phone the place and name stay put while the rest scrolls sideways.',
        useWhen: 'A lineup\'s picks are shown with their scores.',
        notWhen: [
          { when: 'an entry of any kind is opened, not a lineup alone', use: { EntryStandingBody } },
          { when: 'the rows are not an entry\'s picks', use: { SimpleTable } },
        ],
        builtFrom: [{ DetailsPeek }, { EnumBadge }],
      },
    ],
  },
} satisfies GalleryMeta<typeof LineupStory>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Golf: holes through, then each round. A pick out of the count is struck through; a round not played counts at a set score. */
export const Golf: Story = {};

/** A race: each runner's finish, provisional until official. */
export const Race: Story = { args: { lineup: raceLineup(), participant: 'horse', sport: 'HORSE_RACING' } };

/** Teams in a knockout: wins (press one for its games), the upset bonus and each team's standing. */
export const Knockout: Story = { args: { lineup: knockoutLineup(), participant: 'team', sport: 'BASKETBALL' } };

/** Players scored on their stats: games played, the stats under each name, and what the lineup cost. */
export const PlayerStats: Story = { args: { lineup: compositeLineup(), participant: 'player', sport: 'FOOTBALL' } };

/** On a card: the pinned place and name are filled as the card is (`--surface-fill`), not as the page is. */
export const OnACard: Story = {
  render: (args) => <SectionCard testId="lineup-card" title="Picks"><LineupStory {...args} /></SectionCard>,
};
