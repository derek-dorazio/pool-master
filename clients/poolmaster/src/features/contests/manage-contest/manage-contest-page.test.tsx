import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { apiSuccess, buildLeague, buildLeagueMembership, getLeagueByCodeData } from '@/features/leagues/test/fixtures';
import { buildPlanEntitlements } from '@/features/plans/test/fixtures';
import { buildContest, buildManagedContest } from '../test/contest-admin-fixtures';
import {
  bindManageContestMocks,
  buildExpansion,
  manageContestMocks,
  primeBracketMocks,
  primeMocks,
  renderAt,
} from '../test/manage-contest-scene';

bindManageContestMocks();
const {
  expandContest: expandContestMock,
  getContestExpansion: getContestExpansionMock,
  grantContestExpansion: grantContestExpansionMock,
  getContestConfiguration: getContestConfigurationMock,
  getLeagueByCode: getLeagueByCodeMock,
  getContest: getContestMock,
} = manageContestMocks;

describe('Commissioner tools › Contests › one contest', () => {
  it('leads a contest not yet open with its readiness checks and Open to league, then its settings as rows', async () => {
    primeMocks();

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const card = within(await screen.findByTestId('contest-status-card'));
    expect(card.getByText('Ready to open to the league')).toBeInTheDocument();
    expect(card.getByTestId('contest-readiness-field')).toHaveTextContent('89 golfers in 6 tiers');
    expect(card.getByTestId('contest-readiness-can-open')).toHaveAttribute('data-met', 'true');
    expect(card.getByTestId('contest-open-to-league')).toBeInTheDocument();
    expect(card.getByRole('button', { name: 'Preview contest entry' })).toBeEnabled();

    expect(screen.getByTestId('manage-contest-format')).toHaveTextContent('Tiered');
    expect(screen.getByTestId('manage-contest-rules')).toHaveTextContent('Pick 1 golfer from each of 6 tiers. The best 4 scores count.');
    expect(screen.getByTestId('manage-contest-entries-per-team')).toHaveTextContent('1');
    expect(screen.getByTestId('manage-contest-event-row')).toHaveTextContent('The Masters · Augusta National');
    expect(screen.getByTestId('manage-contest-edit')).toHaveAttribute('href', '/league/BIGDAWGS/admin/contests/contest-1/edit');
    expect(screen.getByTestId('contest-delete')).toHaveTextContent('Delete contest');
  });

  it('holds every change with the API\'s reason while the league takes none', async () => {
    primeMocks();
    getLeagueByCodeMock.mockResolvedValue(apiSuccess({
      ...getLeagueByCodeData(buildLeague({ planEntitlements: buildPlanEntitlements({ features: [] }) }), { membership: buildLeagueMembership() }),
      changeRefusal: 'LEAGUE_INACTIVE',
    }));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('manage-contest-edit')).toHaveAttribute('aria-disabled', 'true');
    for (const id of ['manage-contest-change-event', 'contest-delete']) expect(await screen.findByTestId(id)).toHaveAttribute('aria-disabled', 'true');
    expect(await screen.findByTestId('contest-expansion-expand-50')).toBeDisabled();
  });

  it('says the contest is not in the league when the contest read answers CONTEST_NOT_FOUND', async () => {
    primeMocks();
    getContestMock.mockResolvedValue({ error: { error: { code: 'CONTEST_NOT_FOUND', kind: 'NOT_FOUND', message: 'Contest not found' } } });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('manage-contest-not-found')).toHaveTextContent("This contest isn't in this league");
  });

  it('says the contest is not in the league when it belongs to another league', async () => {
    primeMocks();
    // The managed read is asked in this league, which another league's contest is not in.
    getContestConfigurationMock.mockResolvedValue({ error: { error: { code: 'CONTEST_NOT_FOUND', kind: 'NOT_FOUND', message: 'Contest not found' } } });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('manage-contest-not-found')).toHaveTextContent("This contest isn't in this league");
  });

  it('is named by the first event the contest has while its first slot still waits for one', async () => {
    const contest = buildContest();
    primeMocks({ contest: { ...contest, coveredSlots: contest.coveredSlots.map((slot) => ({ ...slot, sportEventId: null })) } });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('manage-contest-page-header')).toHaveTextContent('The Masters');
  });

  it('reads the one contest by id, never the league\'s contest list', async () => {
    primeMocks();

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('contest-open-to-league')).toBeInTheDocument();
    expect(getContestMock).toHaveBeenCalledWith(expect.objectContaining({ path: { contestId: 'contest-1' } }));
  });
});

describe('Commissioner tools › Contests › one contest › Entries', () => {
  it('says the entries could not load, in red with Try again, and reads them again on Try again', async () => {
    primeMocks();
    const loaded: unknown = await getContestExpansionMock();
    getContestExpansionMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } }, status: 500 });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const error = await screen.findByTestId('contest-expansion-error');
    getContestExpansionMock.mockResolvedValue(loaded);
    fireEvent.click(within(error).getByRole('button', { name: 'Try again' }));

    expect(await screen.findByTestId('contest-expansion-entries')).toHaveTextContent('12 of 20');
  });

  it('shows the entries against the cap and each larger size with its price, free while payments are off', async () => {
    primeMocks();

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('contest-expansion-entries')).toHaveTextContent('12 of 20');
    expect(screen.getByTestId('contest-expansion-offer-50')).toHaveTextContent('Up to 50');
    expect(screen.getByTestId('contest-expansion-offer-50')).toHaveTextContent('$10, free while payments are off');
    expect(screen.getByTestId('contest-expansion-offer-100')).toHaveTextContent('$20, free while payments are off');
    expect(screen.queryByTestId('contest-expansion-full')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-expansion-grant')).not.toBeInTheDocument();
  });

  it('expands a full contest to the size chosen and then shows the new cap', async () => {
    primeMocks({ expansion: buildExpansion({ entryCount: 20 }) });
    const expanded = buildExpansion({
      entriesPerContest: 50,
      entryCount: 20,
      expandedTo: 50,
      offers: [{ entriesPerContest: 100, priceCents: 1000 }],
    });
    expandContestMock.mockResolvedValue(apiSuccess(expanded));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('contest-expansion-full')).toHaveTextContent('This contest is full at 20 entries.');
    getContestExpansionMock.mockResolvedValue(apiSuccess(expanded));
    fireEvent.click(screen.getByTestId('contest-expansion-expand-50'));

    await waitFor(() => expect(expandContestMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1', contestId: 'contest-1' },
      body: { entriesPerContest: 50 },
    })));
    expect(await screen.findByTestId('contest-expansion-expanded-to')).toHaveTextContent('50 entries');
    expect(screen.getByTestId('app-toast')).toHaveTextContent('Contest expanded to 50 entries');
    expect(screen.getByTestId('contest-expansion-entries')).toHaveTextContent('20 of 50');
    expect(screen.queryByTestId('contest-expansion-full')).not.toBeInTheDocument();
  });

  it('keeps Expand off and says paying is not available yet while payments are on', async () => {
    primeMocks({ expansion: buildExpansion({ paymentsEnabled: true }) });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('contest-expansion-offer-50')).toHaveTextContent('$10');
    expect(screen.getByTestId('contest-expansion-offer-50')).not.toHaveTextContent('free while payments are off');
    expect(screen.getByTestId('contest-expansion-expand-50')).toBeDisabled();
    expect(screen.getByTestId('contest-expansion-checkout-unavailable')).toHaveTextContent('Paying for an expansion isn\'t available yet.');
  });

  it('shows the reason when an expansion is refused', async () => {
    primeMocks();
    expandContestMock.mockResolvedValue({
      error: { error: { code: 'CONTEST_EXPANSION_CLOSED', kind: 'CONFLICT', message: 'server sentence' } },
      status: 409,
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    fireEvent.click(await screen.findByTestId('contest-expansion-expand-50'));

    expect(await screen.findByTestId('contest-expansion-expand-error')).toHaveTextContent('can no longer be expanded');
  });

  it('lets a root admin give any size free with a reason, and sends nothing until both are filled', async () => {
    primeMocks({ isRootAdmin: true });
    grantContestExpansionMock.mockResolvedValue(apiSuccess(buildExpansion({ entriesPerContest: 75, expandedTo: 75 })));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    await screen.findByTestId('contest-expansion-grant');
    fireEvent.change(screen.getByTestId('contest-expansion-grant-entries'), { target: { value: '75' } });
    expect(screen.getByTestId('contest-expansion-grant-submit')).toBeDisabled();
    fireEvent.change(screen.getByTestId('contest-expansion-grant-reason'), { target: { value: 'Charity pool' } });
    fireEvent.click(screen.getByTestId('contest-expansion-grant-submit'));

    await waitFor(() => expect(grantContestExpansionMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1', contestId: 'contest-1' },
      body: { entriesPerContest: 75, reason: 'Charity pool' },
    })));
    expect(await screen.findByTestId('app-toast')).toHaveTextContent('Contest expanded to 75 entries');
    expect(screen.getByTestId('contest-expansion-grant-entries')).toHaveValue(null);
    expect(screen.getByTestId('contest-expansion-grant-reason')).toHaveValue('');
  });
});

describe('Commissioner tools › Contests › one contest › Championships', () => {
  it('shows no cup weight on a contest, open or final, since every contest counts the same toward its cup', async () => {
    for (const status of ['OPEN', 'COMPLETED'] as const) {
      primeMocks({ contest: buildContest({ status }), managedContest: buildManagedContest({ status }) });

      const { unmount } = renderAt('/league/BIGDAWGS/admin/contests/contest-1');

      expect(await screen.findByTestId('manage-contest-page')).toBeInTheDocument();
      expect(screen.queryByTestId('manage-contest-championships')).not.toBeInTheDocument();
      expect(screen.queryByTestId('manage-contest-cup-weight')).not.toBeInTheDocument();
      unmount();
    }
  });
});

describe('Commissioner tools › Contests › one bracket contest', () => {
  it('reads a bracket\'s rules as the whole bracket, with the event\'s start as its close', async () => {
    primeBracketMocks();
    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    await waitFor(() => expect(screen.getByTestId('manage-contest-rules')).toHaveTextContent('Fill in the whole bracket before the first game'));
    expect(screen.getByTestId('contest-readiness-can-open')).toHaveAttribute('data-met', 'true');
    fireEvent.click(screen.getByTestId('contest-status-card-help'));
    expect(screen.getByTestId('contest-status-card-help-callout')).toHaveTextContent('members can enter until entries close, just before the opening tip-off');
  });
});
