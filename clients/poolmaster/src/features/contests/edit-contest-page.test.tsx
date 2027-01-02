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
  it.each([
    ['the contest in Set up', '/league/BIGDAWGS/admin/contests/contest-1'],
    ['Edit contest', '/league/BIGDAWGS/admin/contests/contest-1/edit'],
  ])('keeps Preview contest entry off on %s with the reason the API gives, though its rules are ready to preview', async (_page, path) => {
    primeMocks({ managedContest: buildManagedContest({ previewRefusal: 'PICKS_NOT_TIERED' }) });

    renderAt(path);

    expect(await screen.findByRole('button', { name: 'Preview contest entry' })).toBeDisabled();
    fireEvent.click(screen.getByTestId('pick-preview-unavailable'));
    expect(await screen.findByTestId('pick-preview-unavailable-callout')).toHaveTextContent('You can preview the picks once every tier is filled.');
    expect(previewRosterPicksMock).not.toHaveBeenCalled();
  });
});

describe('Commissioner tools › Contests › one contest › Edit', () => {
  it('saves the name and rules in one request, unlimited entries sent as unlimited, previewing what members will see as they change, then returns to the contest page', async () => {
    primeMocks({
      managedContest: buildManagedContest({
        configuration: { id: 'config-1', contestId: 'contest-1', maxEntriesPerSquad: 2, contestType: 'TIERED', picksPerTier: 1, countedScores: 4, scoring: GOLF_SCORING },
      }),
    });
    updateContestConfigurationMock.mockResolvedValue(apiSuccess({ contest: buildManagedContest() }));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    expect(await screen.findByTestId('contest-name')).toHaveValue('Masters One-and-Done');
    expect(screen.getByTestId('contest-max-entries')).toHaveValue(2);
    expect(screen.getByTestId('edit-contest-event')).toHaveTextContent('The Masters');
    expect(within(screen.getByTestId('contest-members-will-see')).getByText('Masters One-and-Done')).toBeInTheDocument();
    expect(screen.getByTestId('contest-members-will-see-event')).toHaveTextContent('The Masters');
    const rulesBefore = screen.getByTestId('contest-members-will-see-row-note').textContent;
    fireEvent.change(screen.getByTestId('contest-name'), { target: { value: 'Masters Best Four' } });
    fireEvent.change(screen.getByTestId('contest-tiered-counted-scores'), { target: { value: '3' } });
    fireEvent.click(screen.getByTestId('contest-max-entries-unlimited'));
    expect(within(screen.getByTestId('contest-members-will-see')).getByText('Masters Best Four')).toBeInTheDocument();
    expect(screen.getByTestId('contest-members-will-see-row-note')).not.toHaveTextContent(rulesBefore);
    fireEvent.click(screen.getByTestId('edit-contest-save'));

    await waitFor(() => expect(updateContestConfigurationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { id: 'league-1', contestId: 'contest-1' },
        body: { contestType: 'TIERED', picksPerTier: 1, countedScores: 3, maxEntriesPerSquad: null, name: 'Masters Best Four' },
      }),
    ));
    expect(await screen.findByTestId('manage-contest-page')).toBeInTheDocument();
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

    fireEvent.change(await screen.findByTestId('contest-tiered-counted-scores'), { target: { value: '3' } });
    const preview = screen.getByRole('button', { name: 'Preview contest entry' });
    expect(preview.compareDocumentPosition(screen.getByTestId('edit-contest-save')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(preview);

    expect(await screen.findByTestId('pick-preview-ribbon')).toBeInTheDocument();
    await waitFor(() => expect(previewRosterPicksMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1' },
      body: expect.objectContaining({ rules: { contestType: 'TIERED', picksPerTier: 1, countedScores: 3 }, sportEventParticipantIds: [] }) as unknown,
    })));
    expect(updateContestConfigurationMock).not.toHaveBeenCalled();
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

    expect(await screen.findByTestId('contest-budget-roster-size')).toHaveValue(6);
    expect(screen.getByTestId('contest-budget-salary-cap')).toHaveTextContent('$50,000 salary cap');
    fireEvent.change(screen.getByTestId('contest-budget-roster-size'), { target: { value: '5' } });
    fireEvent.click(screen.getByTestId('edit-contest-save'));

    await waitFor(() => expect(updateContestConfigurationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        body: { contestType: 'BUDGET_PICK', rosterSize: 5, countedScores: 4, maxEntriesPerSquad: 1, name: 'Masters One-and-Done' },
      }),
    ));
  });

  it('refuses more scores that count than golfers picked, without sending anything', async () => {
    primeMocks();

    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    fireEvent.change(await screen.findByTestId('contest-tiered-counted-scores'), { target: { value: '7' } });
    fireEvent.click(screen.getByTestId('edit-contest-save'));

    expect(await screen.findByText('Scores that count must be between 1 and the 6 golfers picked.')).toBeInTheDocument();
    expect(updateContestConfigurationMock).not.toHaveBeenCalled();
  });

  it('leaves the name as it was when the rules are refused, and says the contest could not be saved', async () => {
    primeMocks();
    updateContestConfigurationMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR' } }, status: 500 });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    fireEvent.change(await screen.findByTestId('contest-name'), { target: { value: 'Masters Best Four' } });
    fireEvent.click(screen.getByTestId('edit-contest-save'));

    expect(await screen.findByText('We could not save that contest. Please try again.')).toBeInTheDocument();
    expect(updateContestConfigurationMock).toHaveBeenCalled();
  });

  it('says what the API refused when it refuses the place points as rising, instead of a generic failure', async () => {
    primeMocks();
    updateContestConfigurationMock.mockResolvedValue({
      error: { error: { code: 'FST_ERR_VALIDATION', kind: 'INVALID_REQUEST', message: 'A better finishing place cannot score fewer points than a worse one.', details: [{ path: ['scoring', 'settings', 'places'], message: 'A better finishing place cannot score fewer points than a worse one.' }] } },
      status: 400,
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    fireEvent.change(await screen.findByTestId('contest-name'), { target: { value: 'Masters Best Four' } });
    fireEvent.click(screen.getByTestId('edit-contest-save'));

    expect(await screen.findByText('A better finishing place cannot score fewer points than a worse one.')).toBeInTheDocument();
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

    expect(await screen.findByTestId('contest-bracket-rules')).toHaveTextContent('Fill in the whole bracket before the first game');
    fireEvent.change(screen.getByTestId('contest-max-entries'), { target: { value: '2' } });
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

    const points = await screen.findByTestId('contest-scoring-points-per-correct-pick');
    expect(points).toHaveValue(1);
    expect(points).toHaveAttribute('min', String(SCORING_BOUNDS.pointsPerWin.min));
    expect(points).toHaveAttribute('max', String(SCORING_BOUNDS.pointsPerWin.max));
    fireEvent.change(points, { target: { value: '3' } });
    expect(screen.getByTestId('contest-members-will-see-row-note')).toHaveTextContent('A correct pick scores 3 points.');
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

    fireEvent.change(await screen.findByTestId('contest-scoring-points-per-correct-pick'), { target: { value: String(SCORING_BOUNDS.pointsPerWin.max + 1) } });
    fireEvent.click(screen.getByTestId('edit-contest-save'));

    expect(await screen.findByText('Points for a correct pick must be a whole number in range.')).toBeInTheDocument();
    expect(updateContestConfigurationMock).not.toHaveBeenCalled();
  });
});
