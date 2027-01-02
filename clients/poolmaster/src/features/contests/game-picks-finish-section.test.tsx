import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GamePicksResponse } from '@/lib/api';
import { DataMemoryRouter } from '@/test/data-memory-router';
import { bindApiMocks } from '@/test/msw-api';
import { GamePicksFinishSection } from './game-picks-finish-section';
import { pickEmContestFixture, pickEmWeekFixture } from './test/pick-em-fixtures';

const saveGamePicksMock = vi.fn();
const submitGamePicksMock = vi.fn();

bindApiMocks({ saveGamePicks: saveGamePicksMock, submitGamePicks: submitGamePicksMock });

const PATH = { contestId: 'contest-1', entryId: 'entry-1', contestSeasonSlotId: 'contest-slot-week-1' };

/** A week whose picks the API says can be submitted, unless told otherwise. */
function week(overrides: Partial<GamePicksResponse> = {}): GamePicksResponse {
  return pickEmWeekFixture({ canEdit: true, submitRefusal: null, ...overrides });
}

function renderSection(gamePicks: GamePicksResponse, { entriesOpen = true, tiebreakerLabel = 'Tiebreaker' }: { entriesOpen?: boolean; tiebreakerLabel?: string | null } = {}) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DataMemoryRouter initialEntries={['/league/BIGDAWGS/contests/contest-1/entries/entry-1']}>
        <Routes>
          <Route
            element={(
              <GamePicksFinishSection
                contest={{ ...pickEmContestFixture(), entriesOpen }}
                contestSeasonSlotId={PATH.contestSeasonSlotId}
                entryId={PATH.entryId}
                gamePicks={gamePicks}
                submitLabel="Submit week"
                testId="finish"
                tiebreakerLabel={tiebreakerLabel}
              />
            )}
            path="/league/:leagueCode/contests/:contestId/entries/:entryId"
          />
          <Route element={<div data-testid="contest-page" />} path="/league/:leagueCode/contests/:contestId" />
        </Routes>
      </DataMemoryRouter>
    </QueryClientProvider>,
  );
}

const nameBox = () => screen.getByTestId<HTMLInputElement>('finish-entryName');
const guessBox = () => screen.getByTestId<HTMLInputElement>('finish-tiebreakerValue');
const button = () => screen.getByTestId('finish-save');
const type = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value } });

describe('the Name and submit section of a game pick screen', () => {
  beforeEach(() => {
    saveGamePicksMock.mockReset();
    submitGamePicksMock.mockReset();
    submitGamePicksMock.mockResolvedValue({ data: week({ status: 'SUBMITTED' }) });
  });

  it('on a draft, shows the saved name and guess with a button in the screen\'s own word that is on from the start', () => {
    renderSection(week({ tiebreakerValue: 41 }));

    expect(screen.getByRole('heading', { name: 'Name and submit' })).toBeInTheDocument();
    expect(nameBox()).toHaveValue('Morgan’s Picks');
    expect(guessBox()).toHaveValue('41');
    expect(button()).toHaveTextContent('Submit week');
    expect(button()).toBeEnabled();
  });

  it('submits a draft with neither the name nor the guess when neither was changed, and goes to the contest\'s page', async () => {
    renderSection(week({ tiebreakerValue: 41 }));

    fireEvent.click(button());

    await screen.findByTestId('contest-page');
    expect(submitGamePicksMock).toHaveBeenCalledTimes(1);
    expect(submitGamePicksMock).toHaveBeenCalledWith(expect.objectContaining({ path: PATH, body: {} }));
    expect(saveGamePicksMock).not.toHaveBeenCalled();
  });

  it('sends a changed name and a typed guess in the submit\'s one request, the name trimmed', async () => {
    renderSection(week());

    type(nameBox(), '  Sunday Best ');
    type(guessBox(), '47');
    fireEvent.click(button());

    await screen.findByTestId('contest-page');
    expect(submitGamePicksMock).toHaveBeenCalledWith(expect.objectContaining({ path: PATH, body: { entryName: 'Sunday Best', tiebreakerValue: 47 } }));
  });

  it('holds the button and says the API\'s reason while the picks cannot be submitted, and still takes the name', () => {
    renderSection(week({ submitRefusal: 'PICKS_INCOMPLETE' }));

    expect(button()).toHaveAttribute('aria-disabled', 'true');
    expect(button()).toHaveAccessibleDescription('Pick every game before you submit.');
    expect(nameBox()).toBeEnabled();
    fireEvent.click(button());
    expect(submitGamePicksMock).not.toHaveBeenCalled();
  });

  it('says the name is required under its box when it is emptied, and sends nothing', async () => {
    renderSection(week());

    type(nameBox(), '   ');
    fireEvent.click(button());

    expect(await screen.findByText('Entry name is required.')).toBeInTheDocument();
    expect(submitGamePicksMock).not.toHaveBeenCalled();
  });

  it('says at its box that a guess above the range the API gave is too big, and sends nothing', async () => {
    renderSection(week({ tiebreaker: { kind: 'GAME_TOTAL_POINTS', min: 0, max: 150 } }));

    type(guessBox(), '151');
    fireEvent.click(button());

    expect(await screen.findByText('Tiebreaker must be at most 150.')).toBeInTheDocument();
    expect(submitGamePicksMock).not.toHaveBeenCalled();
  });

  it('says at its box that a guess below the range the API gave is too small, and sends nothing', async () => {
    renderSection(week({ tiebreaker: { kind: 'GAME_TOTAL_POINTS', min: 10, max: 150 } }));

    type(guessBox(), '9');
    fireEvent.click(button());

    expect(await screen.findByText('Tiebreaker must be at least 10.')).toBeInTheDocument();
    expect(submitGamePicksMock).not.toHaveBeenCalled();
  });

  it('requires the guess where it is the form\'s only box, once the contest takes no more entries', async () => {
    renderSection(week(), { entriesOpen: false });

    fireEvent.click(button());

    expect(await screen.findByText('Tiebreaker is required.')).toBeInTheDocument();
    expect(submitGamePicksMock).not.toHaveBeenCalled();
  });

  it('says the guess is required under its box when it is left or made empty, and sends nothing', async () => {
    renderSection(week({ tiebreakerValue: 41 }));

    type(nameBox(), 'Sunday Best');
    type(guessBox(), '');
    fireEvent.click(button());

    expect(await screen.findByText('Tiebreaker is required.')).toBeInTheDocument();
    expect(submitGamePicksMock).not.toHaveBeenCalled();
    expect(nameBox()).toHaveValue('Sunday Best');
  });

  it('says a refusal the API gives about no one field at the top of the form, with what was typed kept, and stays', async () => {
    submitGamePicksMock.mockResolvedValue({ error: { error: { code: 'CONTEST_ENTRY_LOCKED', kind: 'CONFLICT', message: 'For the log.' } }, status: 409 });
    renderSection(week({ tiebreakerValue: 41 }));

    type(nameBox(), 'Sunday Best');
    fireEvent.click(button());

    await waitFor(() => expect(screen.getByTestId('finish-message')).toHaveTextContent('Contest entries can only be changed before the contest starts.'));
    expect(nameBox()).toHaveValue('Sunday Best');
    expect(screen.queryByTestId('contest-page')).not.toBeInTheDocument();
  });

  it('says a refused submit in the code\'s own plain sentence, with no sport word to fill', async () => {
    submitGamePicksMock.mockResolvedValue({ error: { error: { code: 'PREDICTION_WEEK_INCOMPLETE', kind: 'CONFLICT', message: 'For the log.' } }, status: 409 });
    renderSection(week({ tiebreakerValue: 41 }));

    fireEvent.click(button());

    await waitFor(() => expect(screen.getByTestId('finish-message')).toHaveTextContent('Pick every game before you submit.'));
  });

  it('draws no name box once the contest takes no more entries, and sends only the guess', async () => {
    renderSection(week(), { entriesOpen: false });

    expect(screen.queryByTestId('finish-entryName')).not.toBeInTheDocument();
    type(guessBox(), '38');
    fireEvent.click(button());

    await screen.findByTestId('contest-page');
    expect(submitGamePicksMock).toHaveBeenCalledWith(expect.objectContaining({ body: { tiebreakerValue: 38 } }));
  });

  it('draws no guess box in a contest with no tiebreaker', () => {
    renderSection(week({ tiebreaker: null }));
    expect(screen.queryByTestId('finish-tiebreakerValue')).not.toBeInTheDocument();
  });

  it.each(['PICKS_CLOSED', 'GAME_NOT_SET', 'LOCKED'] as const)('draws no guess box when the API says the guess cannot change (%s), though the picks still can', (tiebreakerRefusal) => {
    renderSection(week({ canEdit: true, tiebreakerRefusal }));
    expect(screen.queryByTestId('finish-tiebreakerValue')).not.toBeInTheDocument();
  });

  it('draws no guess box on a screen that names no tiebreaker to guess', () => {
    renderSection(week(), { tiebreakerLabel: null });
    expect(screen.queryByTestId('finish-tiebreakerValue')).not.toBeInTheDocument();
    expect(nameBox()).toBeInTheDocument();
  });

  it('keeps the submit button, with no box, on a draft whose name and guess can no longer change', async () => {
    renderSection(week({ tiebreaker: null }), { entriesOpen: false });

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    fireEvent.click(button());

    await screen.findByTestId('contest-page');
    expect(submitGamePicksMock).toHaveBeenCalledWith(expect.objectContaining({ body: {} }));
  });

  it('on a submitted entry, says Save, waits for a change, saves only what changed with no pick, and stays showing what the API answered', async () => {
    saveGamePicksMock.mockResolvedValue({ data: { ...week({ status: 'SUBMITTED', entryName: 'Sunday Best', tiebreakerValue: 41 }), returnedToDraft: false } });
    renderSection(week({ status: 'SUBMITTED', tiebreakerValue: 41 }));

    expect(button()).toHaveTextContent('Save');
    expect(button()).toBeDisabled();
    type(nameBox(), 'sunday best');
    fireEvent.click(button());

    await waitFor(() => expect(nameBox()).toHaveValue('Sunday Best'));
    expect(saveGamePicksMock).toHaveBeenCalledWith(expect.objectContaining({ path: PATH, body: { picks: [], entryName: 'sunday best' } }));
    expect(submitGamePicksMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('contest-page')).not.toBeInTheDocument();
    await waitFor(() => expect(button()).toBeDisabled());
  });

  it('draws nothing on a submitted entry whose name and guess can no longer change', () => {
    renderSection(week({ status: 'SUBMITTED', canEdit: false }), { entriesOpen: false });

    expect(screen.queryByTestId('finish-save')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Name and submit' })).not.toBeInTheDocument();
  });
});
