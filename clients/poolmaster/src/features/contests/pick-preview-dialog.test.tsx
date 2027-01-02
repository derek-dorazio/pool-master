import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SportEventParticipantStatus } from '@poolmaster/contract';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GamePickPreviewResponse, RosterPickPreviewResponse } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { PickPreviewAction } from './pick-preview-dialog';
import { tournamentBracket } from './test/bracket-tournament-fixture';
import { awayAtHomeSides } from './test/game-pick-sides';
import { weekSlot } from './test/round-slots';

const {
  createContestMock,
  previewGamePicksMock,
  previewRosterPicksMock,
  saveGamePicksMock,
  selectContestPickMock,
} = vi.hoisted(() => ({
  createContestMock: vi.fn(),
  previewGamePicksMock: vi.fn(),
  previewRosterPicksMock: vi.fn(),
  saveGamePicksMock: vi.fn(),
  selectContestPickMock: vi.fn(),
}));

bindApiMocks({
  createContest: createContestMock,
  previewGamePicks: previewGamePicksMock,
  previewRosterPicks: previewRosterPicksMock,
  saveGamePicks: saveGamePicksMock,
  selectContestPick: selectContestPickMock,
});

const golfEvent = { id: 'event-golf', name: 'The Masters', weekName: null, sport: 'GOLF' } as const;
const nflEvent = { id: 'event-nfl', name: null, weekName: { league: 'NFL', weekNumber: 12 }, sport: 'FOOTBALL' } as const;

function golferRow(id: string, name: string, selected: readonly string[]) {
  return { sportEventParticipantId: id, participantId: `p-${id}`, participantName: name, status: SportEventParticipantStatus.ACTIVE, seedNumber: null, isAvailable: true, pickRefusal: null, isSelected: selected.includes(id) };
}

/** The Masters' first two tiers, one pick from each, with `selected` the trial picks the server answers with. */
function rosterPreview(selected: readonly string[] = []): RosterPickPreviewResponse {
  const tier = (groupNumber: number, rows: Array<[string, string]>) => ({
    groupId: `tier-${groupNumber}`,
    groupName: `Tier ${groupNumber}`,
    groupNumber,
    picksFromGroup: 1,
    selectedParticipantIds: rows.map(([id]) => id).filter((id) => selected.includes(id)),
    participants: rows.map(([id, name]) => golferRow(id, name, selected)),
  });
  return {
    sportEventId: golfEvent.id,
    contestType: 'TIERED',
    rosterSize: 2,
    selectionGroups: [
      tier(1, [['sep-scheffler', 'Scottie Scheffler'], ['sep-mcilroy', 'Rory McIlroy']]),
      tier(2, [['sep-aberg', 'Ludvig Aberg'], ['sep-morikawa', 'Collin Morikawa']]),
    ],
    pickCount: selected.length,
    isComplete: selected.length === 2,
    lineupSummary: null,
  };
}

const bills = { sportEventParticipantId: 'sep-bills', participantId: 'p-bills', name: 'Bills', shortName: null, seedNumber: null };
const chiefs = { sportEventParticipantId: 'sep-chiefs', participantId: 'p-chiefs', name: 'Chiefs', shortName: null, seedNumber: null };

function gamesPreview(overrides: Partial<GamePickPreviewResponse> = {}, pickedTeam: typeof bills | null = null): GamePickPreviewResponse {
  return {
    sportEventId: nflEvent.id,
    contestType: 'PICK_EM',
    entryMethod: 'GAME_PICKS',
    onePickPerRound: false,
    mode: 'STRAIGHT_UP',
    againstTheSpread: true,
    slate: null,
    pickedCount: pickedTeam ? 1 : 0,
    gameCount: 1,
    confidenceCount: null,
    confidenceValues: [],
    tiebreakerMatchId: 'match-1',
    bracket: null,
    games: [{
      sportEventRoundMatchId: 'match-1',
      matchNumber: 1,
      roundNumber: 1,
      slot: weekSlot(1),
      isFinal: false,
      kickoff: '2099-11-22T18:00:00.000Z',
      kickoffScheduled: true,
      locksAt: null,
      status: 'SCHEDULED',
      isNeutralSite: false,
      seedGroupId: null,
      seedGroupName: null,
      sides: awayAtHomeSides(bills, chiefs, { spread: 3.5 }),
      locked: false,
      inSlate: true,
      canPick: true,
      pick: pickedTeam
        ? { sportEventParticipantId: pickedTeam.sportEventParticipantId, fedSeasonSeatId: null, sideNumber: pickedTeam === bills ? 1 : 2, confidence: null }
        : null,
    }],
    ...overrides,
  };
}

type ActionProps = ComponentProps<typeof PickPreviewAction>;

function renderAction(overrides: Partial<ActionProps> = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <PickPreviewAction
          configuration={{ maxEntriesPerSquad: null, contestType: 'TIERED', picksPerTier: 1, countedScores: 2 }}
          contestName="Masters Pool"
          event={golfEvent}
          leagueId="league-1"
          previewRefusal={null}
          scoring={{ scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } }}
          tiebreaker={null}
          {...overrides}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** Finds a golfer's row in the previewed lineup, opening every folded tier as it is drawn. */
function rowInOpenTiers(testId: string) {
  return waitFor(() => {
    for (const toggle of screen.queryAllByRole('button', { expanded: false })) {
      if (toggle.getAttribute('data-testid')?.startsWith('contest-entry-group-')) fireEvent.click(toggle);
    }
    return screen.getByTestId(testId);
  });
}

const openPreview = () => fireEvent.click(screen.getByRole('button', { name: 'Preview contest entry' }));

describe('Preview contest entry', () => {
  afterEach(() => {
    for (const mock of [createContestMock, previewGamePicksMock, previewRosterPicksMock, saveGamePicksMock, selectContestPickMock]) {
      mock.mockReset();
    }
  });

  it('opens a golf setup\'s tier screen under the ribbon, from the form\'s unsaved rules, with no trial picks', async () => {
    previewRosterPicksMock.mockResolvedValue({ data: rosterPreview() });
    renderAction();

    openPreview();

    const dialog = await screen.findByTestId('pick-preview-dialog');
    expect(within(dialog).getByRole('heading', { name: 'Masters Pool · The Masters' })).toBeInTheDocument();
    expect(within(dialog).getByTestId('pick-preview-ribbon')).toHaveTextContent('Preview · this is what members pick from. Nothing is saved.');
    expect(await rowInOpenTiers('contest-entry-participant-sep-scheffler')).toHaveTextContent('Scottie Scheffler');
    expect(previewRosterPicksMock).toHaveBeenCalledWith({
      path: { id: 'league-1' },
      body: { sportEventId: golfEvent.id, rules: { contestType: 'TIERED', picksPerTier: 1, countedScores: 2 }, sportEventParticipantIds: [] },
    });
  });

  it('says why the server refuses the preview, with no retry, since asking again cannot help', async () => {
    previewRosterPicksMock.mockResolvedValue({ error: { error: { code: 'CONTEST_RULES_INVALID', kind: 'INVALID_REQUEST', message: 'Pick at least one golfer per tier.' } }, status: 400 });
    renderAction();

    openPreview();

    const refusal = await screen.findByTestId('pick-preview-error');
    expect(refusal).toHaveTextContent('We could not draw the picks page.');
    expect(within(refusal).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-entry-participant-sep-scheffler')).not.toBeInTheDocument();
  });

  it('says the picks page could not be drawn, with a retry that draws it, when the server faults', async () => {
    previewRosterPicksMock
      .mockResolvedValueOnce({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'boom' } }, status: 500 })
      .mockResolvedValue({ data: rosterPreview() });
    renderAction();

    openPreview();

    const failed = await screen.findByTestId('pick-preview-error');
    expect(failed).toHaveTextContent('We could not draw the picks page. Please try again.');
    fireEvent.click(within(failed).getByRole('button', { name: 'Try again' }));
    expect(await rowInOpenTiers('contest-entry-participant-sep-scheffler')).toBeInTheDocument();
  });

  it('closes the preview from its Close button, leaving the setup form as it was', async () => {
    previewRosterPicksMock.mockResolvedValue({ data: rosterPreview() });
    renderAction();
    openPreview();
    const dialog = await screen.findByTestId('pick-preview-dialog');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));

    await waitFor(() => expect(screen.queryByTestId('pick-preview-dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Preview contest entry' })).toBeEnabled();
    expect(createContestMock).not.toHaveBeenCalled();
  });

  it('sends each tapped golfer as a trial pick and saves nothing: no contest, entry or pick is written', async () => {
    previewRosterPicksMock.mockImplementation(({ body }: { body: { sportEventParticipantIds: string[] } }) =>
      Promise.resolve({ data: rosterPreview(body.sportEventParticipantIds) }));
    renderAction();
    openPreview();

    fireEvent.click(await rowInOpenTiers('contest-entry-participant-sep-scheffler'));

    await waitFor(() => expect(previewRosterPicksMock).toHaveBeenLastCalledWith(expect.objectContaining({
      body: expect.objectContaining({ sportEventParticipantIds: ['sep-scheffler'] }) as unknown,
    })));
    // The ribbon says nothing is saved, so the tier counts what is picked, never "saved".
    await waitFor(() => expect(screen.getByTestId('contest-entry-group-tier-1-row')).toHaveTextContent('1/1 picked'));
    expect(createContestMock).not.toHaveBeenCalled();
    expect(selectContestPickMock).not.toHaveBeenCalled();
    expect(saveGamePicksMock).not.toHaveBeenCalled();
  });

  it('draws a pick\'em setup\'s games with their spreads, asking for them by its scoring\'s pick basis, and a tap only asks for the screen again', async () => {
    previewGamePicksMock.mockImplementation(({ body }: { body: { change?: unknown } }) =>
      Promise.resolve({ data: gamesPreview({}, body.change ? bills : null) }));
    renderAction({
      configuration: { maxEntriesPerSquad: null, contestType: 'PICK_EM', mode: 'STRAIGHT_UP', rankedTopN: null },
      scoring: { scoringDefinition: 'CORRECT_PICK', settings: { pointsPerWin: 1, pickBasis: 'AGAINST_THE_SPREAD' } },
      contestName: 'Week 12 Pick\'em',
      event: nflEvent,
    });
    openPreview();

    const billsChoice = await screen.findByTestId('pick-em-game-1-1-team-sep-bills');
    expect(billsChoice).toHaveTextContent('+3.5');
    expect(screen.getByRole('heading', { name: 'Week 12 Pick\'em · NFL Week 12' })).toBeInTheDocument();
    fireEvent.click(billsChoice);

    await waitFor(() => expect(previewGamePicksMock).toHaveBeenLastCalledWith({
      path: { id: 'league-1' },
      body: {
        sportEventId: nflEvent.id,
        rules: { contestType: 'PICK_EM', mode: 'STRAIGHT_UP', rankedTopN: null },
        picks: [],
        change: { sportEventRoundMatchId: 'match-1', sportEventParticipantId: 'sep-bills' },
        pickBasis: 'AGAINST_THE_SPREAD',
      },
    }));
    expect(saveGamePicksMock).not.toHaveBeenCalled();
  });

  it.each([
    { mode: 'CONFIDENCE', numbers: 1 },
    { mode: 'STRAIGHT_UP', numbers: 0 },
  ] as const)('numbers each pick of a $mode pool preview $numbers time(s)', async ({ mode, numbers }) => {
    previewGamePicksMock.mockResolvedValue({ data: gamesPreview({ mode, confidenceCount: 1, confidenceValues: [1] }, bills) });
    renderAction({
      configuration: { maxEntriesPerSquad: null, contestType: 'PICK_EM', mode, rankedTopN: null },
      event: nflEvent,
    });
    openPreview();

    await screen.findByTestId('pick-em-game-1-1-team-sep-bills');
    expect(screen.queryAllByLabelText('Confidence, Bills')).toHaveLength(numbers);
  });

  it('drops a trial pick whose golfer has left the field from the next tap\'s request', async () => {
    const withoutScheffler = (selected: readonly string[]) => {
      const preview = rosterPreview(selected);
      return {
        ...preview,
        selectionGroups: preview.selectionGroups.map((group) => ({
          ...group,
          selectedParticipantIds: group.selectedParticipantIds.filter((id) => id !== 'sep-scheffler'),
          participants: group.participants.filter((row) => row.sportEventParticipantId !== 'sep-scheffler'),
        })),
      };
    };
    previewRosterPicksMock
      .mockResolvedValueOnce({ data: rosterPreview() })
      .mockImplementation(({ body }: { body: { sportEventParticipantIds: string[] } }) =>
        Promise.resolve({ data: withoutScheffler(body.sportEventParticipantIds) }));
    renderAction();
    openPreview();

    fireEvent.click(await rowInOpenTiers('contest-entry-participant-sep-scheffler'));
    await waitFor(() => expect(screen.queryByTestId('contest-entry-participant-sep-scheffler')).not.toBeInTheDocument());
    fireEvent.click(await screen.findByTestId('contest-entry-participant-sep-mcilroy'));

    await waitFor(() => expect(previewRosterPicksMock).toHaveBeenLastCalledWith(expect.objectContaining({
      body: expect.objectContaining({ sportEventParticipantIds: ['sep-mcilroy'] }) as unknown,
    })));
  });

  it('says why, with Try again, when a tap\'s own answer fails, and draws the screen again once it succeeds', async () => {
    previewRosterPicksMock.mockResolvedValueOnce({ data: rosterPreview() });
    previewRosterPicksMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } }, status: 500 });
    renderAction({ contestName: ' ' });
    openPreview();
    expect(await screen.findByRole('heading', { name: 'Untitled contest · The Masters' })).toBeInTheDocument();

    fireEvent.click(await rowInOpenTiers('contest-entry-participant-sep-scheffler'));

    const failed = await screen.findByTestId('pick-preview-error');
    previewRosterPicksMock.mockResolvedValue({ data: rosterPreview(['sep-scheffler']) });
    fireEvent.click(within(failed).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByTestId('contest-entry-group-tier-1-row')).toHaveTextContent('1/1 picked'));
  });

  it('tries a confidence value on a picked team', async () => {
    const confidence = { mode: 'CONFIDENCE', confidenceCount: 2, confidenceValues: [1, 2] } satisfies Partial<GamePickPreviewResponse>;
    const picked = gamesPreview(confidence, bills);
    previewGamePicksMock.mockResolvedValue({ data: picked });
    renderAction({ configuration: { maxEntriesPerSquad: null, contestType: 'PICK_EM', mode: 'CONFIDENCE', rankedTopN: null }, event: nflEvent });
    openPreview();

    fireEvent.change(await screen.findByRole('combobox', { name: /Bills/ }), { target: { value: '2' } });

    await waitFor(() => expect(previewGamePicksMock).toHaveBeenLastCalledWith(expect.objectContaining({
      body: expect.objectContaining({ change: { sportEventRoundMatchId: 'match-1', sportEventParticipantId: 'sep-bills', confidence: 2 } }) as unknown,
    })));
  });

  it('takes a pick\'em preview\'s tiebreaker as typed, with no Save button and nothing reading "saved"', async () => {
    previewGamePicksMock.mockResolvedValue({ data: gamesPreview() });
    renderAction({
      configuration: { maxEntriesPerSquad: null, contestType: 'PICK_EM', mode: 'STRAIGHT_UP', rankedTopN: null },
      event: nflEvent,
      tiebreaker: { kind: 'GAME_TOTAL_POINTS', min: 0, max: 999 },
    });
    openPreview();

    const input = await screen.findByTestId('pick-em-tiebreaker-input');
    expect(screen.queryByTestId('pick-em-tiebreaker-save')).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: '47' } });

    expect(screen.getByTestId('pick-em-tiebreaker-input')).toHaveValue(47);
    expect(screen.queryByTestId('pick-em-tiebreaker-saved')).not.toBeInTheDocument();
    expect(saveGamePicksMock).not.toHaveBeenCalled();
  });

  it('draws a bracket setup on the bracket board from its starting round, with the champion the answer names for the trial picks', async () => {
    previewGamePicksMock.mockResolvedValue({
      data: gamesPreview({
        contestType: 'BRACKET',
        entryMethod: 'BRACKET',
        mode: null,
        againstTheSpread: false,
        bracket: { currentRoundNumber: 1, champion: { team: bills, fedSeat: null, isOut: false } },
        games: gamesPreview().games.map((game) => ({ ...game, isFinal: true })),
      }),
    });
    renderAction({
      configuration: { maxEntriesPerSquad: null, contestType: 'BRACKET' },
      contestName: 'Playoff Bracket',
      event: nflEvent,
    });
    openPreview();

    expect(await screen.findByTestId('bracket-board')).toBeInTheDocument();
    expect(screen.getByTestId('bracket-champion-name')).toHaveTextContent('Bills');
    expect(previewGamePicksMock).toHaveBeenCalledWith(expect.objectContaining({
      body: expect.objectContaining({ rules: { contestType: 'BRACKET' } }) as unknown,
    }));
  });

  it('opens a bracket setup on a phone at the round the answer says it is on', async () => {
    const { games, ...bracket } = tournamentBracket({ playedRounds: 1 });
    previewGamePicksMock.mockResolvedValue({
      data: gamesPreview({ contestType: 'BRACKET', entryMethod: 'BRACKET', mode: null, againstTheSpread: false, bracket, games: games.map((game) => ({ ...game, pick: null })) }),
    });
    renderAction({ configuration: { maxEntriesPerSquad: null, contestType: 'BRACKET' }, event: nflEvent });
    openPreview();

    await screen.findByTestId('bracket-board');
    expect(screen.getAllByTestId('bracket-round-nav-shown').map((round) => round.textContent)).toEqual(['Round of 32', 'Sweet 16']);
  });

  it('draws a survivor setup\'s games as one set of choices, since the week takes one team among them all', async () => {
    previewGamePicksMock.mockResolvedValue({ data: gamesPreview({ contestType: 'SURVIVOR', onePickPerRound: true, mode: null, againstTheSpread: false }) });
    renderAction({
      configuration: { maxEntriesPerSquad: null, contestType: 'SURVIVOR', lives: 1, reuseTeamsOnceAllUsed: false },
      event: nflEvent,
    });
    openPreview();

    const set = await screen.findByRole('radiogroup', { name: 'Pick a winner' });
    expect(within(set).getByTestId('pick-em-game-1-1-team-sep-bills')).toBeInTheDocument();
  });

  it('keeps the button off, with the API\'s reason behind a (?), while the picks cannot be previewed', () => {
    renderAction({ previewRefusal: 'FIELD_NOT_LOADED' });

    expect(screen.getByRole('button', { name: 'Preview contest entry' })).toBeDisabled();
    expect(screen.getByTestId('pick-preview-unavailable')).toBeInTheDocument();
    expect(previewRosterPicksMock).not.toHaveBeenCalled();
  });
});
