import { fireEvent, render, screen } from '@testing-library/react';
import { PickEmMode, ContestType, Sport, sportVocabulary } from '@poolmaster/contract';
import { describe, expect, it, vi } from 'vitest';
import { ContestRulesFields } from './contest-rules-fields';
import { RULES_LIMITS, tieredChoices } from '@/test/rules-bounds';
import type { ContestRulesBounds } from './contest-rules/rules-module';
import { SETUP_RULES_VALUES } from './test/contest-rules-values';

/** The API's bounds for an event with no tiers yet, and for six tiers of five. */
const NO_TIERS: ContestRulesBounds = { limits: RULES_LIMITS, fixedEntryLimit: null, tieredRosterChoices: [] };
const SIX_TIERS: ContestRulesBounds = { limits: RULES_LIMITS, fixedEntryLimit: null, tieredRosterChoices: tieredChoices(6, 5) };

const TEAM = sportVocabulary(Sport.FOOTBALL).participant;

describe('contest rules fields for a pick\'em contest', () => {
  it('offers the two modes instead of roster size and scores that count, and reports the mode chosen', () => {
    const onChange = vi.fn();
    render(
      <ContestRulesFields
        bounds={NO_TIERS}
        onChange={onChange}
        participant={TEAM}
        salaryCap={null}
        contestType={ContestType.PICK_EM}
        tierCount={0}
        values={SETUP_RULES_VALUES}
      />,
    );

    expect(screen.getByTestId('contest-pick-em-mode-STRAIGHT_UP')).toBeChecked();
    expect(screen.getByText('Pick the winner of every game.')).toBeInTheDocument();
    expect(screen.queryByText('Scores that count')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('contest-pick-em-mode-CONFIDENCE'));

    expect(onChange).toHaveBeenCalledWith({ pickEmMode: PickEmMode.CONFIDENCE });
  });

  it('offers no against-the-spread box: the setup\'s scoring decides it', () => {
    render(
      <ContestRulesFields
        bounds={NO_TIERS}
        onChange={vi.fn()}
        participant={TEAM}
        salaryCap={null}
        contestType={ContestType.PICK_EM}
        tierCount={0}
        values={SETUP_RULES_VALUES}
      />,
    );

    expect(screen.queryByTestId('contest-pick-em-against-the-spread')).not.toBeInTheDocument();
  });

  it('offers no ranked-games box on a league whose feed sends no weekly poll', () => {
    render(
      <ContestRulesFields bounds={NO_TIERS} onChange={vi.fn()} participant={TEAM} salaryCap={null} contestType={ContestType.PICK_EM} tierCount={0} values={SETUP_RULES_VALUES} />,
    );

    expect(screen.queryByTestId('contest-pick-em-ranked')).not.toBeInTheDocument();
  });

  it('offers ranked games only on a league with a poll, starting the top N at the poll\'s size when ticked', () => {
    const onChange = vi.fn();
    const ranked: ContestRulesBounds = { limits: { ...RULES_LIMITS, rankedTopNMax: 25 }, fixedEntryLimit: null, tieredRosterChoices: [] };
    render(
      <ContestRulesFields bounds={ranked} onChange={onChange} participant={TEAM} salaryCap={null} contestType={ContestType.PICK_EM} tierCount={0} values={SETUP_RULES_VALUES} />,
    );

    expect(screen.queryByTestId('contest-pick-em-ranked-top-n')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('contest-pick-em-ranked'));

    expect(onChange).toHaveBeenCalledWith({ pickEmRanked: true, pickEmRankedTopN: '25' });
  });

  it('shows the top N input with the saved value when ranked games are on', () => {
    const ranked: ContestRulesBounds = { limits: { ...RULES_LIMITS, rankedTopNMax: 25 }, fixedEntryLimit: null, tieredRosterChoices: [] };
    render(
      <ContestRulesFields bounds={ranked} onChange={vi.fn()} participant={TEAM} salaryCap={null} contestType={ContestType.PICK_EM} tierCount={0} values={{ ...SETUP_RULES_VALUES, pickEmRanked: true, pickEmRankedTopN: '10' }} />,
    );

    expect(screen.getByTestId('contest-pick-em-ranked-top-n')).toHaveValue(10);
    expect(screen.getByText(/ranked in the top 10 of that week/)).toBeInTheDocument();
  });
});

describe('contest rules fields for a survivor contest', () => {
  it('lets teams be picked again once every team is used, on by default, reports it when unticked, and says so in the rules', () => {
    const onChange = vi.fn();
    render(
      <ContestRulesFields
        bounds={NO_TIERS}
        onChange={onChange}
        participant={TEAM}
        salaryCap={null}
        contestType={ContestType.SURVIVOR}
        tierCount={0}
        values={SETUP_RULES_VALUES}
      />,
    );

    expect(screen.getByTestId('contest-survivor-reuse-teams')).toBeChecked();
    expect(screen.getByTestId('contest-survivor-rules')).toHaveTextContent('never the same team twice until every team has been picked');
    fireEvent.click(screen.getByTestId('contest-survivor-reuse-teams'));

    expect(onChange).toHaveBeenCalledWith({ survivorReuseTeams: false });
  });

  it('offers Lives of 1 or 2, starting at 1, reports the choice, and names the second life in the rules only with 2', () => {
    const onChange = vi.fn();
    const props = { bounds: NO_TIERS, onChange, participant: TEAM, salaryCap: null, contestType: ContestType.SURVIVOR, tierCount: 0 } as const;
    const { rerender } = render(<ContestRulesFields {...props} values={SETUP_RULES_VALUES} />);

    expect(screen.getByTestId('contest-survivor-lives-1')).toBeChecked();
    expect(screen.getByTestId('contest-survivor-rules')).not.toHaveTextContent('lose once');
    fireEvent.click(screen.getByTestId('contest-survivor-lives-2'));
    expect(onChange).toHaveBeenCalledWith({ survivorLives: 2 });

    rerender(<ContestRulesFields {...props} values={{ ...SETUP_RULES_VALUES, survivorLives: 2 }} />);
    expect(screen.getByTestId('contest-survivor-rules')).toHaveTextContent('You can lose once and stay in; a second loss puts you out.');
  });

  it('offers no Lives choice before a setup brings the API\'s limits, holding no number of lives of its own', () => {
    const unbounded: ContestRulesBounds = { limits: null, fixedEntryLimit: null, tieredRosterChoices: [] };
    render(<ContestRulesFields bounds={unbounded} contestType={ContestType.SURVIVOR} onChange={vi.fn()} participant={TEAM} salaryCap={null} tierCount={0} values={SETUP_RULES_VALUES} />);

    expect(screen.getByTestId('contest-survivor-rules')).toBeInTheDocument();
    expect(screen.queryByTestId('contest-survivor-lives-1')).not.toBeInTheDocument();
  });
});

describe('contest rules fields for a tiered contest', () => {
  it('picks from every tier of the event, so the roster reads the event\'s tier count times the picks per tier and there is no tier count to choose', () => {
    render(
      <ContestRulesFields
        bounds={SIX_TIERS}
        onChange={vi.fn()}
        participant={sportVocabulary(Sport.GOLF).participant}
        salaryCap={null}
        contestType={ContestType.TIERED}
        tierCount={6}
        values={SETUP_RULES_VALUES}
      />,
    );

    expect(screen.getByText('6 tiers × 1 = 6 golfers per entry')).toBeInTheDocument();
    expect(screen.queryByText('Tiers to pick from')).not.toBeInTheDocument();
  });
});

describe('contest rules fields for a budget contest', () => {
  it('says the salary cap is not set and the field has no prices yet when the event has no cap, and marks unset counts with a question mark', () => {
    render(
      <ContestRulesFields
        bounds={NO_TIERS}
        onChange={vi.fn()}
        participant={TEAM}
        salaryCap={null}
        contestType={ContestType.BUDGET_PICK}
        tierCount={0}
        values={{ ...SETUP_RULES_VALUES, countedScores: '', rosterSize: '' }}
      />,
    );

    expect(screen.getByTestId('contest-budget-salary-cap')).toHaveTextContent(`Salary cap not set`);
    expect(screen.getByTestId('contest-budget-salary-cap')).toHaveTextContent(`have no prices yet`);
    expect(screen.getByText('Best ? of ?')).toBeInTheDocument();
  });

  it('shows the event\'s salary cap, which the commissioner cannot edit, and the counted scores of the roster', () => {
    render(
      <ContestRulesFields
        bounds={NO_TIERS}
        onChange={vi.fn()}
        participant={TEAM}
        salaryCap={50000}
        contestType={ContestType.BUDGET_PICK}
        tierCount={0}
        values={{ ...SETUP_RULES_VALUES, countedScores: '3', rosterSize: '4' }}
      />,
    );

    expect(screen.getByTestId('contest-budget-salary-cap')).toHaveTextContent('salary cap');
    expect(screen.getByTestId('contest-budget-salary-cap')).not.toHaveTextContent('Salary cap not set');
    expect(screen.getByText('Best 3 of 4')).toBeInTheDocument();
  });
});
