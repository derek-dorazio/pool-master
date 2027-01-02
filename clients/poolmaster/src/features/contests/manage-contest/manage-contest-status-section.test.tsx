import { enumLabel } from '@poolmaster/contract/display-strings';
import { ContestType } from '@poolmaster/contract';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { apiSuccess } from '@/features/leagues/test/fixtures';
import { buildContest, buildManagedContest, buildSelectionState, buildSportEvent } from '../test/contest-admin-fixtures';
import { contestStatusFixture } from '../test/contest-status-fixture';
import {
  GOLF_SCORING,
  bindManageContestMocks,
  manageContestMocks,
  primeMocks,
  renderAt,
} from '../test/manage-contest-scene';

bindManageContestMocks();
const {
  getContestConfiguration: getContestConfigurationMock,
  previewRosterPicks: previewRosterPicksMock,
  getSelectionState: getSelectionStateMock,
  runContestDraw: runContestDrawMock,
  getContest: getContestMock,
  getContestStatus: getContestStatusMock,
  openContest: openContestMock,
  updateContestConfiguration: updateContestConfigurationMock,
} = manageContestMocks;

describe('Commissioner tools › Contests › one contest › status', () => {
  it('says when entries close in days on a contest ready to open, counted from when the API answered', async () => {
    const contest = buildContest({ locksAt: '2026-04-09T12:00:00.000Z' });
    primeMocks({ contest });
    getContestStatusMock.mockResolvedValue(apiSuccess(contestStatusFixture(contest, { answeredAt: '2026-04-03T12:00:00.000Z' })));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('contest-readiness-can-open')).toHaveTextContent('Entries close in 6 days');
  });

  it.each([
    ['how long until entries close while the API says it takes entries', { locksAt: '2026-04-06T02:30:00.000Z', entriesOpen: true }, '2d 14h'],
    ['Closed once the API says it takes none, whatever the time left', { locksAt: '2026-04-06T02:30:00.000Z', entriesOpen: false }, 'Closed'],
    ['Not scheduled while it has no lock', { locksAt: null, entriesOpen: false }, 'Not scheduled'],
  ])('shows an open contest %s', async (_what, times, shown) => {
    const contest = buildContest({ status: 'OPEN', ...times });
    primeMocks({ contest });
    getContestStatusMock.mockResolvedValue(apiSuccess(contestStatusFixture(contest, { answeredAt: '2026-04-03T12:00:00.000Z' })));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await within(await screen.findByTestId('contest-stat-until-close')).findByText(shown)).toBeInTheDocument();
  });

  it('previews a contest not yet open as an entry in a dialog from its saved rules, staying on the page, and Close returns to it', async () => {
    primeMocks();
    previewRosterPicksMock.mockResolvedValue(apiSuccess({
      sportEventId: 'event-1', contestType: 'TIERED', rosterSize: 6, selectionGroups: [], pickCount: 0, isComplete: false, lineupSummary: null,
    }));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const card = within(await screen.findByTestId('contest-status-card'));
    // Members cannot see a contest that is not open, so the preview never links to their page.
    expect(card.queryByRole('link', { name: /preview/i })).not.toBeInTheDocument();
    fireEvent.click(card.getByRole('button', { name: 'Preview contest entry' }));

    const dialog = within(await screen.findByTestId('pick-preview-dialog'));
    expect(dialog.getByTestId('pick-preview-ribbon')).toBeInTheDocument();
    await waitFor(() => expect(previewRosterPicksMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1' },
      body: expect.objectContaining({
        sportEventId: 'event-1',
        rules: { contestType: 'TIERED', picksPerTier: 1, countedScores: 4 },
        sportEventParticipantIds: [],
      }) as unknown,
    })));
    expect(screen.getByTestId('manage-contest-page')).toBeInTheDocument();

    fireEvent.click(dialog.getByRole('button', { name: 'Close' }));

    await waitFor(() => expect(screen.queryByTestId('pick-preview-dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('manage-contest-page')).toBeInTheDocument();
    expect(updateContestConfigurationMock).not.toHaveBeenCalled();
  });

  it('keeps Preview contest entry off, with why behind a (?), for a set-up random draw, which has no picks page', async () => {
    primeMocks({
      contest: buildContest({ contestType: ContestType.RANDOM_DRAW, membersPick: false }),
      managedContest: buildManagedContest({
        previewRefusal: 'PICKS_DEALT',
        configuration: {
          id: 'config-contest-1',
          contestId: 'contest-1',
          maxEntriesPerSquad: 1,
          contestType: ContestType.RANDOM_DRAW,
          picksPerEntry: 3,
          countedScores: 2,
          scoring: GOLF_SCORING,
        },
      }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const card = within(await screen.findByTestId('contest-status-card'));
    expect(card.getByRole('button', { name: 'Preview contest entry' })).toBeDisabled();
    expect(card.getByTestId('pick-preview-unavailable')).toBeInTheDocument();
    expect(previewRosterPicksMock).not.toHaveBeenCalled();
  });

  it('says a contest is not ready to open in the API\'s own words when the API says its field has not loaded', async () => {
    primeMocks({ managedContest: buildManagedContest({ openBlockedBy: 'FIELD_NOT_LOADED' }) });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByText('Not ready to open yet')).toBeInTheDocument();
    expect(screen.getByTestId('contest-readiness-can-open')).toHaveTextContent('Waiting for the field');
    expect(screen.queryByTestId('contest-readiness-field')).not.toBeInTheDocument();
  });

  it('says a contest is not ready to open when the API says its cutoff has passed', async () => {
    primeMocks({ managedContest: buildManagedContest({ openBlockedBy: 'EVENT_STARTED' }) });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByText('Not ready to open yet')).toBeInTheDocument();
    expect(screen.getByTestId('contest-readiness-can-open')).toHaveAttribute('data-met', 'false');
    expect(screen.getByTestId('contest-readiness-can-open')).toHaveTextContent('Already started');
  });

  it.each([
    ['PICKS_NOT_TIERED', 'Waiting for every tier to be filled'],
    ['RULES_DO_NOT_FIT_TIERS', 'Picks per tier or scores that count are too high for the tiers. Edit the contest first.'],
    ['EVENT_NOT_RELEASED', 'Waiting for the event to be released'],
    ['FIELD_NOT_DECIDED', 'Waiting for the games before it to decide its teams'],
  ] as const)('says only what the API says holds a contest back while it answers %s', async (openBlockedBy, words) => {
    primeMocks({ managedContest: buildManagedContest({ openBlockedBy }) });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const checks = within(await screen.findByTestId('contest-readiness-checks')).getAllByRole('listitem');
    expect(checks).toHaveLength(1);
    expect(checks[0]).toHaveAttribute('data-met', 'false');
    expect(checks[0]).toHaveTextContent(words);
  });

  it('says a contest ready to open with no closing time yet opens once the game time is set', async () => {
    primeMocks({ contest: buildContest({ locksAt: null }) });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('contest-readiness-can-open')).toHaveTextContent('Opens once the game time is set');
  });

  it('counts a field in the sport\'s own word and names no tiers on one that has none', async () => {
    primeMocks({ event: buildSportEvent({ sport: 'BASKETBALL', participantCount: 1, tierCount: 0 }) });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('contest-readiness-field')).toHaveTextContent(/1 team$/);
  });

  it('opens the contest only after the confirm, then shows its settings locked with no Edit or Delete', async () => {
    primeMocks();
    openContestMock.mockResolvedValue(apiSuccess({ contest: buildManagedContest({ status: 'OPEN' }) }));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    fireEvent.click(await screen.findByTestId('contest-open-to-league'));
    expect(await screen.findByTestId('contest-open-to-league-dialog')).toBeInTheDocument();
    expect(openContestMock).not.toHaveBeenCalled();

    getContestMock.mockResolvedValue(apiSuccess({ contest: buildContest({ status: 'OPEN' }) }));
    getContestConfigurationMock.mockResolvedValue(apiSuccess({ contest: buildManagedContest({ status: 'OPEN' }) }));
    await waitFor(() => expect(screen.getByTestId('contest-open-to-league-confirm')).toBeEnabled());
    fireEvent.click(screen.getByTestId('contest-open-to-league-confirm'));

    await waitFor(() => expect(openContestMock).toHaveBeenCalledWith(
      expect.objectContaining({ path: { id: 'league-1', contestId: 'contest-1' } }),
    ));
    expect(await screen.findByTestId('manage-contest-locked')).toHaveTextContent('Locked');
    expect(screen.queryByTestId('manage-contest-edit')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-delete')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-open-to-league')).not.toBeInTheDocument();
  });

  it('shows the event-started copy in the open dialog when opening is refused for that reason', async () => {
    primeMocks();
    openContestMock.mockResolvedValue({
      error: { error: { code: 'CONTEST_EVENT_ALREADY_STARTED', kind: 'CONFLICT', message: 'server sentence' } },
      status: 409,
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    fireEvent.click(await screen.findByTestId('contest-open-to-league'));
    await waitFor(() => expect(screen.getByTestId('contest-open-to-league-confirm')).toBeEnabled());
    fireEvent.click(screen.getByTestId('contest-open-to-league-confirm'));

    expect(await screen.findByTestId('contest-open-to-league-dialog-error')).toHaveTextContent(/already started/);
  });

  it('says in the same words as Create contest when opening is refused because the budget roster cannot be filled', async () => {
    primeMocks();
    openContestMock.mockResolvedValue({
      error: { error: { code: 'CONTEST_BUDGET_UNFILLABLE', kind: 'CONFLICT', message: 'server sentence' } },
      status: 409,
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    fireEvent.click(await screen.findByTestId('contest-open-to-league'));
    await waitFor(() => expect(screen.getByTestId('contest-open-to-league-confirm')).toBeEnabled());
    fireEvent.click(screen.getByTestId('contest-open-to-league-confirm'));

    expect(await screen.findByTestId('contest-open-to-league-dialog-error')).toHaveTextContent(
      'Even the cheapest picks for every place cost more than the salary cap, so nobody could enter. Pick fewer per entry.',
    );
  });

  it('names the teams an open contest is still waiting on and how many, and leaves how many have entered to the contest\'s own page', async () => {
    primeMocks({
      contest: buildContest({ status: 'OPEN' }),
      managedContest: buildManagedContest({
        status: 'OPEN',
        squadsYetToEnter: [
          { squadId: 'team-2', name: 'Started Sharks', hasUnsubmittedEntry: true },
          { squadId: 'team-3', name: 'Absent Ants', hasUnsubmittedEntry: false },
        ],
      }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByText('Members can enter now')).toBeInTheDocument();
    expect(screen.queryByText(/have entered/)).not.toBeInTheDocument();
    // Who to chase, as the API names them (#3437): a team that started an entry says so.
    expect(screen.getByTestId('contest-yet-to-enter')).toHaveTextContent('Yet to enter: Started Sharks (started) and Absent Ants');
    expect(screen.queryByTestId('contest-stat-entries')).not.toBeInTheDocument();
    expect(screen.getByTestId('contest-stat-teams-to-go')).toHaveTextContent('2');
    expect(screen.getByRole('link', { name: 'View in league' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-1');
    expect(screen.queryByTestId('manage-contest-danger-zone')).not.toBeInTheDocument();
  });

  it('tells the commissioner entries close at the contest\'s lock the API sends, never its first game\'s start', async () => {
    primeMocks({
      contest: buildContest({ status: 'OPEN', startsAt: '2099-04-09T12:40:00.000Z', locksAt: '2099-04-08T12:00:00.000Z' }),
      managedContest: buildManagedContest({ status: 'OPEN' }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    fireEvent.click(await screen.findByTestId('contest-status-card-help'));
    expect(screen.getByTestId('contest-status-card-help-callout')).toHaveTextContent('Entries close 4/8/2099, 8:00 AM EDT');
    expect(screen.getByTestId('contest-status-card-help-callout')).not.toHaveTextContent('8:40');
  });

  it.each([
    ['no team has started an entry', false],
    ['the only entry is started and not submitted', true],
  ])('warns the commissioner that nobody has entered, with when entries close, while %s', async (_label, hasUnsubmittedEntry) => {
    primeMocks({
      contest: buildContest({ status: 'OPEN', startsAt: '2099-04-09T12:40:00.000Z', locksAt: '2099-04-08T12:00:00.000Z' }),
      managedContest: buildManagedContest({
        status: 'OPEN',
        nobodyHasEntered: true,
        squadsYetToEnter: [{ squadId: 'team-2', name: 'Started Sharks', hasUnsubmittedEntry }],
      }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const notice = await screen.findByTestId('contest-nobody-has-entered');
    expect(notice).toHaveTextContent('Nobody has entered yet. Entries close 4/8/2099, 8:00 AM EDT.');
    // Right above the teams to chase.
    expect(notice.compareDocumentPosition(screen.getByTestId('contest-yet-to-enter'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('says only that nobody has entered while the contest has no closing time yet', async () => {
    primeMocks({
      contest: buildContest({ status: 'OPEN', locksAt: null }),
      managedContest: buildManagedContest({ status: 'OPEN', nobodyHasEntered: true }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('contest-nobody-has-entered')).toHaveTextContent(/^Nobody has entered yet\.$/);
  });

  it('drops the nobody-has-entered warning once the API says an entry is in, even with teams still to enter', async () => {
    primeMocks({
      contest: buildContest({ status: 'OPEN' }),
      managedContest: buildManagedContest({
        status: 'OPEN',
        nobodyHasEntered: false,
        squadsYetToEnter: [{ squadId: 'team-3', name: 'Absent Ants', hasUnsubmittedEntry: false }],
      }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('contest-yet-to-enter')).toBeInTheDocument();
    expect(screen.queryByTestId('contest-nobody-has-entered')).not.toBeInTheDocument();
  });

  it.each([
    ['live', 'ACTIVE', 'Full leaderboard'],
    ['final', 'COMPLETED', 'See the results'],
  ] as const)('links a %s contest to its contest page, which shows its leaderboard', async (_label, status, linkName) => {
    primeMocks({ contest: buildContest({ status }), managedContest: buildManagedContest({ status }) });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByRole('link', { name: linkName })).toHaveAttribute(
      'href',
      '/league/BIGDAWGS/contests/contest-1',
    );
    expect(screen.getByTestId('manage-contest-locked')).toBeInTheDocument();
  });
});

describe('Commissioner tools › Contests › one contest › lifecycle', () => {
  it.each([
    ['DRAFT', 0, 'Set up'],
    ['OPEN', 1, 'Open'],
    ['ACTIVE', 2, 'Live'],
    ['COMPLETED', 3, 'Final'],
  ] as const)('shows a %s contest at stage %i, "%s", on the panel\'s track and in the header\'s badge alike', async (status, index, label) => {
    primeMocks({
      contest: buildContest({ status }),
      managedContest: buildManagedContest({ status }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const current = await screen.findByTestId(`contest-stage-track-${String(index)}`);
    expect(current).toHaveAttribute('aria-current', 'step');
    expect(current).toHaveTextContent(label);
    expect(screen.getByTestId('manage-contest-page-header-status')).toHaveTextContent(label);
    for (const earlier of [0, 1, 2, 3].filter((stage) => stage < index)) {
      expect(screen.getByTestId(`contest-stage-track-${String(earlier)}`)).toHaveAttribute('data-state', 'done');
    }
  });

  it('gives a live contest\'s panel no entry counts and a plain leaderboard link, not a gold one', async () => {
    primeMocks({
      contest: buildContest({ status: 'ACTIVE' }),
      managedContest: buildManagedContest({ status: 'ACTIVE' }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('contest-status-leaderboard')).not.toHaveClass('bg-primary');
    expect(screen.queryByTestId('contest-stat-entries')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-stat-teams')).not.toBeInTheDocument();
  });
});

describe('Commissioner tools › Contests › one random-draw contest', () => {
  const DRAWN_AT = '2099-04-08T15:00:00.000Z';
  const DRAW_ENTRIES = ['entry-1', 'entry-2'].map((id) => ({ id, userId: `user-of-${id}`, name: id, status: 'DRAFT' as const }));

  function primeDrawMocks(drawnAt: string | null = null, drawOpen = true, nobodyHasEntered = false, isLeagueInactive = false) {
    primeMocks({
      isLeagueInactive,
      contest: buildContest({ name: 'Masters Sweepstake', contestType: ContestType.RANDOM_DRAW, membersPick: false, status: 'OPEN', drawnAt }),
      managedContest: buildManagedContest({
        status: 'OPEN',
        nobodyHasEntered,
        configuration: {
          id: 'config-contest-1',
          contestId: 'contest-1',
          maxEntriesPerSquad: 1,
          contestType: ContestType.RANDOM_DRAW,
          picksPerEntry: 3,
          countedScores: 2,
          scoring: GOLF_SCORING,
        },
      }),
    });
    // The room is never drawn here: the card must read the draw from the contest itself.
    // It lists the two entries the draw deals to, both unsubmitted until then.
    getSelectionStateMock.mockResolvedValue(apiSuccess(buildSelectionState({ drawnAt: null, drawOpen, entries: nobodyHasEntered ? [] : DRAW_ENTRIES })));
  }

  it('reads the random-draw rules and offers Run draw for an open contest not yet drawn, when the API says the draw can run', async () => {
    primeDrawMocks();

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByText('2 entries waiting for the draw')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Run draw' })).toBeInTheDocument();
    expect(screen.getByTestId('manage-contest-format')).toHaveTextContent(enumLabel('ContestType', ContestType.RANDOM_DRAW));
    expect(screen.getByTestId('manage-contest-rules')).toHaveTextContent('The draw deals each entry 3 golfers at random. The best 2 scores count.');
  });

  it('holds Run draw with the API\'s reason while the league takes no changes, and asks nothing', async () => {
    primeDrawMocks(null, true, false, true);

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const run = await screen.findByRole('button', { name: 'Run draw' });
    expect(run).toHaveAttribute('aria-disabled', 'true');
    expect(run).toHaveAccessibleDescription(/This league is inactive/);
    fireEvent.click(run);
    expect(screen.queryByTestId('contest-run-draw-dialog')).not.toBeInTheDocument();
    expect(runContestDrawMock).not.toHaveBeenCalled();
  });

  it('says the draw could not be checked, and reads it again on Try again', async () => {
    primeDrawMocks();
    getSelectionStateMock.mockResolvedValueOnce({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'boom' } }, status: 500 });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    fireEvent.click(within(await screen.findByTestId('contest-draw-state-error')).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Run draw' })).toBeInTheDocument();
  });

  it('offers no Run draw for an open contest not yet drawn when the API says the draw cannot run now', async () => {
    primeDrawMocks(null, false);

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByText('2 entries waiting for the draw')).toBeInTheDocument();
    // Let the room's answer land, so the button is missing because of `drawOpen`, not because it is still loading.
    await waitFor(() => expect(getSelectionStateMock).toHaveBeenCalled());
    await act(() => new Promise((resolve) => { setTimeout(resolve, 0); }));
    expect(screen.getByTestId('contest-view-in-league')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Run draw' })).not.toBeInTheDocument();
  });

  it('warns that nobody has entered an open draw no team has joined, and not one that teams have', async () => {
    primeDrawMocks(null, false, true);
    const { unmount } = renderAt('/league/BIGDAWGS/admin/contests/contest-1');
    expect(await screen.findByTestId('contest-nobody-has-entered')).toHaveTextContent('Nobody has entered yet.');
    unmount();

    primeDrawMocks();
    renderAt('/league/BIGDAWGS/admin/contests/contest-1');
    expect(await screen.findByText('2 entries waiting for the draw')).toBeInTheDocument();
    expect(screen.queryByTestId('contest-nobody-has-entered')).not.toBeInTheDocument();
  });

  it('runs the draw only after a confirm that says it is final and closes entries, then shows when it ran', async () => {
    primeDrawMocks();
    runContestDrawMock.mockResolvedValue(apiSuccess(buildSelectionState({ drawnAt: DRAWN_AT })));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    fireEvent.click(await screen.findByRole('button', { name: 'Run draw' }));
    const dialog = within(await screen.findByTestId('contest-run-draw-dialog'));
    expect(dialog.getByText(/deals each of the 2 entries 3 golfers at random/)).toBeInTheDocument();
    expect(dialog.getByText(/It’s final: it can’t be undone or run again. Entries close/)).toBeInTheDocument();
    expect(runContestDrawMock).not.toHaveBeenCalled();

    getContestMock.mockResolvedValue(apiSuccess({ contest: buildContest({
      name: 'Masters Sweepstake', contestType: ContestType.RANDOM_DRAW, membersPick: false, status: 'OPEN', drawnAt: DRAWN_AT,
    }) }));
    fireEvent.click(dialog.getByTestId('contest-run-draw-confirm'));

    await waitFor(() => expect(runContestDrawMock).toHaveBeenCalledWith(
      expect.objectContaining({ path: { contestId: 'contest-1' } }),
    ));
    expect(await screen.findByTestId('contest-draw-ran')).toHaveTextContent(/^Drawn.+\d/);
    // The confirmation message and the panel's own title say the same words.
    expect(screen.getAllByText('The draw has run')).toHaveLength(2);
    fireEvent.click(screen.getByTestId('contest-status-card-help'));
    expect(screen.getByTestId('contest-status-card-help-callout')).toHaveTextContent('Every entry has its golfers');
    expect(screen.queryByRole('button', { name: 'Run draw' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-run-draw-dialog')).not.toBeInTheDocument();
  });

  it('keeps the draw dialog open with plain copy when the draw is refused because the field is too small', async () => {
    primeDrawMocks();
    runContestDrawMock.mockResolvedValue({
      error: { error: { code: 'CONTEST_DRAW_FIELD_TOO_SMALL', kind: 'CONFLICT', message: 'server sentence' } },
      status: 409,
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    fireEvent.click(await screen.findByRole('button', { name: 'Run draw' }));
    fireEvent.click(await screen.findByTestId('contest-run-draw-confirm'));

    expect(await screen.findByTestId('contest-run-draw-dialog-error')).toHaveTextContent(
      'The field isn’t big enough to deal every entry its share, so nothing was dealt.',
    );
    expect(screen.getByTestId('contest-run-draw-dialog')).toBeInTheDocument();
  });

  it('shows a drawn contest as drawn, still at Open until the event starts, with entries closed and no Run draw', async () => {
    primeDrawMocks(DRAWN_AT);

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByText('The draw has run')).toBeInTheDocument();
    expect(screen.getByTestId('contest-stage-track-1')).toHaveAttribute('aria-current', 'step');
    expect(screen.getByTestId('manage-contest-page-header-status')).toHaveTextContent('Open');
    fireEvent.click(screen.getByTestId('contest-status-card-help'));
    expect(screen.getByTestId('contest-status-card-help-callout')).toHaveTextContent('Entries are closed');
    expect(screen.queryByRole('button', { name: 'Run draw' })).not.toBeInTheDocument();
  });

  it('offers no way to add or change events, since a random draw deals one event once', async () => {
    primeDrawMocks();

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('manage-contest-event-row')).toHaveTextContent('The Masters');
    expect(screen.queryByTestId('manage-contest-events-edit')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Add events' })).not.toBeInTheDocument();
  });
});
