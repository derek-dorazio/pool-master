import { displayString } from '@poolmaster/contract/display-strings';
import { FormField, Input } from '@/features/shared/ui';
import type { ScoringSettingsFieldsProps } from './contest-scoring-settings';

/** A finish-position contest's points for each place and its "did not finish" value (#622, #2018). */
export function FinishPositionPointsFields({ bounds, onChange, values, vocabulary }: ScoringSettingsFieldsProps) {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <FormField
        helperText={vocabulary.topPlaces !== undefined
          ? displayString('page.contests.scoringPlacePointsHelpExample', { topPlaces: vocabulary.topPlaces })
          : displayString('page.contests.scoringPlacePointsHelp')}
        label={displayString('page.contests.scoringPlacePoints')}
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
        helperText={displayString('page.contests.scoringDidNotFinishHelp', { participant: vocabulary.participant.one })}
        label={displayString('page.contests.scoringDidNotFinish')}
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
          ? displayString('page.contests.scoringCorrectPickFirstRound', { round })
          : displayString('page.contests.scoringWinFirstRound', { team, round })}
        label={scoresPicks ? displayString('page.contests.scoringPointsCorrectPick') : displayString('page.contests.scoringPointsWin')}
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
        helperText={displayString('page.contests.scoringRoundMultiplierHelp', { round })}
        label={displayString('page.contests.scoringRoundMultiplier')}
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
          ? displayString('page.contests.scoringUpsetPickHelp', { team })
          : displayString('page.contests.scoringUpsetWinHelp', { team })}
        label={displayString('page.contests.scoringUpsetBonus')}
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
        helperText={displayString('page.contests.scoringCorrectPickHelp')}
        label={displayString('page.contests.scoringPointsCorrectPick')}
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
