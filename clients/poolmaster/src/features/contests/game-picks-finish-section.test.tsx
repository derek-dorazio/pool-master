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

type SectionOptions = { entriesOpen?: boolean; tiebreakerLabel?: string | null };

function sectionWith(queryClient: QueryClient, gamePicks: GamePicksResponse, { entriesOpen = true, tiebreakerLabel = 'Tiebreaker' }: SectionOptions = {}) {
  return (
    <QueryClientProvider client={queryClient}>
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
    </QueryClientProvider>
  );
}

/** Draws the section, and gives `shows` to draw it again on a later read of the picks. */
function renderSection(gamePicks: GamePicksResponse, options: SectionOptions = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { rerender } = render(sectionWith(queryClient, gamePicks, options));
  return { shows: (next: GamePicksResponse) => rerender(sectionWith(queryClient, next, options)) };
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
    expect(button()).toHaveAccessibleDescription('Make every pick before you submit.');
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

    await waitFor(() => expect(screen.getByTestId('finish-message')).toHaveTextContent('Make every pick before you submit.'));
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

  it.each([
    ['PICKS_CLOSED', 'These picks are closed, so the tiebreaker can’t change.'],
    ['GAME_NOT_SET', 'Opens once the tiebreaker’s game and its time are set.'],
    ['LOCKED', 'The tiebreaker is locked.'],
  ] as const)('shows the saved guess held, with the API\'s reason (%s) under it and no box to type in, while the name can still change', (tiebreakerRefusal, words) => {
    renderSection(week({ tiebreakerRefusal, tiebreakerValue: 41 }));

    expect(screen.getByTestId('finish-tiebreakerValue')).toHaveTextContent('41');
    expect(screen.getByTestId('finish-tiebreakerValue')).not.toBeInstanceOf(HTMLInputElement);
    expect(screen.getByText(words)).toBeInTheDocument();
    expect(nameBox()).toHaveValue(week().entryName);
  });

  it('asks for no guess where the guess is held and empty: the form\'s own check passes, and the submit carries the changed name and no guess', async () => {
    renderSection(week({ tiebreakerRefusal: 'GAME_NOT_SET', tiebreakerValue: null }));

    type(nameBox(), 'Sunday Best');
    fireEvent.click(button());

    await screen.findByTestId('contest-page');
    expect(submitGamePicksMock).toHaveBeenCalledWith(expect.objectContaining({ body: { entryName: 'Sunday Best' } }));
  });

  it('keeps Submit, with the guess held and no box, on a draft whose name is closed, and sends neither', async () => {
    renderSection(week({ tiebreakerRefusal: 'LOCKED', tiebreakerValue: 41 }), { entriesOpen: false });

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.getByTestId('finish-tiebreakerValue')).toHaveTextContent('41');
    fireEvent.click(button());

    await screen.findByTestId('contest-page');
    expect(submitGamePicksMock).toHaveBeenCalledWith(expect.objectContaining({ body: {} }));
  });

  it('on a draft with the name closed and an empty held guess, the form\'s own check asks for nothing and the submit is sent with neither', async () => {
    renderSection(week({ tiebreakerRefusal: 'GAME_NOT_SET', tiebreakerValue: null }), { entriesOpen: false });

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    fireEvent.click(button());

    await screen.findByTestId('contest-page');
    expect(submitGamePicksMock).toHaveBeenCalledWith(expect.objectContaining({ body: {} }));
  });

  it('on a submitted entry with the guess held, saves a changed name alone', async () => {
    saveGamePicksMock.mockResolvedValue({ data: { ...week({ status: 'SUBMITTED', entryName: 'Sunday Best', tiebreakerRefusal: 'LOCKED', tiebreakerValue: 41 }), returnedToDraft: false } });
    renderSection(week({ status: 'SUBMITTED', tiebreakerRefusal: 'LOCKED', tiebreakerValue: 41 }));

    type(nameBox(), 'Sunday Best');
    fireEvent.click(button());

    await waitFor(() => expect(saveGamePicksMock).toHaveBeenCalledWith(expect.objectContaining({ path: PATH, body: { picks: [], entryName: 'Sunday Best' } })));
  });

  it('holds the guess with the API\'s reason as soon as a later read says it can no longer change, and drops what was typed in its box', () => {
    const { shows } = renderSection(week({ tiebreakerValue: 41 }));
    type(guessBox(), '38');

    shows(week({ tiebreakerRefusal: 'LOCKED', tiebreakerValue: 41 }));

    expect(screen.getByTestId('finish-tiebreakerValue')).not.toBeInstanceOf(HTMLInputElement);
    expect(screen.getByTestId('finish-tiebreakerValue')).toHaveTextContent('41');
    expect(screen.getByText('The tiebreaker is locked.')).toBeInTheDocument();
  });

  it('gives the box back, on the saved guess, when a later read says the guess can change again', () => {
    const { shows } = renderSection(week({ tiebreakerRefusal: 'GAME_NOT_SET', tiebreakerValue: null }));
    expect(screen.getByTestId('finish-tiebreakerValue')).not.toBeInstanceOf(HTMLInputElement);

    shows(week({ tiebreakerRefusal: null, tiebreakerValue: null }));

    expect(guessBox()).toBeInstanceOf(HTMLInputElement);
    expect(guessBox()).toHaveValue('');
    expect(screen.queryByText('Opens once the tiebreaker’s game and its time are set.')).not.toBeInTheDocument();
  });

  it('draws nothing on another team\'s entry: no name, no guess and no button', () => {
    renderSection(week({ ownEntry: false, tiebreakerValue: 41 }));

    expect(screen.queryByRole('heading', { name: 'Name and submit' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('finish-tiebreakerValue')).not.toBeInTheDocument();
    expect(screen.queryByTestId('finish-save')).not.toBeInTheDocument();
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

  it('on a submitted entry whose name is closed and guess is held, shows both as plain rows with the API\'s reason, and no box or button', () => {
    renderSection(week({ status: 'SUBMITTED', canEdit: false, tiebreakerValue: 41 }), { entriesOpen: false });

    expect(screen.getByRole('heading', { name: 'Name and submit' })).toBeInTheDocument();
    expect(screen.getByTestId('finish-entryName')).toHaveTextContent(week().entryName);
    expect(screen.getByTestId('finish-tiebreakerValue')).toHaveTextContent('41');
    expect(screen.getByTestId('finish-tiebreakerValue-note')).toHaveTextContent('These picks are closed, so the tiebreaker can’t change.');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('says "No guess" on that plain row when the entry gave none, with the API\'s reason under it', () => {
    renderSection(week({ status: 'SUBMITTED', canEdit: false, tiebreakerValue: null }), { entriesOpen: false });

    expect(screen.getByTestId('finish-tiebreakerValue')).toHaveTextContent('No guess');
    expect(screen.getByTestId('finish-tiebreakerValue-note')).toHaveTextContent('These picks are closed, so the tiebreaker can’t change.');
  });

  it('draws nothing on a submitted entry whose name is closed in a contest with no tiebreaker', () => {
    renderSection(week({ status: 'SUBMITTED', canEdit: false, tiebreaker: null }), { entriesOpen: false });

    expect(screen.queryByTestId('finish-save')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Name and submit' })).not.toBeInTheDocument();
  });
});
