import { ContestFormat, ContestType, GamePickBasis, PickEmMode, ScoringDefinition, Sport, sportVocabulary } from '@poolmaster/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { FormPage } from '@/features/shared/ui';
import { RULES_LIMITS } from '@/test/rules-bounds';
import { contestSetupPart, type ContestSetup } from './contest-form';
import { createContestWrite } from './contest-setup-writes';

// The limits the API gives for a contest's rules, as the form holds each field to its own.

type Configuration = ContestSetup['configuration'];

/** Limits of their own, apart from one another and from any the request itself has. */
const LIMITS: ContestSetup['rules']['limits'] = { ...RULES_LIMITS, rosterSizeMin: 4, rosterSizeMax: 7, picksPerEntryMax: 9, maxSquaresPerEntryMax: 11, livesMax: 2, rankedTopNMax: 13 };

const GOLF = { scoringDefinition: ScoringDefinition.STROKES_TO_PAR_TOTAL, settings: { unplayedRoundToPar: 8 } } as const;
const BUDGET: Configuration = { contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4, maxEntriesPerSquad: 1, scoring: GOLF };
const DRAW: Configuration = { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 3, countedScores: 2, maxEntriesPerSquad: 1, scoring: GOLF };
const PICK_EM: Configuration = { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: 10, maxEntriesPerSquad: 1, scoring: { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 1, pickBasis: GamePickBasis.STRAIGHT_UP } } };
const SQUARES: Configuration = { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10, maxEntriesPerSquad: 1, scoring: { scoringDefinition: ScoringDefinition.SQUARES_PERIOD_WIN } };
const SURVIVOR: Configuration = { contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true, maxEntriesPerSquad: 1, scoring: { scoringDefinition: ScoringDefinition.CORRECT_PICK } };

/** The rules of a preset in a form, which sends nothing. */
function renderRules(configuration: Configuration) {
  const vocabulary = sportVocabulary(Sport.GOLF);
  const setup = contestSetupPart({
    byeCountsAsWin: false,
    games: { canEndTied: false, periods: null },
    configuration,
    fixedEntryLimit: null,
    rules: { limits: LIMITS, participant: vocabulary.participant, salaryCap: null, tierCount: 0, tieredRosterChoices: [] },
    scoring: { contestFormat: ContestFormat.ROSTER, vocabulary },
  });
  const form = (
    <FormPage
      cancelTo="/"
      creates="Create"
      fields={setup.fields}
      request={() => { throw new Error('A rule past its limit was sent.'); }}
      schema={z.object(setup.shape)}
      testId="rules"
      title="Rules"
      values={setup.values}
      write={createContestWrite}
    />
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={createMemoryRouter([{ path: '/', element: form }])} />
    </QueryClientProvider>,
  );
}

describe('the limits the API gives for a contest\'s rules', () => {
  it.each([
    ['golfers per entry at the least', BUDGET, 'rosterSize', '3', /must be at least 4\./],
    ['golfers per entry at the most', BUDGET, 'rosterSize', '8', /must be at most 7\./],
    ['golfers dealt per entry', DRAW, 'picksPerEntry', '10', /must be at most 9\./],
    ['ranked games', PICK_EM, 'rankedTopN', '14', /must be at most 13\./],
    ['boxes per entry', SQUARES, 'maxSquaresPerEntry', '12', /must be at most 11\./],
  ])('hold %s, said under the field when one past it is sent', async (_what, configuration, field, past, sentence) => {
    renderRules(configuration);

    fireEvent.change(screen.getByTestId(`rules-${field}`), { target: { value: past } });
    fireEvent.click(screen.getByTestId('rules-save'));

    expect(await screen.findByText(sentence)).toBeInTheDocument();
  });

  it('give a survivor contest as many lives to choose from as the API allows, and no more', () => {
    renderRules(SURVIVOR);

    expect(screen.getByTestId('rules-lives-1')).toBeInTheDocument();
    expect(screen.getByTestId('rules-lives-2')).toBeInTheDocument();
    expect(screen.queryByTestId('rules-lives-3')).not.toBeInTheDocument();
  });
});
