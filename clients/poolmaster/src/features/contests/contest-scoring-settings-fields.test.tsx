import { Sport, sportVocabulary } from '@poolmaster/contract';
import { type ContestScoring } from '@poolmaster/shared/domain';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { SCORING_BOUNDS } from '@/test/rules-bounds';
import { EMPTY_SCORING_SETTINGS_VALUES, scoringSettingsUiFor, type ScoringSettingsValues } from './contest-scoring-settings';
import { FinishPositionPointsFields, KnockoutRoundPointsFields } from './contest-scoring-settings-fields';

const KNOCKOUT_SETUP = { scoringDefinition: 'KNOCKOUT_ROUND_POINTS', settings: { pointsPerWin: 1, roundMultiplier: 1, upsetBonusPerSeed: 0 } } as const;
const FINISH_SETUP: ContestScoring = { scoringDefinition: 'FINISH_POSITION_POINTS', settings: { places: [{ place: 1, points: 1 }], didNotFinishPoints: 0 } };
const KNOCKOUT_UI = scoringSettingsUiFor(KNOCKOUT_SETUP);
const FINISH_UI = scoringSettingsUiFor(FINISH_SETUP);

// The place points' hint reads the sport's own name for its top places, so a second
// finish-position sport never inherits horse racing's "Win / Place / Show".

const values = { ...EMPTY_SCORING_SETTINGS_VALUES, placePoints: '5, 3, 1', didNotFinishPoints: '0' };

describe('FinishPositionPointsFields', () => {
  it('names the top places in horse racing\'s words and the participant as a horse, bounding the points for not finishing by the API\'s range', () => {
    render(
      <FinishPositionPointsFields
        bounds={SCORING_BOUNDS}
        onChange={vi.fn()}
        scoresPicks={false}
        values={values}
        vocabulary={sportVocabulary(Sport.HORSE_RACING)}
      />,
    );

    expect(screen.getByText('Points by finishing place, winner first: 5, 3, 1 is Win / Place / Show. A place beyond them scores 0.')).toBeInTheDocument();
    expect(screen.getByText('What a horse scores when it does not finish, is disqualified or does not start.')).toBeInTheDocument();
    expect(screen.getByTestId('contest-scoring-did-not-finish-points')).toHaveAttribute('max', String(SCORING_BOUNDS.didNotFinishPoints.max));
  });

  it('leaves out the top-places example for a sport whose vocabulary has no name for them', () => {
    const vocabulary = {
      ...sportVocabulary(Sport.HORSE_RACING),
      participant: { one: 'driver', many: 'drivers' },
      topPlaces: undefined,
    };
    render(
      <FinishPositionPointsFields
        bounds={null}
        onChange={vi.fn()}
        scoresPicks={false}
        values={values}
        vocabulary={vocabulary}
      />,
    );

    expect(screen.getByText('Points by finishing place, winner first. A place beyond them scores 0.')).toBeInTheDocument();
    expect(screen.queryByText(/Win \/ Place \/ Show/)).not.toBeInTheDocument();
    expect(screen.getByText('What a driver scores when it does not finish, is disqualified or does not start.')).toBeInTheDocument();
  });
});

describe('KnockoutRoundPointsFields', () => {
  const vocabulary = sportVocabulary(Sport.BASKETBALL);

  it('asks for a win\'s points, the round multiplier and the upset bonus per seed, each bounded by the API\'s range', () => {
    render(
      <KnockoutRoundPointsFields bounds={SCORING_BOUNDS} onChange={vi.fn()} scoresPicks={false} values={{ ...EMPTY_SCORING_SETTINGS_VALUES, pointsPerWin: '1', roundMultiplier: '2', upsetBonusPerSeed: '0' }} vocabulary={vocabulary} />,
    );

    expect(screen.getByTestId('contest-scoring-points-per-win')).toHaveValue(1);
    expect(screen.getByTestId('contest-scoring-round-multiplier')).toHaveAttribute('max', String(SCORING_BOUNDS.roundMultiplier.max));
    expect(screen.getByTestId('contest-scoring-upset-bonus-per-seed')).toHaveAttribute('min', String(SCORING_BOUNDS.upsetBonusPerSeed.min));
  });

  it('says a win\'s points go to the entry holding the picked team, so "team" cannot be read as the member\'s own team, and that a bye counts as a win', () => {
    render(
      <KnockoutRoundPointsFields bounds={null} onChange={vi.fn()} scoresPicks={false} values={EMPTY_SCORING_SETTINGS_VALUES} vocabulary={vocabulary} />,
    );

    expect(screen.getByText('What a picked team earns the entry for a win in the first round. A bye counts as a win.')).toBeInTheDocument();
    expect(screen.getByText('A win by the worse seed adds this for each seed of difference; 0 is no bonus. An unseeded team counts as the field\'s worst seed.')).toBeInTheDocument();
  });

  it('asks for the points of a correct pick when the API says the contest type scores its picks rather than its teams', () => {
    render(
      <KnockoutRoundPointsFields bounds={null} onChange={vi.fn()} scoresPicks values={EMPTY_SCORING_SETTINGS_VALUES} vocabulary={vocabulary} />,
    );

    expect(screen.getByText('Points for a correct pick')).toBeInTheDocument();
    expect(screen.getByText('What a correct pick scores in the first round.')).toBeInTheDocument();
    expect(screen.getByText('A correct pick of the worse seed adds this for each seed of difference; 0 is no bonus. An unseeded team counts as the field\'s worst seed.')).toBeInTheDocument();
    expect(screen.queryByText('Points for a win')).not.toBeInTheDocument();
  });

  /** The fields in a form that keeps their values, as the create page does, showing what it would save. */
  function KnockoutForm({ initial }: { initial: ScoringSettingsValues }) {
    const [current, setCurrent] = useState(initial);
    return (
      <>
        <KnockoutRoundPointsFields bounds={SCORING_BOUNDS} onChange={(patch) => setCurrent((previous) => ({ ...previous, ...patch }))} scoresPicks={false} values={current} vocabulary={vocabulary} />
        <output data-testid="saved-scoring">{JSON.stringify(KNOCKOUT_UI.parse(current, KNOCKOUT_SETUP).scoring ?? null)}</output>
      </>
    );
  }
  const saved = () => JSON.parse(screen.getByTestId('saved-scoring').textContent) as unknown;

  it('saves the points per win, round multiplier and upset bonus per seed typed', () => {
    render(<KnockoutForm initial={{ ...EMPTY_SCORING_SETTINGS_VALUES, pointsPerWin: '1', roundMultiplier: '1', upsetBonusPerSeed: '0' }} />);

    fireEvent.change(screen.getByTestId('contest-scoring-points-per-win'), { target: { value: '10' } });
    fireEvent.change(screen.getByTestId('contest-scoring-round-multiplier'), { target: { value: '2' } });
    fireEvent.change(screen.getByTestId('contest-scoring-upset-bonus-per-seed'), { target: { value: '3' } });

    expect(saved()).toEqual({ scoringDefinition: 'KNOCKOUT_ROUND_POINTS', settings: { pointsPerWin: 10, roundMultiplier: 2, upsetBonusPerSeed: 3 } });
  });

  it('saves the place points typed in the finish-position fields as places 1 to n', () => {
    function FinishForm() {
      const [current, setCurrent] = useState<ScoringSettingsValues>({ ...EMPTY_SCORING_SETTINGS_VALUES, didNotFinishPoints: '0' });
      return (
        <>
          <FinishPositionPointsFields bounds={SCORING_BOUNDS} onChange={(patch) => setCurrent((previous) => ({ ...previous, ...patch }))} scoresPicks={false} values={current} vocabulary={sportVocabulary(Sport.HORSE_RACING)} />
          <output data-testid="saved-scoring">{JSON.stringify(FINISH_UI.parse(current, FINISH_SETUP).scoring ?? null)}</output>
        </>
      );
    }
    render(<FinishForm />);

    fireEvent.change(screen.getByTestId('contest-scoring-place-points'), { target: { value: '5, 3' } });

    expect(saved()).toEqual({ scoringDefinition: 'FINISH_POSITION_POINTS', settings: { places: [{ place: 1, points: 5 }, { place: 2, points: 3 }], didNotFinishPoints: 0 } });
  });
});
