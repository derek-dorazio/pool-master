import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation, useNavigationType } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContestDetailDto, ContestEntrySummaryDto } from '@/lib/api';
import { Toaster } from '@/features/shared/ui';
import { setDeviceWidth } from '@/test/device-color-scheme';
import { bindApiMocks } from '@/test/msw-api';
import { listedEntryFixture, openContestFixture, openEntriesFixture, ownEntryFixture } from '../test/entry-list-fixtures';
import { NFL_TEAMS, pickEmBoardContestFixture, pickEmWeekFixture, week1Games, weekPick } from '../test/pick-em-fixtures';
import { EntryList } from './entry-list';

const mocks = vi.hoisted(() => ({ entry: vi.fn(), games: vi.fn(), list: vi.fn(), withdraw: vi.fn() }));

bindApiMocks({ getContestEntry: mocks.entry, getGamePicks: mocks.games, listContestEntries: mocks.list, withdrawContestEntry: mocks.withdraw });

/** A phone is what a test draws by default: there a row's second action is in its "⋯" menu. */
const DESKTOP = 1280;
const NO_ACCESS = { error: { error: { code: 'FORBIDDEN', kind: 'NO_ACCESS', message: 'Not yours.' } }, status: 403 };
const BOOM = { error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Boom' } }, status: 500 };

function Address() {
  const { pathname, search } = useLocation();
  return <output data-testid="address">{`${pathname}${search}|${useNavigationType()}`}</output>;
}

function drawList({ contest = openContestFixture(), listed = openEntriesFixture(), search = '', answer = { data: { entries: listed, enteredTeamCount: listed.length, leagueTeamCount: 10 } } }: { answer?: object; contest?: ContestDetailDto; listed?: ContestEntrySummaryDto[]; search?: string } = {}) {
  mocks.list.mockResolvedValue(answer);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[`/league/BIGDAWGS/contests/contest-1${search}`]}>
        <EntryList contest={contest} leagueCode="BIGDAWGS" />
        <Address />
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

const row = (id: string) => screen.findByTestId(`contest-board-entry-${id}`);
const toggle = (id: string) => screen.findByTestId(`contest-board-entry-toggle-${id}`);

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.entry.mockResolvedValue({ data: { contestId: 'contest-1', entry: ownEntryFixture(openContestFixture()) } });
});

describe('EntryList — what each row says', () => {
  it('says nothing about submitting in a random draw, where a member who has joined has nothing to submit', async () => {
    drawList({ contest: openContestFixture({ membersPick: false }) });

    expect(await screen.findByText('Birdie Hunters 2')).toBeVisible();
    expect(screen.queryByText('Not submitted')).not.toBeInTheDocument();
    expect(screen.queryByText('Submitted')).not.toBeInTheDocument();
  });

  it('marks the viewer\'s own entries Yours with whether each one\'s picks are in, and says nothing of another team\'s but its name and team', async () => {
    drawList();

    expect(await row('entry-1')).toHaveTextContent(/Birdie Hunters.*Yours.*Submitted.*Team 1/);
    expect(await row('entry-2')).toHaveTextContent(/Birdie Hunters 2.*Yours.*Not submitted.*Team 2/);
    const theirs = await row('entry-3');
    expect(theirs).toHaveTextContent(/Chalk Talk.*Team 3/);
    expect(theirs).not.toHaveTextContent(/Yours|submitted/i);
    expect(screen.queryByTestId('contest-board-entry-toggle-entry-3')).not.toBeInTheDocument();
  });

  it('names a one-pick contest\'s current pick by its slot, in the short name where there is one, and opens no row', async () => {
    const contest = openContestFixture({ board: 'SURVIVOR', myEntryIds: ['entry-1', 'entry-2'] });
    const { contestSeasonSlotId } = contest.coveredSlots[0];
    drawList({ contest, listed: [
      listedEntryFixture(1, 'One', 'SUBMITTED', { currentPick: { contestSeasonSlotId, team: 'Philadelphia Eagles', teamShortName: 'PHI' } }),
      listedEntryFixture(2, 'Two', 'SUBMITTED', { currentPick: { contestSeasonSlotId, team: 'Dallas Cowboys', teamShortName: null } }),
    ] });

    expect(await screen.findByTestId('contest-board-note-entry-1')).toHaveTextContent(/^Team 1 · .+: PHI$/);
    expect(screen.getByTestId('contest-board-note-entry-2')).toHaveTextContent(/^Team 2 · .+: Dallas Cowboys$/);
    expect(screen.queryByTestId('contest-board-entry-toggle-entry-1')).not.toBeInTheDocument();
  });
});

describe('EntryList — opening one of the viewer\'s own entries', () => {
  it('reads no entry while every row is closed, and that one entry by its id when its row is opened, with its picks and spend', async () => {
    const user = drawList();
    await row('entry-1');
    expect(mocks.entry).not.toHaveBeenCalled();

    await user.click(await toggle('entry-1'));

    expect(await screen.findByText('Scottie Scheffler')).toBeInTheDocument();
    expect(screen.getByTestId('contest-board-entry-held-entry-1')).toHaveTextContent('2 picks · $23,000 of $50,000');
    expect(mocks.entry).toHaveBeenCalledTimes(1);
    expect(mocks.entry).toHaveBeenCalledWith(expect.objectContaining({ path: { contestId: 'contest-1', entryId: 'entry-1' } }));
  });

  it('gives the spend alone in a contest with no cap, and only the count where picks have no price', async () => {
    const contest = openContestFixture();
    const [lineup] = ownEntryFixture(contest).lineups;
    mocks.entry.mockImplementation(({ path }: { path: { entryId: string } }) => Promise.resolve({ data: { contestId: 'contest-1', entry: ownEntryFixture(contest, {
      id: path.entryId, lineups: [{ ...lineup, spend: path.entryId === 'entry-1' ? { spent: 23000, salaryCap: null } : null }],
    }) } }));
    const user = drawList({ contest });

    await user.click(await toggle('entry-1'));
    await user.click(await toggle('entry-2'));

    expect(await screen.findByTestId('contest-board-entry-held-entry-1')).toHaveTextContent(/^2 picks · \$23,000$/);
    expect(await screen.findByTestId('contest-board-entry-held-entry-2')).toHaveTextContent(/^2 picks$/);
  });

  it('gives the spend of the event shown, in a contest with more than one', async () => {
    const contest = openContestFixture();
    const [lineup] = ownEntryFixture(contest).lineups;
    mocks.entry.mockResolvedValue({ data: { contestId: 'contest-1', entry: ownEntryFixture(contest, { lineups: [{ ...lineup, sportEventId: 'event-0', spend: { spent: 48000, salaryCap: 60000 } }, lineup] }) } });
    const user = drawList({ contest });

    await user.click(await toggle('entry-1'));

    expect(await screen.findByTestId('contest-board-entry-held-entry-1')).toHaveTextContent(/^2 picks · \$23,000 of \$50,000$/);
  });

  it('shows a lineup in the API\'s order with the value the API says it shows, and leaves out picks in the contest\'s other events', async () => {
    const contest = openContestFixture();
    const whole = ownEntryFixture(contest);
    const [scottie, rory] = whole.lineups[0].picks;
    mocks.entry.mockResolvedValue({ data: { contestId: 'contest-1', entry: { ...whole, lineupValue: 'TIER', lineups: [
      { sportEventId: 'event-0', spend: null, picks: [{ ...rory, pickId: 'pick-9', participantId: 'participant-9', participantName: 'Jon Rahm', sportEventId: 'event-0' }] },
      { sportEventId: 'event-1', spend: null, picks: [{ ...rory, price: null, tierNumber: 2 }, { ...scottie, price: null, tierNumber: 1 }] },
    ] } } });
    const user = drawList({ contest });

    await user.click(await toggle('entry-1'));

    expect((await screen.findAllByTestId(/^contest-entry-pick-entry-1-participant/)).map((pick) => pick.textContent)).toEqual(['Rory McIlroy2', 'Scottie Scheffler1']);
    expect(screen.getByTestId('contest-entry-picks-head-entry-1')).toHaveTextContent(/^GolferTier$/);
    expect(within(screen.getByTestId('contest-entry-picks-entry-1')).getAllByRole('columnheader').map((heading) => heading.textContent)).toEqual(['Golfer', 'Tier']);
    expect(screen.queryByText('Jon Rahm')).not.toBeInTheDocument();
  });

  it('shows a random draw entry\'s drawn picks by name, with nothing beside them', async () => {
    const contest = openContestFixture({ membersPick: false });
    const whole = ownEntryFixture(contest);
    const picks = whole.lineups[0].picks.map((pick) => ({ ...pick, price: null, tierNumber: null }));
    mocks.entry.mockResolvedValue({ data: { contestId: 'contest-1', entry: { ...whole, lineupValue: null, lineups: [{ sportEventId: 'event-1', picks, spend: null }] } } });
    const user = drawList({ contest });

    await user.click(await toggle('entry-1'));

    expect((await screen.findAllByTestId(/^contest-entry-pick-entry-1-participant/)).map((pick) => pick.textContent)).toEqual(['Scottie Scheffler', 'Rory McIlroy']);
    // One column, the name's: no empty heading and no empty cell beside it.
    expect(within(screen.getByTestId('contest-entry-picks-entry-1')).getAllByRole('columnheader').map((heading) => heading.textContent)).toEqual(['Golfer']);
    expect(within(screen.getByTestId('contest-entry-pick-entry-1-participant-1')).getAllByRole('cell')).toHaveLength(1);
  });

  it('says once that an entry opened before any pick is made has none yet, with no count above it', async () => {
    mocks.entry.mockResolvedValue({ data: { contestId: 'contest-1', entry: ownEntryFixture(openContestFixture(), { picksCount: 0, lineups: [], lineupValue: null }) } });
    const user = drawList();

    await user.click(await toggle('entry-1'));

    expect(await screen.findByText('No picks yet.')).toBeInTheDocument();
    expect(screen.queryByText('0 picks')).not.toBeInTheDocument();
  });

  it('says an entry could not be read, with Try again, rather than that it has no picks', async () => {
    mocks.entry.mockResolvedValueOnce(BOOM);
    const user = drawList();

    await user.click(await toggle('entry-1'));
    await user.click(await screen.findByRole('button', { name: 'Try again' }));

    expect(await screen.findByText('Scottie Scheffler')).toBeInTheDocument();
  });

  it('says under each game of an opened pick\'em entry when it kicks off, or that its time is still to be set', async () => {
    mocks.games.mockResolvedValue({ data: pickEmWeekFixture({ games: week1Games({ 2: { pick: weekPick(NFL_TEAMS.chiefs) }, 3: { pick: null, kickoffScheduled: false } }) }) });
    const user = drawList({ contest: pickEmBoardContestFixture({ myEntryIds: ['entry-1'] }) });

    await user.click(await toggle('entry-1'));

    const [game, pick] = within(await screen.findByTestId('contest-entry-pick-entry-1-match-2')).getAllByRole('cell');
    expect(game).toHaveTextContent(/\d{1,2}\/\d{1,2}\/\d{4}/);
    expect(pick).toHaveTextContent(/^KC$/);
    expect(within(screen.getByTestId('contest-entry-pick-entry-1-match-3')).getAllByRole('cell')[0]).toHaveTextContent('Time to be set');
  });

  it('opens a pick\'em entry to its week\'s games with the team picked in each, a dash where none is yet, reading those alone', async () => {
    mocks.games.mockResolvedValue({ data: pickEmWeekFixture({ games: week1Games({ 2: { pick: weekPick(NFL_TEAMS.chiefs) }, 3: { pick: null } }) }) });
    const user = drawList({ contest: pickEmBoardContestFixture({ myEntryIds: ['entry-1'] }) });

    await user.click(await toggle('entry-1'));

    expect(await screen.findByTestId('contest-entry-pick-value-entry-1-match-2')).toHaveTextContent(/^KC$/);
    expect(screen.getByTestId('contest-entry-pick-value-entry-1-match-3')).toHaveTextContent(/^—$/);
    expect(within(screen.getByTestId('contest-entry-picks-entry-1')).getAllByRole('columnheader').map((heading) => heading.textContent)).toEqual(['Game', 'Your pick']);
    expect(mocks.games).toHaveBeenCalledTimes(1);
    expect(mocks.entry).not.toHaveBeenCalled();
  });

  it('says a pick\'em entry\'s games could not be read, not an empty row', async () => {
    mocks.games.mockResolvedValue(NO_ACCESS);
    const user = drawList({ contest: pickEmBoardContestFixture({ myEntryIds: ['entry-1'] }) });

    await user.click(await toggle('entry-1'));

    expect(await screen.findByText(/We couldn't load your entry/)).toBeInTheDocument();
  });

  it('opens the viewer\'s entry a link names once and scrolls to it, and drops it from the address when it is closed', async () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => undefined);
    const user = drawList({ search: '?entry=entry-2' });
    expect(await toggle('entry-2')).toHaveAttribute('aria-expanded', 'true');
    expect(await toggle('entry-1')).toHaveAttribute('aria-expanded', 'false');
    expect(scroll.mock.contexts).toEqual([screen.getByTestId('contest-board-entry-entry-2')]);
    scroll.mockRestore();

    await user.click(await toggle('entry-2'));

    expect(await toggle('entry-2')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('address')).toHaveTextContent('/league/BIGDAWGS/contests/contest-1|REPLACE');
  });

  it('opens nothing for another team\'s entry a link names, whose picks are hidden until the lock', async () => {
    drawList({ search: '?entry=entry-3' });

    expect(await toggle('entry-1')).toHaveAttribute('aria-expanded', 'false');
    expect(mocks.entry).not.toHaveBeenCalled();
  });
});

describe('EntryList — an entry\'s actions', () => {
  beforeEach(() => {
    setDeviceWidth(DESKTOP);
  });

  it('links Edit to the entry\'s pick screen and offers Withdraw, on the viewer\'s own rows alone', async () => {
    drawList();

    expect(await screen.findByTestId('contest-board-edit-entry-entry-1')).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-1/entries/entry-1');
    expect(screen.getByTestId('contest-board-edit-entry-entry-1')).toHaveAttribute('data-action', 'edit-picks');
    expect(screen.getByTestId('contest-board-withdraw-entry-entry-1')).toHaveAttribute('data-action', 'withdraw');
    expect(screen.queryByTestId('contest-board-edit-entry-entry-3')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-board-withdraw-entry-entry-3')).not.toBeInTheDocument();
  });

  it('folds Withdraw on a phone into a "⋯" that names the entry', async () => {
    setDeviceWidth(390);
    const user = drawList();

    await user.click(await screen.findByRole('button', { name: 'More actions for Birdie Hunters 2' }));

    expect(screen.getByRole('menuitem', { name: 'Withdraw' })).toBeInTheDocument();
  });

  it('offers neither once the API says the viewer\'s entries can no longer change', async () => {
    drawList({ contest: openContestFixture({ canWithdraw: false }) });

    await row('entry-1');
    expect(screen.queryByTestId('contest-board-edit-entry-entry-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-board-withdraw-entry-entry-1')).not.toBeInTheDocument();
  });

  it('withdraws the entry pressed and no other, after a question naming it, and reads the list again', async () => {
    mocks.withdraw.mockResolvedValue({ data: undefined, status: 204 });
    const user = drawList();

    await user.click(await screen.findByTestId('contest-board-withdraw-entry-entry-2'));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Birdie Hunters 2');
    expect(mocks.withdraw).not.toHaveBeenCalled();
    mocks.list.mockResolvedValue({ data: { entries: openEntriesFixture().filter(({ id }) => id !== 'entry-2'), enteredTeamCount: 2, leagueTeamCount: 10 } });
    await user.click(within(dialog).getByRole('button', { name: 'Withdraw' }));

    await waitFor(() => expect(screen.queryByTestId('contest-board-entry-entry-2')).not.toBeInTheDocument());
    expect(mocks.withdraw).toHaveBeenCalledTimes(1);
    expect(mocks.withdraw).toHaveBeenCalledWith(expect.objectContaining({ path: { contestId: 'contest-1', entryId: 'entry-2' } }));
  });

  it('gives the keyboard to the words that say nobody is in once the only entry is withdrawn', async () => {
    mocks.withdraw.mockResolvedValue({ data: undefined, status: 204 });
    const user = drawList({ listed: openEntriesFixture().filter(({ id }) => id === 'entry-1') });

    await user.click(await screen.findByTestId('contest-board-withdraw-entry-entry-1'));
    mocks.list.mockResolvedValue({ data: { entries: [], enteredTeamCount: 0, leagueTeamCount: 10 } });
    await user.click(await screen.findByTestId('contest-board-withdraw-entry-entry-1-confirm'));

    expect(await screen.findByText('No entries yet')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('contest-board-entries-empty')).toHaveFocus());
  });
});

describe('EntryList — a withdrawal not made', () => {
  beforeEach(() => {
    setDeviceWidth(DESKTOP);
  });

  it('says why inside the question when the API refuses, and keeps it open', async () => {
    mocks.withdraw.mockResolvedValue({ error: { error: { code: 'CONTEST_ENTRY_LOCKED', kind: 'CONFLICT', message: 'Entries are locked.' } }, status: 409 });
    const user = drawList();

    await user.click(await screen.findByTestId('contest-board-withdraw-entry-entry-1'));
    await user.click(await screen.findByTestId('contest-board-withdraw-entry-entry-1-confirm'));

    expect(await screen.findByTestId('contest-board-withdraw-entry-entry-1-dialog-error')).toHaveTextContent('Contest entries can only be changed before the contest starts.');
    expect(screen.getByTestId('contest-board-withdraw-entry-entry-1-confirm')).toBeInTheDocument();
  });

  it('withdraws nothing on Cancel', async () => {
    const user = drawList();

    await user.click(await screen.findByTestId('contest-board-withdraw-entry-entry-1'));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mocks.withdraw).not.toHaveBeenCalled();
  });
});

describe('EntryList — nobody in yet', () => {
  it('offers the first entry while the API says the viewer can start one', async () => {
    drawList({ contest: openContestFixture({ myEntryIds: [], canWithdraw: false }), listed: [] });

    expect(await screen.findByText('No entries yet')).toBeInTheDocument();
    expect(screen.getByTestId('contest-board-empty-start-entry')).toBeInTheDocument();
  });

  it('only says so when the API refuses the viewer an entry', async () => {
    drawList({ contest: openContestFixture({ myEntryIds: [], canWithdraw: false, entryRefusal: 'NO_TEAM' }), listed: [] });

    expect(await screen.findByText('No entries yet')).toBeInTheDocument();
    expect(screen.queryByTestId('contest-board-empty-start-entry')).not.toBeInTheDocument();
  });

  it('says the entries could not be read, never that there are none', async () => {
    drawList({ answer: BOOM });

    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.queryByText('No entries yet')).not.toBeInTheDocument();
  });
});
