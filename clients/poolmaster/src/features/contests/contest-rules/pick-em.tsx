import { zPickEmContestRules } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import { ContestType, PickEmMode, describePickEmMode, describeRankedTopN, formatPickEmModeName } from '@poolmaster/contract';
import { Checkbox, FormField, Input, SegmentedControl, Text, requestNumberRange } from '@/features/shared/ui';
import { isPickEmScoring } from '../contest-scoring-settings';
import { outOfRange, parseWholeNumber, upTo, withEntryLimit, type ContestRulesModule } from './rules-module';

/** The top N's range, as the pick'em rules request schema states it. */
const RANKED_TOP_N_RANGE = requestNumberRange(zPickEmContestRules.shape.rankedTopN.unwrap());

const PICK_EM_MODES = Object.values(PickEmMode);

/**
 * A pick'em (#716): straight up or ranked by confidence, and on a league whose feed sends a weekly
 * poll, whether each week picks only its ranked games (#2165), up to the API's bound. Against the
 * spread is the scoring's pick basis (#2018), its template's.
 */
export const pickEmRules: ContestRulesModule<typeof ContestType.PICK_EM> = {
  inputs: ({ bounds, onChange, values }) => {
    const rankedTopNMax = bounds.limits?.rankedTopNMax ?? null;
    return (
      <div className="space-y-4">
        <FormField helperText={describePickEmMode(values.pickEmMode)} label={displayString('page.contests.rulesMode')}>
          <SegmentedControl
            aria-label={displayString('page.contests.rulesMode')}
            onChange={(value) => {
              const pickEmMode = PICK_EM_MODES.find((mode) => mode === value);
              if (pickEmMode) {
                onChange({ pickEmMode });
              }
            }}
            options={PICK_EM_MODES.map((mode) => ({
              label: formatPickEmModeName(mode),
              testId: `contest-pick-em-mode-${mode}`,
              value: mode,
            }))}
            value={values.pickEmMode}
          />
        </FormField>
        {rankedTopNMax !== null && (
          <div className="space-y-3">
            <label className="flex items-center gap-3">
              <Checkbox
                aria-describedby="contest-pick-em-ranked-hint"
                checked={values.pickEmRanked}
                data-testid="contest-pick-em-ranked"
                onChange={(event) => onChange({
                  pickEmRanked: event.target.checked,
                  // Checked with nothing typed yet, it starts at the whole poll.
                  ...(event.target.checked && values.pickEmRankedTopN === '' && { pickEmRankedTopN: String(rankedTopNMax) }),
                })}
              />
              <Text as="span" tone="default" weight="medium">{displayString('page.contests.rankedGamesOnly')}</Text>
            </label>
            <Text as="p" id="contest-pick-em-ranked-hint" tone="muted">
              {describeRankedTopN(values.pickEmRanked ? Number(values.pickEmRankedTopN) || rankedTopNMax : rankedTopNMax)}
            </Text>
            {values.pickEmRanked && (
              <FormField label={displayString('page.contests.rankedInTheTop')}>
                <Input
                  data-testid="contest-pick-em-ranked-top-n"
                  max={rankedTopNMax}
                  min={RANKED_TOP_N_RANGE.min}
                  onChange={(event) => onChange({ pickEmRankedTopN: event.target.value })}
                  type="number"
                  value={values.pickEmRankedTopN}
                />
              </FormField>
            )}
          </div>
        )}
      </div>
    );
  },
  parse: (values, { bounds }) => {
    const rankedTopNMax = bounds.limits?.rankedTopNMax ?? null;
    if (!values.pickEmRanked || rankedTopNMax === null) {
      return withEntryLimit(values, { contestType: ContestType.PICK_EM, mode: values.pickEmMode, rankedTopN: null });
    }
    const rankedTopNRange = upTo(RANKED_TOP_N_RANGE, rankedTopNMax);
    const rankedTopN = parseWholeNumber(values.pickEmRankedTopN, rankedTopNRange);
    if (rankedTopN === null) {
      return { configuration: null, error: outOfRange(displayString('page.contests.rankedInTheTop'), rankedTopNRange) };
    }
    return withEntryLimit(values, { contestType: ContestType.PICK_EM, mode: values.pickEmMode, rankedTopN });
  },
  // A saved pick'em with no top N leaves what was typed in the box, for when Ranked is ticked again.
  toValues: (configuration) => ({
    pickEmMode: configuration.mode,
    pickEmRanked: configuration.rankedTopN !== null,
    ...(configuration.rankedTopN === null ? {} : { pickEmRankedTopN: String(configuration.rankedTopN) }),
  }),
  preview: (configuration, pickBasis) => ({
    kind: 'games',
    screen: 'eachGame',
    rules: { contestType: ContestType.PICK_EM, mode: configuration.mode, rankedTopN: configuration.rankedTopN },
    pickBasis,
  }),
  // A pick'em's sentence words the scoring it will have (#3379). Both come from one setup, whose
  // answer pairs its contest type with its scoring, so a pick'em's draft always carries settings:
  // one that does not is a defect, refused rather than worded as a shorter preview.
  words: (configuration, scoring) => {
    if (!isPickEmScoring(scoring)) {
      throw new Error(`A pick'em's rules came with ${scoring.scoringDefinition} scoring and no pick'em settings`);
    }
    return { ...configuration, scoring };
  },
};
