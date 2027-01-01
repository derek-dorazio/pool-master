import { ContestType } from '@poolmaster/contract';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { apiSuccess } from '@/features/leagues/test/fixtures';
import { buildContest, buildManagedContest } from '../test/contest-admin-fixtures';
import {
  BRACKET_SCORING,
  CURRENT_START,
  GOLF_SCORING,
  SQUARES_SCORING,
  bindManageContestMocks,
  contestStart,
  manageContestMocks,
  primeMocks,
  renderAt,
} from '../test/manage-contest-scene';

bindManageContestMocks();
const {
  setContestCoverage: setContestCoverageMock,
  listContestStarts: listContestStartsMock,
  updateContestConfiguration: updateContestConfigurationMock,
} = manageContestMocks;

describe('Commissioner tools › Contests › one contest › settings', () => {
  it('offers Edit on a contest\'s rules only when the API says they can still change, showing them as Locked otherwise', async () => {
    primeMocks({ managedContest: buildManagedContest({ canEditRules: false }) });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('manage-contest-locked')).toHaveTextContent('Locked');
    expect(screen.queryByTestId('manage-contest-edit')).not.toBeInTheDocument();
  });

  it.each([
    ['tiered', ContestType.TIERED, buildManagedContest()],
    ['budget', ContestType.BUDGET_PICK, buildManagedContest({
      configuration: {
        id: 'config-1', contestId: 'contest-1', maxEntriesPerSquad: 1,
        contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4,
        scoring: GOLF_SCORING,
      },
      salaryCap: 50_000,
    })],
    ['bracket', ContestType.BRACKET, buildManagedContest({
      configuration: { id: 'config-1', contestId: 'contest-1', maxEntriesPerSquad: 1, contestType: ContestType.BRACKET, scoring: BRACKET_SCORING },
    })],
  ] as const)('offers a set-up %s contest\'s event a Change button, since its event can change until it opens', async (_label, contestType, managedContest) => {
    primeMocks({ contest: buildContest({ contestType }), managedContest });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const row = await screen.findByTestId('manage-contest-event-row');
    expect(row).toHaveTextContent('Event');
    expect(within(row).getByTestId('manage-contest-change-event')).toHaveTextContent('Change');
  });

  it('marks a set-up squares contest\'s event Fixed, with no Change, since the API says its event came with its game', async () => {
    primeMocks({
      contest: buildContest({ contestFormat: 'SQUARES', contestType: ContestType.SQUARES }),
      managedContest: buildManagedContest({
        configuration: { id: 'config-1', contestId: 'contest-1', maxEntriesPerSquad: 1, contestType: ContestType.SQUARES, maxSquaresPerEntry: 10, scoring: SQUARES_SCORING },
        canChangeCoverage: false,
      }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const row = await screen.findByTestId('manage-contest-event-row');
    expect(row).toHaveTextContent('Fixed');
    expect(screen.queryByTestId('manage-contest-change-event')).not.toBeInTheDocument();
  });

  it('changes an open squares contest\'s boxes per team before the draw, sending only the new box limit with the fixed entry limit', async () => {
    const squares = buildManagedContest({
      status: 'OPEN',
      configuration: { id: 'config-1', contestId: 'contest-1', maxEntriesPerSquad: 1, contestType: ContestType.SQUARES, maxSquaresPerEntry: 10, scoring: SQUARES_SCORING },
      fixedEntryLimit: 1,
      canChangeCoverage: false,
      canChangeBoxLimit: true,
    });
    primeMocks({ contest: buildContest({ contestFormat: 'SQUARES', contestType: ContestType.SQUARES, status: 'OPEN' }), managedContest: squares });
    updateContestConfigurationMock.mockResolvedValue(apiSuccess({ contest: squares }));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const row = await screen.findByTestId('manage-contest-box-limit');
    expect(row).toHaveTextContent('10');
    fireEvent.click(within(row).getByTestId('manage-contest-change-box-limit'));
    fireEvent.change(await screen.findByTestId('box-limit-maxSquaresPerEntry'), { target: { value: '5' } });
    fireEvent.click(screen.getByTestId('box-limit-save'));

    await waitFor(() => expect(updateContestConfigurationMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1', contestId: 'contest-1' },
      body: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 5, maxEntriesPerSquad: 1 },
    })));
  });

  it('holds the box limit\'s Change with the API\'s reason while the league takes no changes', async () => {
    primeMocks({
      isLeagueInactive: true,
      contest: buildContest({ contestFormat: 'SQUARES', contestType: ContestType.SQUARES, status: 'OPEN' }),
      managedContest: buildManagedContest({
        status: 'OPEN',
        configuration: { id: 'config-1', contestId: 'contest-1', maxEntriesPerSquad: 1, contestType: ContestType.SQUARES, maxSquaresPerEntry: 10, scoring: SQUARES_SCORING },
        canChangeBoxLimit: true,
      }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const change = await screen.findByTestId('manage-contest-change-box-limit');
    expect(change).toHaveAttribute('aria-disabled', 'true');
    expect(change).toHaveAccessibleDescription(/This league is inactive/);
  });

  it('offers no box limit change once the API says it cannot change, as after the draw', async () => {
    primeMocks({
      contest: buildContest({ contestFormat: 'SQUARES', contestType: ContestType.SQUARES, status: 'OPEN' }),
      managedContest: buildManagedContest({
        status: 'OPEN',
        configuration: { id: 'config-1', contestId: 'contest-1', maxEntriesPerSquad: 1, contestType: ContestType.SQUARES, maxSquaresPerEntry: 10, scoring: SQUARES_SCORING },
        canChangeBoxLimit: false,
      }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('manage-contest-box-limit')).toHaveTextContent('10');
    expect(screen.queryByTestId('manage-contest-change-box-limit')).not.toBeInTheDocument();
  });

  it('marks a set-up contest\'s event Fixed, with no Change, whenever the API says its coverage cannot change', async () => {
    primeMocks({ managedContest: buildManagedContest({ canChangeCoverage: false }) });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const row = await screen.findByTestId('manage-contest-event-row');
    expect(row).toHaveTextContent('Fixed');
    expect(screen.queryByTestId('manage-contest-change-event')).not.toBeInTheDocument();
  });

  it('lists the API\'s starts for the contest in its order, opening on the one it has now, and sends the chosen slot', async () => {
    primeMocks();
    listContestStartsMock.mockResolvedValue(apiSuccess({
      starts: [
        CURRENT_START,
        // A later start on the same event: a season played as one event offers each of its weeks.
        contestStart({ sportEventId: 'event-1', startingSlotId: '00000000-0000-4000-8000-000000000002', label: 'Week 2', startsAt: '2099-04-16T12:00:00.000Z' }),
        contestStart(),
        // A start whose date is not set yet reads by its name alone.
        contestStart({ startingSlotId: '00000000-0000-4000-8000-000000000004', label: 'Week 9', startsAt: null }),
      ],
    }));
    setContestCoverageMock.mockResolvedValue(apiSuccess({ contest: buildManagedContest() }));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');
    fireEvent.click(await screen.findByTestId('manage-contest-change-event'));

    const dialog = await screen.findByTestId('contest-change-event-dialog');
    const select = await within(dialog).findByTestId('contest-change-event-startingSlotId');
    expect(listContestStartsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', contestId: 'contest-1' } }));
    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual([
      expect.stringMatching(/^The Masters · /),
      expect.stringMatching(/^Week 2 · /),
      expect.stringMatching(/^PGA Championship · /),
      'Week 9',
    ]);
    expect(select).toHaveValue('00000000-0000-4000-8000-000000000001');
    fireEvent.change(select, { target: { value: contestStart().startingSlotId } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(setContestCoverageMock).toHaveBeenCalledTimes(1));
    expect(setContestCoverageMock.mock.calls[0]?.[0]).toMatchObject({
      path: { id: 'league-1', contestId: 'contest-1' },
      // The event is the chosen start's own, not the one the contest has now.
      body: { sportEventIds: ['event-2'], startingSlotId: contestStart().startingSlotId },
    });
    await waitFor(() => expect(screen.queryByTestId('contest-change-event-dialog')).not.toBeInTheDocument());
  });

  it('keeps the dialog open with the reason when the server refuses the change because the contest has opened', async () => {
    primeMocks();
    listContestStartsMock.mockResolvedValue(apiSuccess({ starts: [CURRENT_START, contestStart()] }));
    setContestCoverageMock.mockResolvedValue({ error: { error: { code: 'CONTEST_EVENTS_LOCKED', kind: 'CONFLICT', message: 'server sentence' } } });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');
    fireEvent.click(await screen.findByTestId('manage-contest-change-event'));
    const dialog = await screen.findByTestId('contest-change-event-dialog');
    const select = await within(dialog).findByTestId('contest-change-event-startingSlotId');
    fireEvent.change(select, { target: { value: contestStart().startingSlotId } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await within(dialog).findByText('This contest is open now, so its event can no longer change.')).toBeInTheDocument();
  });

  it('keeps Save off until another event is chosen, and closes the dialog unchanged on Cancel', async () => {
    primeMocks();
    listContestStartsMock.mockResolvedValue(apiSuccess({ starts: [CURRENT_START, contestStart()] }));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');
    fireEvent.click(await screen.findByTestId('manage-contest-change-event'));
    const dialog = await screen.findByTestId('contest-change-event-dialog');
    await within(dialog).findByTestId('contest-change-event-startingSlotId');

    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByTestId('contest-change-event-dialog')).not.toBeInTheDocument());
    expect(setContestCoverageMock).not.toHaveBeenCalled();
  });

  it('says the starts could not load, offering none to choose, when the contest\'s starts fail to load', async () => {
    primeMocks();
    listContestStartsMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'boom' } } });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');
    fireEvent.click(await screen.findByTestId('manage-contest-change-event'));
    const dialog = await screen.findByTestId('contest-change-event-dialog');

    expect(await within(dialog).findByTestId('contest-change-event-error')).toBeInTheDocument();
    expect(within(dialog).queryByTestId('contest-change-event-startingSlotId')).not.toBeInTheDocument();
  });

  it('shows the try-again message and keeps the dialog open when the change fails without an answer from the server', async () => {
    primeMocks();
    listContestStartsMock.mockResolvedValue(apiSuccess({ starts: [CURRENT_START, contestStart()] }));
    setContestCoverageMock.mockRejectedValue(new TypeError('Failed to fetch'));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');
    fireEvent.click(await screen.findByTestId('manage-contest-change-event'));
    const dialog = await screen.findByTestId('contest-change-event-dialog');
    fireEvent.change(await within(dialog).findByTestId('contest-change-event-startingSlotId'), { target: { value: contestStart().startingSlotId } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await within(dialog).findByText('We could not change the event. Please try again.')).toBeInTheDocument();
  });

  it('shows a final contest\'s event with no way to change it', async () => {
    primeMocks({
      contest: buildContest({ status: 'COMPLETED' }),
      managedContest: buildManagedContest({ status: 'COMPLETED', canChangeCoverage: false, canEditRules: false }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('manage-contest-event-row')).toHaveTextContent('The Masters');
    expect(screen.queryByTestId('manage-contest-change-event')).not.toBeInTheDocument();
  });
});
