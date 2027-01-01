import type { StoryObj } from '@storybook/react-vite';
import { ContestEntryStatus, ContestStatus } from '@poolmaster/contract';
import { LinkButton, ListPage, SectionCard } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { buildContest, buildContestSportEvent, myContestEntriesData } from '../test/contest-admin-fixtures';
import { ContestRow, CurrentContestList, StartEntryButton } from './index';

const sportEvents = [buildContestSportEvent({ startDate: '2027-02-14T18:00:00.000Z' })];
const notEntered = buildContest({ id: 'not-entered', name: 'Daytona 500 Budget', status: ContestStatus.OPEN, sportEvents });
const draw = buildContest({ id: 'draw', name: 'Masters Sweepstakes', status: ContestStatus.OPEN, membersPick: false, sportEvents });
const entered = buildContest({ id: 'entered', name: 'Rose Bowl Pick\'em', status: ContestStatus.OPEN, sportEvents });
const live = buildContest({ id: 'live', name: 'NFL Survivor', status: ContestStatus.ACTIVE });
const setUp = buildContest({ id: 'set-up', name: 'Super Bowl Squares', status: ContestStatus.DRAFT, sportEvents });

const { entries } = myContestEntriesData([
  { id: 'entry-1', name: 'Sharks 1', contestId: entered.id, status: ContestEntryStatus.SUBMITTED, addEntryRefusal: null },
  { id: 'entry-2', name: 'Sharks 1', contestId: live.id, status: ContestEntryStatus.SUBMITTED, openPickSlot: { contestSeasonSlotId: 'slot-2', weekNumber: 2, status: ContestEntryStatus.DRAFT } },
]);

const meta = {
  title: 'Contests/CurrentContestList',
  component: CurrentContestList,
  decorators: [(Story) => <SectionCard title="More contests"><Story /></SectionCard>],
  args: {
    contests: [notEntered, draw, entered, live, setUp],
    emptyBody: 'No open or live contests.',
    hasTeam: true,
    leagueCode: 'BIGDAWGS',
    myEntries: { entries, state: 'ready' },
    testIdPrefix: 'story-contest',
  },
  parameters: {
    inventory: [
      {
        piece: { CurrentContestList },
        kind: 'composite',
        job: 'A league\'s current contests in the order the API lists them, one row shape for every state: the contest\'s status and date, and the viewer\'s next step in it (make picks, join the draw, edit picks, add an entry, this week\'s picks). It is a section card\'s body, and says one line when there are none.',
        useWhen: 'A member\'s page lists the contests they can act on now.',
        notWhen: [
          { when: 'the contests are finished, or the list only links to them', use: { ContestRow } },
          { when: 'a commissioner manages the contests, with search and filters', use: { ListPage } },
        ],
        builtFrom: [{ SectionCard }, { StartEntryButton }, { LinkButton }],
      },
    ],
  },
} satisfies GalleryMeta<typeof CurrentContestList>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Each state once: not entered, a draw, entered, live with a week to pick, and being set up. */
export const EveryState: Story = {};

/** A viewer with no team is told to create one. */
export const NoTeam: Story = { args: { contests: [notEntered], hasTeam: false, myEntries: { entries: [], state: 'ready' } } };

/** Until the viewer's entries are known, no row offers to start one. */
export const CheckingEntries: Story = { args: { contests: [notEntered], myEntries: { entries: [], state: 'loading' } } };

/** Nothing to list. */
export const Empty: Story = { args: { contests: [] } };
