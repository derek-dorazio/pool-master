import { useQuery } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listActivityOptions, listUpcomingStartsOptions, type AdminOverrideResponse } from '@/lib/api';
import { dateTimeLocalValueToIso } from '@/features/shared/ui';
import { homeAwayMatchFixture } from '@/features/contests/test/match-fixtures';
import { bindApiMocks } from '@/test/msw-api';
import { failedEmailRowFixture, failedJobRowFixture, findingFixture, findingRowFixture } from './finding-test-fixtures';
import { FindingsTestPage } from './findings-test-context';
import type { FindingsRow } from './findings-row-text';
import { buildLeagueNeedsActionFindingsPath, buildLeagueOpenFindingsPath, FINDINGS_GRID_KEY } from './sync-findings-links';

// /manage/findings (#1999, #3308, #3309): the root admin's start page. Sync findings, failed jobs
// and emails not sent in one list, what needs an action by default (as the API marks it), each row
// opening its details and carrying in its "⋯" what the API offers.

const mocks = vi.hoisted(() => ({
  listFindings: vi.fn(),
  countProviderSyncFindings: vi.fn(),
  changeProviderSyncFindingStatus: vi.fn(),
  listProviderSyncFindingSlotChoices: vi.fn(),
  linkProviderSyncFindingSlot: vi.fn(),
  rerunProviderSyncFindingRatings: vi.fn(),
  writeSportLeagueProviderIdentityMappings: vi.fn(),
  previewEventSlotResettle: vi.fn(),
  resettleEventSlot: vi.fn(),
  getAdminOverride: vi.fn(),
  keepAdminOverride: vi.fn(),
  enterGameKickoff: vi.fn(),
  retryActivityJob: vi.fn(),
  closeActivityJob: vi.fn(),
  listUpcomingStarts: vi.fn(),
  listActivity: vi.fn(),
}));

bindApiMocks(mocks);

const NFL = { id: 'nfl', name: 'NFL', sport: 'FOOTBALL', sportUrlSegment: 'football' } as const;
const NO_FEED_VALUE = { providerValue: null, providerValueName: null } as const;
/** The Open tab showing everything, the information-only findings too. */
const SHOW_ALL = '/manage/findings?show=all';

const GOLFER = findingRowFixture();
const WEBHOOK = findingRowFixture({ id: 'finding-2', kind: 'WEBHOOK_SECRET_MISSING', severity: 'ERROR', sportLeague: NFL, ...NO_FEED_VALUE, actions: ['RESOLVE', 'WAIVE'] });
const WAIVED = findingRowFixture({
  id: 'finding-3', status: 'WAIVED', needsAction: false, providerValue: 'golfer-88', providerValueName: 'An Amateur', waiveNote: 'Plays once a year',
  statusChangedBy: { id: 'admin-1', displayName: 'Root Admin' }, actions: ['REOPEN'],
});
const UNMATCHED_NAME = findingRowFixture({
  id: 'finding-5', kind: 'SLOT_NAME_UNMATCHED', severity: 'INFO', needsAction: false, providerValue: 'the new open', providerValueName: 'The 2027 New Open',
  actions: ['LINK_SLOT', 'RESOLVE', 'WAIVE'],
});
const WEEK_3 = { sportLeague: NFL, sportEvent: { id: 'event-1', name: 'NFL Week 3', weekName: null }, provider: null, ...NO_FEED_VALUE } as const;
const RESULT_CHANGED = findingRowFixture({
  id: 'finding-7', kind: 'RESULT_CHANGED_AFTER_SETTLEMENT', ...WEEK_3, seasonSlot: { id: 'slot-3', name: null, slotKind: 'WEEK', weekNumber: 3 }, actions: ['RESETTLE', 'RESOLVE', 'WAIVE'],
});
const RATING_HISTORY = findingRowFixture({
  id: 'finding-6', kind: 'PLAYER_RATING_HISTORY_MISSING', sportLeague: NFL, provider: null, ...NO_FEED_VALUE, participant: { id: 'team-chiefs', name: 'Kansas City Chiefs' }, actions: ['RERUN_RATINGS', 'RESOLVE', 'WAIVE'],
});

/** What a Re-settle of week 3 does, in the API's counts: the contests settled again. */
function resettlePreview(contests: number, canResettle = true) {
  return { seasonSlotId: 'slot-3', canResettle, consequence: { resettles: { contests, leagues: contests === 0 ? 0 : 1 }, undoable: false } };
}

function answersRows(...rows: FindingsRow[]) {
  mocks.listFindings.mockResolvedValue({ data: { rows } });
}

/** The reads Starting soon and Activity hold, as when the admin came from them. */
function OtherScreens() {
  useQuery(listUpcomingStartsOptions());
  useQuery(listActivityOptions());
  return null;
}

const refusal = (code: string, kind: string) => ({ error: { error: { code, kind, message: 'Refused.' } }, response: { status: 409 } });
const rowOf = (id: string) => screen.findByTestId(`root-admin-sync-findings-row-${id}`);
const shownRows = () => within(screen.getByTestId('root-admin-sync-findings-table')).getAllByRole('row').map((row) => row.getAttribute('data-row-id')).filter((id) => id !== null);

/** Opens a row's "⋯" and answers what it holds, in order. */
async function openMenu(id: string): Promise<string[]> {
  await userEvent.click(within(await rowOf(id)).getByRole('button', { name: /^Actions for / }));
  return (await screen.findAllByRole('menuitem')).map((item) => item.textContent.trim());
}

async function choose(id: string, action: string) {
  await openMenu(id);
  await userEvent.click(screen.getByRole('menuitem', { name: action }));
}

async function openDetails(id: string): Promise<void> {
  fireEvent.click(within(await rowOf(id)).getByRole('button', { name: 'Open details' }));
  await screen.findByRole('dialog');
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  answersRows(WEBHOOK, GOLFER, WAIVED, UNMATCHED_NAME);
  mocks.countProviderSyncFindings.mockResolvedValue({ data: { needsAction: 2, sportLeagues: [], withoutSportLeague: 0 } });
  mocks.listUpcomingStarts.mockResolvedValue({ data: { slots: [] } });
  mocks.listActivity.mockResolvedValue({ data: { jobs: [] } });
});

describe('the list', () => {
  it('shows what needs an action in the API\'s order, hiding the waived and the information-only findings', async () => {
    render(<FindingsTestPage />);

    const golfer = await rowOf('finding-1');
    for (const shown of ['Warning', 'Unmapped participant', 'PGA TOUR', 'Ludvig Aberg (golfer-77)', 'Open']) expect(golfer).toHaveTextContent(shown);
    expect(await rowOf('finding-2')).toHaveTextContent('Error');
    expect(shownRows()).toEqual(['finding-2', 'finding-1']);
  });

  it('shows failed jobs and emails not sent beside the findings, each by its name with its error under it', async () => {
    answersRows(failedEmailRowFixture(), failedJobRowFixture(), GOLFER);
    render(<FindingsTestPage />);

    const job = await rowOf('job-1');
    for (const shown of ['Error', 'Failed job', 'Connection reset', 'NFL', 'NFL Week 3', 'Open']) expect(job).toHaveTextContent(shown);
    const email = await rowOf('PASSWORD_RESET');
    for (const shown of ['Error', 'Emails not sent', 'Password reset', 'Mailbox service refused the sender', 'Open']) expect(email).toHaveTextContent(shown);
    expect(shownRows()).toEqual(['PASSWORD_RESET', 'job-1', 'finding-1']);
  });

  it('shows the API\'s count on the Open tab, and the information-only finding once everything is shown, keeping that in the link', async () => {
    render(<FindingsTestPage />);

    await waitFor(() => expect(screen.getByTestId('root-admin-findings-tab-open')).toHaveTextContent('2'));
    await rowOf('finding-1');
    fireEvent.click(screen.getByTestId('root-admin-sync-findings-view-all'));

    expect(await rowOf('finding-5')).toHaveTextContent('Info');
    expect(screen.getByTestId('location')).toHaveTextContent('show=all');
  });

  it('says nothing needs an action when every finding is information only', async () => {
    answersRows(UNMATCHED_NAME);
    render(<FindingsTestPage />);

    expect(await screen.findByText('Nothing needs an action now.')).toBeInTheDocument();
  });

  it('says there is nothing to look at when everything is shown and there is nothing', async () => {
    answersRows();
    render(<FindingsTestPage entry={SHOW_ALL} />);

    expect(await screen.findByText('There is nothing to look at.')).toBeInTheDocument();
  });

  it('says when a slot\'s waiting Re-settle is due in place of the reason', async () => {
    answersRows(findingRowFixture({ ...RESULT_CHANGED.finding, resettleQueuedAt: '2099-05-01T17:30:00.000Z' }));
    render(<FindingsTestPage />);

    expect(await rowOf('finding-7')).toHaveTextContent(/Re-settle queued at.*2099/);
  });
});

describe('a row\'s details', () => {
  it('show a finding\'s league, feed value, times seen and who last set its status, leaving out what it has none of', async () => {
    render(<FindingsTestPage />);

    await openDetails('finding-1');
    const dialog = within(screen.getByRole('dialog'));

    for (const shown of ['PGA TOUR', 'golfer-77', 'Ludvig Aberg', 'BALLDONTLIE', 'The sync']) expect(dialog.getByText(shown)).toBeInTheDocument();
    for (const label of ['Reason', 'Sync', 'Cup', 'Competition', 'Why waived', 'Re-settle queued at']) expect(dialog.queryByText(label)).not.toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('findings-row=finding-1');
  });

  it('name the sync, cup, competition and slot a finding is about, and give its reason in words', async () => {
    answersRows(findingRowFixture({
      kind: 'REMAP_GAME_UNMATCHED', syncKind: 'SCORES', competition: { id: 'competition-2', code: 'WEST_CUP', name: null }, reason: 'GAME_AMBIGUOUS_ON_DAY', reasonCount: 2,
      cup: { id: 'cup-1', leagueName: 'Office Golfers', championshipYear: 2026, nameKind: 'MAJORS', properName: null },
      seasonSlot: { id: 'slot-3', name: null, slotKind: 'WEEK', weekNumber: 3 },
    }));
    render(<FindingsTestPage />);

    await openDetails('finding-1');
    const dialog = within(screen.getByRole('dialog'));

    for (const shown of ['Live scores and results', '2026 Majors Cup', 'Office Golfers', 'WEST_CUP', 'Week 3']) expect(dialog.getByText(shown)).toBeInTheDocument();
    expect(dialog.getByText(/More than one game of its two teams on its day/)).toBeInTheDocument();
  });

  it('show the provider\'s season place where the feed sent no value, and when the slot\'s waiting Re-settle is due', async () => {
    answersRows(findingRowFixture({ ...RESULT_CHANGED.finding, provider: null, providerSeasonPlace: { seasonType: 'POSTSEASON', place: 5 }, resettleQueuedAt: '2099-05-01T17:30:00.000Z' }));
    render(<FindingsTestPage />);

    await openDetails('finding-7');
    const dialog = within(screen.getByRole('dialog'));

    // Once as what the finding is about, once as the feed's value.
    expect(dialog.getAllByText('Postseason · 5')).toHaveLength(2);
    expect(dialog.getByText('Re-settle queued at')).toBeInTheDocument();
    expect(dialog.getByText(/2099/)).toBeInTheDocument();
  });

  it('show a waived finding\'s note and who waived it', async () => {
    render(<FindingsTestPage entry={buildLeagueOpenFindingsPath('pga', 'WARNING').replace('OPEN', 'WAIVED')} />);

    await openDetails('finding-3');
    const dialog = within(screen.getByRole('dialog'));

    expect(dialog.getByText('Plays once a year')).toBeInTheDocument();
    expect(dialog.getByText('Root Admin')).toBeInTheDocument();
  });

  it('show a failed job\'s tries, who started it and its error', async () => {
    answersRows(failedJobRowFixture({ trigger: 'ADMIN', startedBy: { id: 'admin-1', displayName: 'Ada Admin' } }));
    render(<FindingsTestPage />);

    await openDetails('job-1');
    const dialog = within(screen.getByRole('dialog'));

    for (const shown of [/Ada Admin/, 'Connection reset', '4']) expect(dialog.getByText(shown)).toBeInTheDocument();
  });

  it('show how many of a kind of email were not sent and the newest one\'s error', async () => {
    answersRows(failedEmailRowFixture());
    render(<FindingsTestPage />);

    await openDetails('PASSWORD_RESET');
    const dialog = within(screen.getByRole('dialog'));

    expect(dialog.getByText('3')).toBeInTheDocument();
    expect(dialog.getByText('Mailbox service refused the sender')).toBeInTheDocument();
  });

  it('open from a link that names the row, and a link to a row that has gone opens nothing', async () => {
    render(<FindingsTestPage entry="/manage/findings?findings-row=gone" />);

    await rowOf('finding-1');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('a finding\'s actions', () => {
  it('are what the API offers, in its order, Map participant going to its page', async () => {
    render(<FindingsTestPage />);

    expect(await openMenu('finding-1')).toEqual(['Map participant', 'Resolve', 'Waive']);
    await userEvent.click(screen.getByRole('menuitem', { name: 'Map participant' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/manage/findings/finding-1/map-participant');
  });

  it('take Complete slot to the event\'s Slots tab', async () => {
    answersRows(findingRowFixture({ id: 'finding-6', kind: 'GAME_POSTPONED_NO_DATE', ...WEEK_3, sportEvent: { id: 'event-9', name: 'Week 9', weekName: null }, actions: ['COMPLETE_SLOT'] }));
    render(<FindingsTestPage />);

    await choose('finding-6', 'Complete slot');

    expect(screen.getByTestId('location')).toHaveTextContent('/manage/sports/football/events/event-9/slots');
  });

  it('resolve it from the status shown, and read the list and the count again', async () => {
    mocks.changeProviderSyncFindingStatus.mockResolvedValue({ data: { finding: findingFixture({ status: 'RESOLVED' }) } });
    render(<FindingsTestPage />);
    await rowOf('finding-1');
    const counted = mocks.countProviderSyncFindings.mock.calls.length;

    await choose('finding-1', 'Resolve');

    await waitFor(() => expect(mocks.changeProviderSyncFindingStatus).toHaveBeenCalledWith(expect.objectContaining({ path: { findingId: 'finding-1' }, body: { action: 'RESOLVE', seenStatus: 'OPEN' } })));
    await waitFor(() => expect(mocks.listFindings).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(mocks.countProviderSyncFindings.mock.calls.length).toBeGreaterThan(counted));
  });

  it('reopen a waived one', async () => {
    mocks.changeProviderSyncFindingStatus.mockResolvedValue({ data: { finding: findingFixture() } });
    render(<FindingsTestPage entry={buildLeagueOpenFindingsPath('pga', 'WARNING').replace('OPEN', 'WAIVED')} />);

    await choose('finding-3', 'Reopen');

    await waitFor(() => expect(mocks.changeProviderSyncFindingStatus).toHaveBeenCalledWith(expect.objectContaining({ body: { action: 'REOPEN', seenStatus: 'WAIVED' } })));
  });

  it('say to reload when the finding changed since it was shown', async () => {
    mocks.changeProviderSyncFindingStatus.mockResolvedValue(refusal('SYNC_FINDING_STATUS_CHANGED', 'CONFLICT'));
    render(<FindingsTestPage />);

    await choose('finding-1', 'Resolve');

    expect(await screen.findByText('This finding changed since you opened it. Reload to see it now.')).toBeInTheDocument();
  });

  it('waive it only with a note, sent with the waive', async () => {
    mocks.changeProviderSyncFindingStatus.mockResolvedValue(refusal('SYNC_FINDING_WAIVE_NOTE_REQUIRED', 'VALIDATION'));
    render(<FindingsTestPage />);

    await choose('finding-1', 'Waive');
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/It stays waived when the sync sees it again/)).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: 'Waive' }));
    expect(await dialog.findByText('Say why you are waiving it.')).toBeInTheDocument();
    mocks.changeProviderSyncFindingStatus.mockResolvedValue({ data: { finding: findingFixture({ status: 'WAIVED' }) } });
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'An amateur' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Waive' }));

    await waitFor(() => expect(mocks.changeProviderSyncFindingStatus).toHaveBeenCalledWith(expect.objectContaining({
      path: { findingId: 'finding-1' }, body: { action: 'WAIVE', seenStatus: 'OPEN', waiveNote: 'An amateur' },
    })));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('leave the keyboard on the next row\'s actions once a waived or closed one is gone', async () => {
    const user = userEvent.setup();
    const last = findingRowFixture({ id: 'finding-9', providerValueName: 'Tom Kim' });
    answersRows(findingRowFixture(), failedJobRowFixture(), last);
    mocks.changeProviderSyncFindingStatus.mockImplementation(() => {
      answersRows(failedJobRowFixture(), last);
      return Promise.resolve({ data: { finding: findingFixture({ status: 'WAIVED' }) } });
    });
    mocks.closeActivityJob.mockImplementation(() => {
      answersRows(last);
      return Promise.resolve({ data: { job: failedJobRowFixture({ canClose: false }).failedJob } });
    });
    render(<FindingsTestPage />);
    const actionsOf = async (rowId: string) => within(await rowOf(rowId)).getByRole('button', { name: /^Actions for / });

    await user.click(await actionsOf('finding-1'));
    await user.click(await screen.findByRole('menuitem', { name: 'Waive' }));
    await user.type(within(await screen.findByRole('dialog')).getByRole('textbox'), 'An amateur');
    await user.click(screen.getByRole('button', { name: 'Waive' }));
    await waitFor(() => expect(screen.queryByTestId('root-admin-sync-findings-row-finding-1')).not.toBeInTheDocument());
    const jobActions = await actionsOf('job-1');
    await waitFor(() => expect(jobActions).toHaveFocus());

    await user.keyboard('{Enter}');
    await user.click(await screen.findByRole('menuitem', { name: 'Close job' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Close job' }));
    await waitFor(() => expect(screen.queryByTestId('root-admin-sync-findings-row-job-1')).not.toBeInTheDocument());
    const lastActions = await actionsOf('finding-9');
    await waitFor(() => expect(lastActions).toHaveFocus());
  });

  it('re-run a league\'s ratings with one click, and say why when that is refused', async () => {
    answersRows(RATING_HISTORY);
    mocks.rerunProviderSyncFindingRatings.mockResolvedValue({ data: { finding: RATING_HISTORY.finding } });
    render(<FindingsTestPage />);

    await choose('finding-6', 'Re-run ratings');
    await waitFor(() => expect(mocks.rerunProviderSyncFindingRatings).toHaveBeenCalledWith(expect.objectContaining({ path: { findingId: 'finding-6' } })));

    mocks.rerunProviderSyncFindingRatings.mockResolvedValue(refusal('SYNC_FINDING_ACTION_NOT_OFFERED', 'CONFLICT'));
    await choose('finding-6', 'Re-run ratings');
    expect(await screen.findByText('That can’t be done to this finding now.')).toBeInTheDocument();
  });

  it('map a league\'s definitions by the finding\'s sport league', async () => {
    answersRows(findingRowFixture({ id: 'finding-9', kind: 'SLOT_VALUE_UNMAPPED', sportLeague: { ...NFL, id: 'tour' }, actions: ['WRITE_IDENTITY_MAPPINGS'] }));
    mocks.writeSportLeagueProviderIdentityMappings.mockResolvedValue({ data: { added: { slots: 1, positions: 0, conferences: 0, divisions: 0, seedGroups: 0 } } });
    render(<FindingsTestPage />);

    const [action] = await openMenu('finding-9');
    await userEvent.click(screen.getByRole('menuitem', { name: action }));

    await waitFor(() => expect(mocks.writeSportLeagueProviderIdentityMappings).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'tour' } })));
    await waitFor(() => expect(mocks.listFindings).toHaveBeenCalledTimes(2));
  });

  it('enter a missing kickoff for the Game the API names', async () => {
    answersRows(findingRowFixture({
      id: 'finding-8', kind: 'GAME_KICKOFF_MISSING', ...WEEK_3, actions: ['ENTER_KICKOFF'],
      kickoffGame: { id: 'game-9', sportEventId: 'event-1', kickoff: '2026-12-11T00:00:00.000Z', kickoffPrecision: 'DATE', kickoffOverrideId: null },
    }));
    mocks.enterGameKickoff.mockResolvedValue({ data: { match: homeAwayMatchFixture() } });
    render(<FindingsTestPage />);

    await choose('finding-8', 'Enter kickoff');
    const box = await screen.findByTestId('root-admin-upcoming-start-kickoff-value');
    await userEvent.clear(box);
    await userEvent.type(box, '2026-12-11T19:30');
    await userEvent.type(screen.getByTestId('root-admin-upcoming-start-kickoff-note'), 'The league published it.');
    await userEvent.click(within(screen.getByTestId('root-admin-upcoming-start-kickoff')).getByRole('button', { name: 'Enter kickoff' }));

    await waitFor(() => expect(mocks.enterGameKickoff).toHaveBeenCalledWith(expect.objectContaining({
      path: { eventId: 'event-1', gameId: 'game-9' },
      body: { kickoff: dateTimeLocalValueToIso('2026-12-11T19:30', Intl.DateTimeFormat().resolvedOptions().timeZone), note: 'The league published it.' },
    })));
  });

  it('open the entry of a start for the slot the API names', async () => {
    answersRows(findingRowFixture({
      id: 'finding-8', kind: 'START_TIME_MISSING', ...WEEK_3, actions: ['ENTER_SLOT_START'],
      slotStart: { seasonSlotId: 'slot-3', startsAt: null, startsAtPrecision: null, startOverrideId: null },
    }));
    render(<FindingsTestPage />);

    await choose('finding-8', 'Enter start');

    expect(await screen.findByTestId('root-admin-slot-start')).toBeInTheDocument();
  });

  it('leave out what the finding does not name a place for: a kickoff with no Game, a Re-settle with no slot', async () => {
    answersRows(findingRowFixture({ ...WEEK_3, actions: ['ENTER_KICKOFF', 'ENTER_SLOT_START', 'RESETTLE', 'RESOLVE'] }));
    render(<FindingsTestPage />);

    expect(await openMenu('finding-1')).toEqual(['Resolve']);
  });
});

describe('Re-settle', () => {
  it('says what it will do in the API\'s counts, read only once it is asked, and queues it on a yes', async () => {
    answersRows(RESULT_CHANGED);
    const preview = resettlePreview(2);
    mocks.previewEventSlotResettle.mockResolvedValue({ data: preview });
    mocks.resettleEventSlot.mockResolvedValue({ data: { seasonSlotId: 'slot-3', consequence: preview.consequence } });
    render(<FindingsTestPage />);

    await openMenu('finding-7');
    expect(mocks.previewEventSlotResettle).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Re-settle' }));
    const confirm = within(await screen.findByRole('dialog'));
    expect(await confirm.findByText(/Re-settling settles 2 contests in 1 league again from the results stored now.* This cannot be undone\./)).toBeInTheDocument();
    fireEvent.click(confirm.getByRole('button', { name: 'Re-settle' }));

    await waitFor(() => expect(mocks.resettleEventSlot).toHaveBeenCalledWith(expect.objectContaining({ path: { eventId: 'event-1', seasonSlotId: 'slot-3' } })));
    expect(await screen.findByText('Re-settle queued for 2 contests')).toBeInTheDocument();
    await waitFor(() => expect(mocks.listFindings).toHaveBeenCalledTimes(2));
  });

  it('is off, and says why, when the slot has nothing to settle', async () => {
    answersRows(RESULT_CHANGED);
    mocks.previewEventSlotResettle.mockResolvedValue({ data: resettlePreview(0, false) });
    render(<FindingsTestPage />);

    await choose('finding-7', 'Re-settle');

    const confirm = within(await screen.findByRole('dialog'));
    expect(await confirm.findByText(/This slot has nothing to re-settle/)).toBeInTheDocument();
    fireEvent.click(confirm.getByRole('button', { name: 'Re-settle' }));
    expect(mocks.resettleEventSlot).not.toHaveBeenCalled();
  });

  it('stays open with the reason when the slot is refused', async () => {
    answersRows(RESULT_CHANGED);
    mocks.previewEventSlotResettle.mockResolvedValue({ data: resettlePreview(1) });
    mocks.resettleEventSlot.mockResolvedValue(refusal('SEASON_SLOT_NOT_COMPLETED', 'CONFLICT'));
    render(<FindingsTestPage />);

    await choose('finding-7', 'Re-settle');
    const confirm = within(await screen.findByRole('dialog'));
    await confirm.findByText(/1 contest in 1 league/);
    fireEvent.click(confirm.getByRole('button', { name: 'Re-settle' }));

    expect(await confirm.findByRole('alert')).toBeInTheDocument();
  });
});

describe('Link to existing', () => {
  const slots = [
    { slotDefinitionId: '00000000-0000-4000-8000-000000000001', key: 'MASTERS', slotKind: 'TOURNAMENT', weekNumber: null, name: 'Masters Tournament', patterns: [] },
    { slotDefinitionId: '00000000-0000-4000-8000-000000000002', key: 'MEMORIAL_TOURNAMENT', slotKind: 'TOURNAMENT', weekNumber: null, name: 'the Memorial Tournament', patterns: [] },
  ];

  it('reads the slots only once it is opened, and sends the chosen one', async () => {
    mocks.listProviderSyncFindingSlotChoices.mockResolvedValue({ data: { slots } });
    mocks.linkProviderSyncFindingSlot.mockResolvedValue({ data: { finding: findingFixture({ status: 'RESOLVED' }) } });
    render(<FindingsTestPage entry={SHOW_ALL} />);

    await openMenu('finding-5');
    expect(mocks.listProviderSyncFindingSlotChoices).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Link to existing' }));
    fireEvent.change(await screen.findByRole('combobox', { name: 'Slot' }), { target: { value: slots[1].slotDefinitionId } });
    fireEvent.click(screen.getByRole('button', { name: 'Link to existing' }));

    await waitFor(() => expect(mocks.linkProviderSyncFindingSlot).toHaveBeenCalledWith(expect.objectContaining({
      path: { findingId: 'finding-5' }, body: { slotDefinitionId: slots[1].slotDefinitionId },
    })));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText(/^Linked: /)).toBeInTheDocument();
    await waitFor(() => expect(mocks.listFindings).toHaveBeenCalledTimes(2));
  });

  it('names the tournament by the feed\'s own value when the feed sent no name for it', async () => {
    answersRows(findingRowFixture({ id: 'finding-5', kind: 'SLOT_NAME_UNMATCHED', providerValue: 'event-4471', providerValueName: null, actions: ['LINK_SLOT'] }));
    mocks.listProviderSyncFindingSlotChoices.mockResolvedValue({ data: { slots } });
    render(<FindingsTestPage />);

    await choose('finding-5', 'Link to existing');

    expect(await screen.findByRole('dialog', { name: 'Link event-4471 to a slot' })).toBeInTheDocument();
  });

  it('says why when the slots cannot be read, and offers none to choose', async () => {
    mocks.listProviderSyncFindingSlotChoices.mockResolvedValue(refusal('SYNC_FINDING_ACTION_NOT_OFFERED', 'CONFLICT'));
    render(<FindingsTestPage entry={SHOW_ALL} />);

    await choose('finding-5', 'Link to existing');

    expect(await screen.findByText('That can’t be done to this finding now.')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Slot' })).not.toBeInTheDocument();
  });
});

describe('a root admin\'s override', () => {
  const quarters = (...scores: number[]) => ({ fact: 'GAME_PERIOD_SCORES' as const, periods: scores.map((score, index) => ({ kind: 'REGULAR' as const, periodNumber: index + 1, score })) });
  const WHERE = { subject: 'GAME_SIDE', sportEventId: 'event-1', gameId: 'game-1', sideNumber: 1 } as const;
  const keep = { action: 'KEEP_OVERRIDE' as const, keptAgainst: quarters(7, 3, 12) };
  const answer: AdminOverrideResponse = {
    adminOverride: {
      id: 'override-1', fact: 'GAME_PERIOD_SCORES', kind: 'CORRECTION', status: 'OPEN', where: WHERE,
      note: 'Late safety not in the feed', enteredBy: { id: 'admin-1', displayName: 'Ada Admin' }, enteredAt: '2026-11-22T23:40:00.000Z',
      value: quarters(7, 3, 14), heldFeedValue: quarters(7, 3, 12), heldFeedValueAt: '2026-11-23T00:10:00.000Z', periodsDifferingFromFeed: [{ kind: 'REGULAR', periodNumber: 3 }],
      keptAgainstFeedValue: null, closeReason: null, closedValue: null, actions: [keep], yearClosed: false,
    },
  };
  const PERIODS = findingFixture({
    id: 'finding-9', kind: 'FEED_DISAGREES_WITH_OVERRIDE', ...NO_FEED_VALUE, adminOverride: { id: 'override-1', fact: 'GAME_PERIOD_SCORES' }, actions: ['REMOVE_OVERRIDE', 'KEEP_OVERRIDE'],
  });

  it('is kept only after its confirm shows the feed value it is kept over and a reason is typed', async () => {
    answersRows(findingRowFixture(PERIODS));
    mocks.getAdminOverride.mockResolvedValue({ data: answer });
    mocks.keepAdminOverride.mockResolvedValue({ data: { adminOverrideId: 'override-1', where: WHERE, consequence: keep, resettleQueued: null } });
    render(<FindingsTestPage />);

    expect(await openMenu('finding-9')).toEqual(['Remove my override', 'Keep mine']);
    expect(mocks.getAdminOverride).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId('root-admin-finding-finding-9-KEEP_OVERRIDE'));
    const confirm = 'root-admin-finding-override';
    expect(await screen.findByTestId(`${confirm}-consequence`)).toHaveTextContent('Your value stays over the feed\'s 7 · 3 · 12.');
    fireEvent.change(screen.getByTestId(`${confirm}-note`), { target: { value: 'The league confirmed the safety.' } });
    fireEvent.click(screen.getByTestId(`${confirm}-confirm`));

    await waitFor(() => expect(mocks.keepAdminOverride).toHaveBeenCalledWith(expect.objectContaining({ path: { overrideId: 'override-1' }, body: { note: 'The league confirmed the safety.' } })));
    await waitFor(() => expect(mocks.listFindings).toHaveBeenCalledTimes(2));
  });

  it('asks with what removing it does before it is removed', async () => {
    const remove = { action: 'REMOVE_OVERRIDE' as const, removal: 'CLEARS_VALUE' as const, contestCount: null, automaticResettle: null };
    answersRows(findingRowFixture(PERIODS));
    mocks.getAdminOverride.mockResolvedValue({ data: { adminOverride: { ...answer.adminOverride, actions: [remove] } } });
    render(<FindingsTestPage />);

    await choose('finding-9', 'Remove my override');

    expect(await screen.findByTestId('root-admin-finding-override-consequence')).toHaveTextContent('Your value is cleared');
  });

  it('names the value in each action when one row holds several overrides, and lists each value in the details', async () => {
    const score = { ...PERIODS, id: 'finding-10', adminOverride: { id: 'override-2', fact: 'GAME_SIDE_SCORE' as const }, actions: ['KEEP_OVERRIDE' as const] };
    const single = findingRowFixture(PERIODS);
    answersRows({ ...single, source: 'ADMIN_OVERRIDE_ROW', rowId: 'subject-1', finding: null, overrideRow: { subject: 'GAME_SIDE', subjectId: 'subject-1', findings: [PERIODS, score] } });
    render(<FindingsTestPage />);

    const actions = await openMenu('subject-1');
    expect(actions).toHaveLength(3);
    for (const action of actions) expect(action).toMatch(/: .+/);
    expect(new Set(actions).size).toBe(3);
  });
});

describe('a failed job\'s actions', () => {
  it('run it again after a yes, and read the list again', async () => {
    answersRows(failedJobRowFixture());
    mocks.retryActivityJob.mockResolvedValue({ data: { job: failedJobRowFixture({ status: 'QUEUED' }).failedJob } });
    render(<FindingsTestPage />);

    expect(await openMenu('job-1')).toEqual(['Retry', 'Close job']);
    await userEvent.click(screen.getByRole('menuitem', { name: 'Retry' }));
    expect(mocks.retryActivityJob).not.toHaveBeenCalled();
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(mocks.retryActivityJob).toHaveBeenCalledWith(expect.objectContaining({ path: { jobId: 'job-1' } })));
    await waitFor(() => expect(mocks.listFindings).toHaveBeenCalledTimes(2));
  });

  it('close it only after a yes, and it leaves the list', async () => {
    answersRows(failedJobRowFixture());
    mocks.closeActivityJob.mockImplementation(() => {
      answersRows();
      return Promise.resolve({ data: { job: failedJobRowFixture({ canClose: false }).failedJob } });
    });
    render(<FindingsTestPage />);

    await choose('job-1', 'Close job');
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Close job' }));

    await waitFor(() => expect(screen.queryByTestId('root-admin-sync-findings-row-job-1')).not.toBeInTheDocument());
    expect(mocks.closeActivityJob).toHaveBeenCalledWith(expect.objectContaining({ path: { jobId: 'job-1' } }));
  });

  it('are only what the API says can be done to it', async () => {
    answersRows(failedJobRowFixture({ canRetry: false }));
    render(<FindingsTestPage />);

    expect(await openMenu('job-1')).toEqual(['Close job']);
  });

  it('are none on emails not sent, which leave by themselves', async () => {
    answersRows(failedEmailRowFixture());
    render(<FindingsTestPage />);

    expect(within(await rowOf('PASSWORD_RESET')).queryByRole('button', { name: /^Actions for / })).not.toBeInTheDocument();
  });
});

describe('the other screens a change reaches', () => {
  it('read again: Starting soon after a finding changes, and Activity after a Re-settle', async () => {
    answersRows(RESULT_CHANGED);
    const preview = resettlePreview(1);
    mocks.previewEventSlotResettle.mockResolvedValue({ data: preview });
    mocks.resettleEventSlot.mockResolvedValue({ data: { seasonSlotId: 'slot-3', consequence: preview.consequence } });
    mocks.changeProviderSyncFindingStatus.mockResolvedValue({ data: { finding: findingFixture({ status: 'RESOLVED' }) } });
    render(<FindingsTestPage beside={<OtherScreens />} />);

    await choose('finding-7', 'Resolve');
    await waitFor(() => expect(mocks.listUpcomingStarts).toHaveBeenCalledTimes(2));
    expect(mocks.listActivity).toHaveBeenCalledTimes(1);

    await choose('finding-7', 'Re-settle');
    const confirm = within(await screen.findByRole('dialog'));
    await confirm.findByText(/1 contest in 1 league/);
    fireEvent.click(confirm.getByRole('button', { name: 'Re-settle' }));
    await waitFor(() => expect(mocks.listActivity).toHaveBeenCalledTimes(2));
  });
});

describe('buildLeagueOpenFindingsPath', () => {
  it('opens Findings filtered to one league\'s OPEN findings of one severity, by the league\'s id, so another league of the same name stays out', async () => {
    const path = buildLeagueOpenFindingsPath('nfl', 'ERROR');
    expect(new URLSearchParams(path.split('?')[1]).get('show')).toBe('all');
    expect(new URLSearchParams(path.split('?')[1]).get(FINDINGS_GRID_KEY)).not.toBeNull();

    answersRows(GOLFER, WEBHOOK, findingRowFixture({ ...WEBHOOK.finding, id: 'finding-4', sportLeague: { ...NFL, id: 'nfl-2' } }), WAIVED);
    render(<FindingsTestPage entry={path} />);

    expect(await rowOf('finding-2')).toHaveTextContent('NFL');
    expect(shownRows()).toEqual(['finding-2']);
  });
});

describe('buildLeagueNeedsActionFindingsPath', () => {
  it('opens Findings on one league\'s findings that need an action, by the league\'s id', async () => {
    answersRows(GOLFER, WEBHOOK, findingRowFixture({ ...WEBHOOK.finding, id: 'finding-4', sportLeague: { ...NFL, id: 'nfl-2' } }), findingRowFixture({ ...WEBHOOK.finding, id: 'finding-info', needsAction: false }));
    render(<FindingsTestPage entry={buildLeagueNeedsActionFindingsPath('nfl')} />);

    expect(await rowOf('finding-2')).toHaveTextContent('NFL');
    expect(shownRows()).toEqual(['finding-2']);
  });
});
