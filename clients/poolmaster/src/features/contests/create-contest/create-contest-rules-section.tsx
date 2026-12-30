import { displayString } from '@poolmaster/contract/display-strings';
import { type Sport, sportVocabulary } from '@poolmaster/contract';
import type { ReactElement } from 'react';
import { FormPageRefusal, FormSection, InlineError, LoadingState } from '@/features/shared/ui';
import { ContestRulesFields } from '../contest-rules-fields';
import type { ContestRulesBounds } from '../contest-rules-form';
import type { ContestScoringBoundsDto } from '@/lib/api';
import type { ScoringSettingsFieldsProps } from '../contest-scoring-settings';
import type { CreateContestFormValues } from './create-contest-helpers';

/**
 * Create contest, step 3: the chosen format's rules, then its scoring settings when the scoring
 * takes any, each with the first thing wrong under it. Any change leaves the preset for Custom.
 * While the event's presets are loading the rules wait for them, so the default preset that lands
 * never replaces what the commissioner typed (#3228).
 */
export function CreateContestRulesSection({
  bounds,
  isLoadingPresets,
  onChange,
  rulesError,
  salaryCap,
  ScoringFields,
  scoringBounds,
  scoringError,
  scoringRefusal,
  scoresPicks,
  sport,
  tierCount,
  values,
}: {
  bounds: ContestRulesBounds;
  /** The chosen event's presets are still loading. */
  isLoadingPresets: boolean;
  onChange: (next: Partial<CreateContestFormValues>) => void;
  rulesError: string | null;
  /** The event's salary cap, or null while its field is unpriced. */
  salaryCap: number | null;
  /** The scoring definition's own inputs, or null when it takes none. */
  ScoringFields: ((props: ScoringSettingsFieldsProps) => ReactElement) | null;
  /** The range of each scoring setting, from the chosen template; null before one is chosen. */
  scoringBounds: ContestScoringBoundsDto | null;
  /** The first thing wrong with the scoring settings as typed. */
  scoringError: string | null;
  /** Why the API refused them, on the last Create: it comes into view, since Create can be pressed far from here. */
  scoringRefusal: string | null;
  /** Whether the contest type scores an entry's picks, as the API says (`contestFormat`). */
  scoresPicks: boolean;
  /** The contest's sport, or null while none is on offer. */
  sport: Sport | null;
  tierCount: number;
  values: CreateContestFormValues;
}) {
  return (
    <FormSection
      help={displayString('page.contests.createRulesHelp')}
      step={2}
      testId="create-contest-rules"
      title={displayString('page.contests.createRulesTitle')}
    >
      {isLoadingPresets ? (
        <LoadingState body={displayString('page.contests.createLoadingRules')} rows={2} testId="create-contest-rules-loading" />
      ) : (
        <>
          <ContestRulesFields
            bounds={bounds}
            onChange={onChange}
            participant={sportVocabulary(sport).participant}
            salaryCap={salaryCap}
            contestType={values.contestType}
            tierCount={tierCount}
            values={values}
          />
          {rulesError !== null ? <InlineError testId="contest-rules-error">{rulesError}</InlineError> : null}
          {ScoringFields ? (
            <ScoringFields
              bounds={scoringBounds}
              onChange={onChange}
              scoresPicks={scoresPicks}
              values={values}
              vocabulary={sportVocabulary(sport)}
            />
          ) : null}
          {scoringError !== null ? (
            <InlineError testId="contest-scoring-error">{scoringError}</InlineError>
          ) : scoringRefusal !== null ? (
            <FormPageRefusal><InlineError testId="contest-scoring-error">{scoringRefusal}</InlineError></FormPageRefusal>
          ) : null}
        </>
      )}
    </FormSection>
  );
}
