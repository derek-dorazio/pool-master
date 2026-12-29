import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { MemoryRouter } from 'react-router';
import { ContestEntryStatus, ContestStatus, ContestType } from '@poolmaster/contract';
import { describe, expect, it } from 'vitest';
import type { ContestEntryPlaceDto, MyContestEntrySummaryDto } from '@/lib/api';
import { buildContest, buildContestSportEvent, myContestEntriesData } from './test/contest-admin-fixtures';
import { CurrentContestList } from './current-contest-list';

const CLOSES = '2026-04-10T12:00:00.000Z';
const onEvent = { sportEvents: [buildContestSportEvent({ startDate: CLOSES })] };

const notEntered = buildContest({ id: 'not-entered', name: 'NBA Finals Stars', status: ContestStatus.OPEN, ...onEvent });
const entered = buildContest({ id: 'entered', name: 'CFP Championship Stars', status: ContestStatus.OPEN, ...onEvent });
const enteredTwice = buildContest({ id: 'entered-twice', name: 'Rose Bowl Pick\'em', status: ContestStatus.OPEN, ...onEvent });
const draftEntry = buildContest({ id: 'draft-entry', name: 'PGA Budget', status: ContestStatus.OPEN, ...onEvent });
const entriesUsed = buildContest({ id: 'entries-used', name: 'Daytona Budget', status: ContestStatus.OPEN, ...onEvent });
const live = buildContest({ id: 'live', name: 'Week 12 Pick\'em', status: ContestStatus.ACTIVE });
const liveNotIn = buildContest({ id: 'live-not-in', name: 'NHL Playoffs pool', status: ContestStatus.ACTIVE });
const setUp = buildContest({ id: 'set-up', name: 'Super Bowl Squares', status: ContestStatus.DRAFT, sportEvents: [buildContestSportEvent({ startDate: '2027-01-20T12:00:00.000Z' })] });

type MyEntryFixture = Parameters<typeof myContestEntriesData>[0][number];

/** One of the viewer's entries as the API's my-entries row gives it: submitted, with entries left, unless told otherwise. */
function entry(contestId: string, id = `${contestId}-1`, overrides: Partial<MyContestEntrySummaryDto> = {}): MyEntryFixture {
  return { id, name: id, contestId, status: ContestEntryStatus.SUBMITTED, canAddEntry: true, ...overrides };
}

const myEntryRows: MyEntryFixture[] = [
  entry(entered.id),
  entry(enteredTwice.id, 'twice-1'),
  entry(enteredTwice.id, 'twice-2'),
  entry(draftEntry.id, 'draft-1', { status: ContestEntryStatus.DRAFT }),
  entry(entriesUsed.id, 'used-1', { canAddEntry: false }),
  entry(live.id),
];
const livePlace = { entryId: 'live-1', position: 3, displayPosition: '3' };

/** The week 2 slot of a live weekly contest, as the API names it on an entry it asks for picks. */
const WEEK_2: MyContestEntrySummaryDto['openPickSlot'] = { contestSeasonSlotId: 'contest-slot-event-1', weekNumber: 2, status: ContestEntryStatus.DRAFT };

function myEntries(rows: readonly MyEntryFixture[], places: Parameters<typeof myContestEntriesData>[1] = [livePlace], state: 'ready' | 'loading' = 'ready') {
  return { entries: myContestEntriesData(rows, places).entries, state };
}

function drawList(props: Partial<ComponentProps<typeof CurrentContestList>> = {}) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <CurrentContestList
          contests={[notEntered, entered, enteredTwice, draftEntry, entriesUsed, live, liveNotIn, setUp]}
          emptyBody="Nothing current."
          hasTeam
          leagueCode="BIGDAWGS"
          myEntries={myEntries(myEntryRows)}
          testIdPrefix="list"
          {...props}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function row(contestId: string) {
  return within(screen.getByTestId(`list-${contestId}`));
}

describe('CurrentContestList', () => {
  it('lists the contests in the order it is given', () => {
    drawList({ contests: [live, notEntered, setUp] });

    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      expect.stringContaining('Week 12 Pick\'em'),
      expect.stringContaining('NBA Finals Stars'),
      expect.stringContaining('Super Bowl Squares'),
    ]);
  });

  it('opens every row\'s contest page from the row itself: beside its buttons, or the whole row when it has none', () => {
    drawList();

    expect(screen.getByTestId('list-not-entered-link')).toHaveAttribute('href', '/league/BIGDAWGS/contests/not-entered');
    expect(screen.getByTestId('list-live')).toHaveAttribute('href', '/league/BIGDAWGS/contests/live');
  });

  it('offers Make your picks on an open contest the viewer is not in, with when it closes and no count of entries', () => {
    drawList();

    expect(row('not-entered').getByRole('button', { name: 'Make your picks' })).toBeInTheDocument();
    expect(screen.getByTestId('list-not-entered-status')).toHaveTextContent(/^Open·closes [^·]*Apr 10, 2026[^·]*$/);
  });

  it('says an open contest closes at the lock the API sends, never its first game\'s start', () => {
    const lockedEarly = buildContest({ id: 'locked-early', name: 'Week 1 Survivor', status: ContestStatus.OPEN, ...onEvent, locksAt: '2026-04-08T12:00:00.000Z' });
    drawList({ contests: [lockedEarly] });

    expect(screen.getByTestId('list-locked-early-status')).toHaveTextContent(/closes .*Apr 8, 2026/);
    expect(screen.getByTestId('list-locked-early-status')).not.toHaveTextContent(/Apr 10/);
  });

  it('offers Join the draw, not Make your picks, on an open sweepstakes the viewer is not in, since its draw deals the picks', () => {
    const sweepstakes = buildContest({ id: 'sweeps', name: 'Masters Sweepstakes', status: ContestStatus.OPEN, contestType: ContestType.RANDOM_DRAW, membersPick: false, ...onEvent });
    drawList({ contests: [sweepstakes] });

    expect(row('sweeps').getByRole('button', { name: 'Join the draw' })).toBeInTheDocument();
    expect(row('sweeps').queryByRole('button', { name: 'Make your picks' })).not.toBeInTheDocument();
  });

  it('offers Edit picks to the one entry\'s pick screen and Add entry once the viewer is in', () => {
    drawList();

    expect(row('entered').getByRole('link', { name: 'Edit picks' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/entered/entries/entered-1');
    expect(row('entered').getByRole('button', { name: 'Add entry' })).toBeInTheDocument();
  });

  it('sends Edit picks to the contest page, and counts the entries, when the viewer has more than one', () => {
    drawList();

    expect(row('entered-twice').getByRole('link', { name: 'Edit picks' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/entered-twice');
    expect(screen.getByTestId('list-entered-twice-status')).toHaveTextContent('Your 2 entries');
  });

  it('offers Finish your picks while the viewer\'s entry is not submitted', () => {
    drawList();

    expect(row('draft-entry').getByRole('link', { name: 'Finish your picks' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/draft-entry/entries/draft-1');
  });

  it('still offers Make your picks on an open contest that is full, since a list row does not say a contest is full', () => {
    const fullContest = buildContest({ id: 'full', name: 'Masters Budget', status: ContestStatus.OPEN, entriesPerContest: 3, allEntryCount: 3, isFull: true, ...onEvent });
    drawList({ contests: [fullContest] });

    expect(row('full').getByRole('button', { name: 'Make your picks' })).toBeInTheDocument();
    expect(row('full').queryByText('Full')).not.toBeInTheDocument();
  });

  it('keeps Edit picks but drops Add entry once the API answers the team has no entries left', () => {
    drawList();

    expect(row('entries-used').getByRole('link', { name: 'Edit picks' })).toBeInTheDocument();
    expect(row('entries-used').queryByRole('button', { name: 'Add entry' })).not.toBeInTheDocument();
  });

  it('shows the viewer\'s place on a live contest without how many are in it, and no button', () => {
    drawList();

    expect(screen.getByTestId('list-live-status')).toHaveTextContent(/^Live·you're 3rd$/);
    expect(row('live').queryByRole('button')).not.toBeInTheDocument();
  });

  it('offers Make week 2 picks beside the place on a live weekly contest whose week 2 asks the entry for picks, to the entry\'s pick screen', () => {
    const survivor = { ...live, contestType: ContestType.SURVIVOR };
    drawList({ contests: [survivor], myEntries: myEntries([entry(live.id, 'live-1', { openPickSlot: WEEK_2 })]) });

    expect(row('live').getByRole('link', { name: 'Make week 2 picks' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/live/entries/live-1');
    expect(screen.getByTestId('list-live-status')).toHaveTextContent(/^Live·you're 3rd$/);
  });

  it('offers Edit picks on a live weekly contest once the entry has submitted the week taking picks', () => {
    drawList({ contests: [live], myEntries: myEntries([entry(live.id, 'live-1', { openPickSlot: { ...WEEK_2, status: ContestEntryStatus.SUBMITTED } })]) });

    expect(row('live').getByRole('link', { name: 'Edit picks' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/live/entries/live-1');
  });

  it('shows only Live on a live contest the viewer is not in', () => {
    drawList();

    expect(screen.getByTestId('list-live-not-in-status')).toHaveTextContent(/^Live$/);
  });

  it('says Set up and when it starts on a set-up contest, with no action', () => {
    drawList();

    expect(screen.getByTestId('list-set-up-status')).toHaveTextContent(/^Set up·starts .*Jan 20, 2027/);
    expect(screen.queryByTestId('list-set-up-actions')).not.toBeInTheDocument();
  });

  it('asks a viewer without a team to create one instead of offering picks', () => {
    drawList({ hasTeam: false });

    expect(screen.getByTestId('list-not-entered-note')).toHaveTextContent('Create your team to enter.');
    expect(row('not-entered').queryByRole('button')).not.toBeInTheDocument();
  });

  it('asks only the entry the API names an open week on for week 2 picks, and asks nothing when it names none', () => {
    const out = entry(live.id, 'live-out', { openPickSlot: null });
    const stillIn = entry(live.id, 'live-in', { openPickSlot: WEEK_2 });
    const places: ContestEntryPlaceDto[] = [
      { entryId: out.id, position: 4, tied: false, displayPosition: '4', isOut: true },
      { entryId: stillIn.id, position: 1, tied: false, displayPosition: '1', isOut: false },
    ];

    const { unmount } = drawList({ contests: [live], myEntries: myEntries([out, stillIn], places) });
    expect(row('live').getByRole('link', { name: 'Make week 2 picks' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/live/entries/live-in');
    unmount();

    drawList({ contests: [live], myEntries: myEntries([out], places) });
    expect(row('live').queryByRole('link', { name: 'Make week 2 picks' })).not.toBeInTheDocument();
  });

  it('offers no picks while the viewer\'s entries are still loading, so it never starts a second entry', () => {
    drawList({ myEntries: myEntries([], [], 'loading') });

    expect(screen.getByTestId('list-entered-note')).toHaveTextContent('Checking your entry...');
    expect(row('entered').queryByRole('button')).not.toBeInTheDocument();
  });

  it('tints and scrolls to the contest the viewer came from', () => {
    drawList({ focusContestId: 'live' });

    expect(screen.getByTestId('list-live')).toHaveAttribute('data-highlighted', 'true');
  });

  it('says so in one italic line when there is nothing to list', () => {
    drawList({ contests: [] });

    expect(screen.getByTestId('list-empty')).toHaveTextContent('Nothing current.');
  });
});
