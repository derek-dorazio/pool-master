import { ContestType } from '@poolmaster/contract';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SCORING_BOUNDS } from '@/test/rules-bounds';
import { apiSuccess } from '@/features/leagues/test/fixtures';
import { buildContest, buildManagedContest } from './test/contest-admin-fixtures';
import {
  BRACKET_SCORING,
  basketballEvent,
  GOLF_SCORING,
  bindManageContestMocks,
  bracketManagedContest,
  manageContestMocks,
  primeBracketMocks,
  primeMocks,
  renderAt,
} from './test/manage-contest-scene';

bindManageContestMocks();
const {
  previewRosterPicks: previewRosterPicksMock,
  updateContestConfiguration: updateContestConfigurationMock,
} = manageContestMocks;

describe('Commissioner tools › Contests › one contest › Preview contest entry', () => {
  it('keeps Preview contest entry off on the contest in Set up with the reason the API gives, though its rules are ready to preview', async () => {
    primeMocks({ managedContest: buildManagedContest({ previewRefusal: 'PICKS_NOT_TIERED' }) });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByRole('button', { name: 'Preview contest entry' })).toBeDisabled();
    fireEvent.click(screen.getByTestId('pick-preview-unavailable'));
    expect(await screen.findByTestId('pick-preview-unavailable-callout')).toHaveTextContent('You can preview the picks once every tier is filled.');
    expect(previewRosterPicksMock).not.toHaveBeenCalled();
  });

  it('keeps Preview contest entry off on Edit contest with the reason the API gives beside it', async () => {
    primeMocks({ managedContest: buildManagedContest({ previewRefusal: 'PICKS_NOT_TIERED' }) });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    expect(await screen.findByRole('button', { name: 'Preview contest entry' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('You can preview the picks once every tier is filled.')).toBeInTheDocument();
    expect(previewRosterPicksMock).not.toHaveBeenCalled();
  });
});

describe('Commissioner tools › Contests › one contest › Edit', () => {
  it('holds the whole form with the API\'s reason while the league takes no changes', async () => {
    primeMocks({ isLeagueInactive: true });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    const save = await screen.findByTestId('edit-contest-save');
    expect(save).toHaveAccessibleDescription(/This league is inactive/);
    expect(screen.getByTestId('edit-contest-name')).toBeDisabled();
  });

  it('counts the golfers each entry picks over the contest\'s own tiers, as the API counts them', async () => {
    primeMocks();

    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    expect(await screen.findByText('6 tiers × 1 = 6 golfers per entry')).toBeInTheDocument();
  });

  it('saves the name and rules in one request, unlimited entries sent as unlimited, previewing what members will see as they change, then returns to the contest page', async () => {
    primeMocks({
      managedContest: buildManagedContest({
        configuration: { id: 'config-1', contestId: 'contest-1', maxEntriesPerSquad: 2, contestType: 'TIERED', picksPerTier: 1, countedScores: 4, scoring: GOLF_SCORING },
      }),
    });
    updateContestConfigurationMock.mockResolvedValue(apiSuccess({ contest: buildManagedContest() }));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    expect(await screen.findByTestId('edit-contest-name')).toHaveValue('Masters One-and-Done');
    expect(screen.getByTestId('edit-contest-maxEntriesPerSquad')).toHaveValue('2');
    expect(screen.getByTestId('edit-contest-page-header-meta')).toHaveTextContent('The Masters');
    fireEvent.change(screen.getByTestId('edit-contest-name'), { target: { value: 'Masters Best Four' } });
    fireEvent.change(screen.getByTestId('edit-contest-countedScores'), { target: { value: '3' } });
    fireEvent.change(screen.getByTestId('edit-contest-maxEntriesPerSquad'), { target: { value: '' } });
    expect(screen.getByTestId('edit-contest-part-1')).toHaveTextContent('The best 3 scores count. Each round a golfer does not play, after a missed cut or a withdrawal, counts as 8 over par. No limit on entries per member.');
    fireEvent.click(screen.getByTestId('edit-contest-save'));

    await waitFor(() => expect(updateContestConfigurationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { id: 'league-1', contestId: 'contest-1' },
        body: { contestType: 'TIERED', picksPerTier: 1, countedScores: 3, maxEntriesPerSquad: null, name: 'Masters Best Four' },
      }),
    ));
    expect(await screen.findByTestId('manage-contest-page')).toBeInTheDocument();
  });

  it('reads the event from the contest\'s setup while its first slot still waits for its games', async () => {
    primeMocks({ contest: buildContest({ coveredSlots: [], sportEvents: [] }) });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    expect(await screen.findByTestId('edit-contest-page-header-meta')).toHaveTextContent('The Masters');
    expect(screen.getByTestId('edit-contest-picksPerTier')).toHaveValue('1');
  });

  it('previews the picks page from the rules as edited, unsaved, beside the form\'s buttons, and saves nothing', async () => {
    primeMocks({
      managedContest: buildManagedContest({
        configuration: { id: 'config-1', contestId: 'contest-1', maxEntriesPerSquad: 2, contestType: 'TIERED', picksPerTier: 1, countedScores: 4, scoring: GOLF_SCORING },
      }),
    });
    previewRosterPicksMock.mockResolvedValue(apiSuccess({
      sportEventId: 'event-1', contestType: 'TIERED', rosterSize: 6, selectionGroups: [], pickCount: 0, isComplete: false, lineupSummary: null,
    }));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    fireEvent.change(await screen.findByTestId('edit-contest-countedScores'), { target: { value: '3' } });
    const preview = screen.getByRole('button', { name: 'Preview contest entry' });
    expect(preview.compareDocumentPosition(screen.getByTestId('edit-contest-save')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(preview);

    expect(await screen.findByTestId('pick-preview-ribbon')).toBeInTheDocument();
    await waitFor(() => expect(previewRosterPicksMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1' },
      body: expect.objectContaining({ rules: { contestType: 'TIERED', picksPerTier: 1, countedScores: 3 }, sportEventParticipantIds: [] }) as unknown,
    })));
    expect(updateContestConfigurationMock).not.toHaveBeenCalled();

    fireEvent.click(within(screen.getByTestId('pick-preview-dialog')).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByTestId('pick-preview-dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('edit-contest-countedScores')).toHaveValue('3');
  });

  it('edits a budget contest\'s golfers per entry under the event\'s cap, which it shows but does not send', async () => {
    primeMocks({
      contest: buildContest({ contestType: 'BUDGET_PICK' }),
      managedContest: buildManagedContest({
        configuration: {
          id: 'config-1', contestId: 'contest-1', maxEntriesPerSquad: 1,
          contestType: 'BUDGET_PICK', rosterSize: 6, countedScores: 4,
          scoring: GOLF_SCORING,
        },
        salaryCap: 50_000,
      }),
    });
    updateContestConfigurationMock.mockResolvedValue(apiSuccess({ contest: buildManagedContest() }));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    expect(await screen.findByTestId('edit-contest-rosterSize')).toHaveValue('6');
    expect(screen.getByText(/\$50,000 salary cap/, { selector: '#edit-contest-rosterSize-helper' })).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('edit-contest-rosterSize'), { target: { value: '5' } });
    fireEvent.click(screen.getByTestId('edit-contest-save'));

    await waitFor(() => expect(updateContestConfigurationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        body: { contestType: 'BUDGET_PICK', rosterSize: 5, countedScores: 4, maxEntriesPerSquad: 1, name: 'Masters One-and-Done' },
      }),
    ));
  });

  it('says what to change when the API refuses more scores counting than each entry picks', async () => {
    primeMocks();
    updateContestConfigurationMock.mockResolvedValue({ error: { error: { code: 'CONTEST_TIER_FIELD_OUT_OF_RANGE', kind: 'VALIDATION', message: 'Too many.' } }, status: 422 });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    fireEvent.change(await screen.findByTestId('edit-contest-countedScores'), { target: { value: '7' } });
    fireEvent.click(screen.getByTestId('edit-contest-save'));

    expect(await screen.findByText('More scores count than each entry picks. Lower Scores that count, or pick more per entry.')).toBeInTheDocument();
  });

  it('leaves the name as it was when the rules are refused, and says the contest could not be saved', async () => {
    primeMocks();
    updateContestConfigurationMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR' } }, status: 500 });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    fireEvent.change(await screen.findByTestId('edit-contest-name'), { target: { value: 'Masters Best Four' } });
    fireEvent.click(screen.getByTestId('edit-contest-save'));

    await waitFor(() => expect(screen.getByTestId('edit-contest-message')).toHaveTextContent('We could not save that contest. Try again.'));
    expect(updateContestConfigurationMock).toHaveBeenCalled();
  });

  it('says what the API refused when it refuses the place points as rising, instead of a generic failure', async () => {
    primeMocks();
    updateContestConfigurationMock.mockResolvedValue({
      error: { error: { code: 'FST_ERR_VALIDATION', kind: 'INVALID_REQUEST', message: 'A better finishing place cannot score fewer points than a worse one.', details: [{ path: ['scoring', 'settings', 'places'], message: 'A better finishing place cannot score fewer points than a worse one.' }] } },
      status: 400,
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    fireEvent.change(await screen.findByTestId('edit-contest-name'), { target: { value: 'Masters Best Four' } });
    fireEvent.click(screen.getByTestId('edit-contest-save'));

    expect(await screen.findByText(/a better place cannot score fewer points than a worse one/)).toBeInTheDocument();
    expect(screen.queryByText('We could not save that contest. Please try again.')).not.toBeInTheDocument();
  });

  it('goes back to the contest page once the contest is open, since its settings are locked', async () => {
    primeMocks({ contest: buildContest({ status: 'OPEN' }), managedContest: buildManagedContest({ status: 'OPEN' }) });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    expect(await screen.findByTestId('manage-contest-locked')).toBeInTheDocument();
    expect(screen.queryByTestId('edit-contest-page')).not.toBeInTheDocument();
  });
});

describe('Commissioner tools › Contests › one bracket contest › Edit', () => {
  it('shows the bracket\'s rules with no round to choose, and saves its entry limit with its own round points unchanged', async () => {
    primeBracketMocks();
    updateContestConfigurationMock.mockResolvedValue(apiSuccess({ contest: bracketManagedContest() }));
    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    expect(await screen.findByTestId('edit-contest-part-1')).toHaveTextContent('Fill in the whole bracket before play starts');
    fireEvent.change(screen.getByTestId('edit-contest-maxEntriesPerSquad'), { target: { value: '2' } });
    fireEvent.click(screen.getByTestId('edit-contest-save'));

    await waitFor(() => expect(updateContestConfigurationMock).toHaveBeenCalledWith(expect.objectContaining({
      body: { contestType: 'BRACKET', maxEntriesPerSquad: 2, scoring: BRACKET_SCORING, name: 'March Madness Bracket' },
    })));
  });
});

describe('Commissioner tools › Contests › one pick\'em contest › Edit', () => {
  function primePickEmMocks() {
    const managedContest = buildManagedContest({
      configuration: { id: 'config-1', contestId: 'contest-1', maxEntriesPerSquad: 1, contestType: ContestType.PICK_EM, mode: 'STRAIGHT_UP', rankedTopN: null, scoring: { scoringDefinition: 'CORRECT_PICK', settings: { pointsPerWin: 1, pickBasis: 'AGAINST_THE_SPREAD' } } },
    });
    primeMocks({
      contest: buildContest({ name: 'Week 1 Pick’em', sport: 'BASKETBALL', contestFormat: 'PREDICTION', contestType: ContestType.PICK_EM }),
      event: basketballEvent({ roundCount: 1 }),
      managedContest,
    });
    updateContestConfigurationMock.mockResolvedValue(apiSuccess({ contest: managedContest }));
  }

  it('edits a pick\'em\'s points for a correct pick within the API\'s bounds, reads them in the preview, and sends them with the contest\'s own pick basis', async () => {
    primePickEmMocks();
    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    const points = await screen.findByTestId('edit-contest-pointsPerWin');
    expect(points).toHaveValue('1');
    fireEvent.change(points, { target: { value: '3' } });
    expect(screen.getByTestId('edit-contest-part-1')).toHaveTextContent('A correct pick scores 3 points.');
    fireEvent.click(screen.getByTestId('edit-contest-save'));

    await waitFor(() => expect(updateContestConfigurationMock).toHaveBeenCalledWith(expect.objectContaining({
      body: {
        contestType: 'PICK_EM',
        mode: 'STRAIGHT_UP',
        rankedTopN: null,
        maxEntriesPerSquad: 1,
        scoring: { scoringDefinition: 'CORRECT_PICK', settings: { pointsPerWin: 3, pickBasis: 'AGAINST_THE_SPREAD' } },
        name: 'Week 1 Pick’em',
      },
    })));
  });

  it('refuses points for a correct pick above the API\'s bounds, sending nothing', async () => {
    primePickEmMocks();
    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    fireEvent.change(await screen.findByTestId('edit-contest-pointsPerWin'), { target: { value: String(SCORING_BOUNDS.pointsPerWin.max + 1) } });
    fireEvent.click(screen.getByTestId('edit-contest-save'));

    expect(await screen.findByText(`Points for a correct pick must be at most ${String(SCORING_BOUNDS.pointsPerWin.max)}.`)).toBeInTheDocument();
    expect(updateContestConfigurationMock).not.toHaveBeenCalled();
  });
});
