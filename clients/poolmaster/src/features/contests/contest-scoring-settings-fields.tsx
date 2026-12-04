import { FormField, Input } from '@/features/shared/ui';
import type { ScoringSettingsFieldsProps } from './contest-scoring-settings';

/** A finish-position contest's points for each place and its "did not finish" value (#622, #2018). */
export function FinishPositionPointsFields({ bounds, onChange, values, vocabulary }: ScoringSettingsFieldsProps) {
  const example = vocabulary.topPlaces !== undefined ? `: 5, 3, 1 is ${vocabulary.topPlaces}` : '';
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <FormField
        helperText={`Points by finishing place, winner first${example}. A place beyond them scores 0.`}
        label="Points for each place"
      >
        <Input
          data-testid="contest-scoring-place-points"
          inputMode="numeric"
          onChange={(event) => onChange({ placePoints: event.target.value })}
          type="text"
          value={values.placePoints}
        />
      </FormField>
      <FormField
        helperText={`What a ${vocabulary.participant.one} scores when it does not finish, is disqualified or does not start.`}
        label="Points for not finishing"
      >
        <Input
          data-testid="contest-scoring-did-not-finish-points"
          max={bounds?.didNotFinishPoints.max}
          min={bounds?.didNotFinishPoints.min}
          onChange={(event) => onChange({ didNotFinishPoints: event.target.value })}
          type="number"
          value={values.didNotFinishPoints}
        />
      </FormField>
    </div>
  );
}

/**
 * A knockout contest's points for a win, how each later round multiplies them, and its upset
 * bonus per seed (#699, #2018). In a bracket (#721) the same settings score the entry's correct
 * picks rather than the teams it holds.
 */
export function KnockoutRoundPointsFields({ bounds, onChange, scoresPicks, values, vocabulary }: ScoringSettingsFieldsProps) {
  const team = vocabulary.participant.one;
  const round = vocabulary.round.one;
  return (
    <div className="grid gap-4 md:grid-cols-3">
      <FormField
        helperText={scoresPicks
          ? `What a correct pick scores in the first ${round}.`
          : `What a picked ${team} earns the entry for a win in the first ${round}. A bye counts as a win.`}
        label={scoresPicks ? 'Points for a correct pick' : 'Points for a win'}
      >
        <Input
          data-testid="contest-scoring-points-per-win"
          max={bounds?.pointsPerWin.max}
          min={bounds?.pointsPerWin.min}
          onChange={(event) => onChange({ pointsPerWin: event.target.value })}
          type="number"
          value={values.pointsPerWin}
        />
      </FormField>
      <FormField
        helperText={`Each ${round} after the first multiplies the points by this: 1 keeps them the same, 2 doubles them.`}
        label="Round multiplier"
      >
        <Input
          data-testid="contest-scoring-round-multiplier"
          max={bounds?.roundMultiplier.max}
          min={bounds?.roundMultiplier.min}
          onChange={(event) => onChange({ roundMultiplier: event.target.value })}
          type="number"
          value={values.roundMultiplier}
        />
      </FormField>
      <FormField
        helperText={scoresPicks
          ? `A correct pick of the worse seed adds this for each seed of difference; 0 is no bonus. An unseeded ${team} counts as the field's worst seed.`
          : `A win by the worse seed adds this for each seed of difference; 0 is no bonus. An unseeded ${team} counts as the field's worst seed.`}
        label="Upset bonus per seed"
      >
        <Input
          data-testid="contest-scoring-upset-bonus-per-seed"
          max={bounds?.upsetBonusPerSeed.max}
          min={bounds?.upsetBonusPerSeed.min}
          onChange={(event) => onChange({ upsetBonusPerSeed: event.target.value })}
          type="number"
          value={values.upsetBonusPerSeed}
        />
      </FormField>
    </div>
  );
}

/** A pick'em's points for a correct pick (#2452), within the API's bounds. */
export function CorrectPickPointsFields({ bounds, onChange, values }: ScoringSettingsFieldsProps) {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <FormField
        helperText="What each correct pick scores. In a confidence pool, it is multiplied by the pick's confidence."
        label="Points for a correct pick"
      >
        <Input
          data-testid="contest-scoring-points-per-correct-pick"
          max={bounds?.pointsPerWin.max}
          min={bounds?.pointsPerWin.min}
          onChange={(event) => onChange({ pointsPerWin: event.target.value })}
          type="number"
          value={values.pointsPerWin}
        />
      </FormField>
    </div>
  );
}
