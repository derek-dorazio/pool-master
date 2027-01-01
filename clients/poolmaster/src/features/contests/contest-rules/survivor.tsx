import { zSurvivorContestRules } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import { ContestType, describeSurvivorRules } from '@poolmaster/contract';
import type { ContestRulesLimitsDto } from '@/lib/api';
import { Checkbox, FormField, SegmentedControl, Text, requestNumberRange } from '@/features/shared/ui';
import { withEntryLimit, type ContestRulesModule } from './rules-module';

/** The lives' range, as the survivor rules request schema states it. */
const LIVES_RANGE = requestNumberRange(zSurvivorContestRules.shape.lives);

/** The Lives choice (#1754): the schema's lowest up to the most the API allows; none until it says. */
function livesChoices(limits: ContestRulesLimitsDto | null) {
  const most = limits?.livesMax ?? null;
  return most === null ? [] : Array.from({ length: Math.max(0, most - LIVES_RANGE.min + 1) }, (_, index) => LIVES_RANGE.min + index);
}

/** A survivor contest (#719): whether teams can be picked again once all are used (#787), and the lives (#1754). */
export const survivorRules: ContestRulesModule<typeof ContestType.SURVIVOR> = {
  inputs: ({ bounds, onChange, values }) => {
    const choices = livesChoices(bounds.limits);
    // The setup's lives, which the form starts from: none until a setup fills it.
    const lives = values.survivorLives;
    return (
      <div className="space-y-4">
        {lives !== null && <Text as="p" data-testid="contest-survivor-rules" variant="meta">{describeSurvivorRules({ lives, reuseTeamsOnceAllUsed: values.survivorReuseTeams })}</Text>}
        {lives !== null && (
          <FormField label={displayString('page.contests.rulesLives')}>
            <SegmentedControl
              aria-label={displayString('page.contests.rulesLives')}
              onChange={(value) => {
                const survivorLives = choices.find((choice) => String(choice) === value);
                if (survivorLives !== undefined) {
                  onChange({ survivorLives });
                }
              }}
              options={choices.map((choice) => ({
                label: String(choice),
                testId: `contest-survivor-lives-${String(choice)}`,
                value: String(choice),
              }))}
              value={String(lives)}
            />
          </FormField>
        )}
        <div className="space-y-1">
          <label className="flex items-center gap-3">
            <Checkbox
              aria-describedby="contest-survivor-reuse-teams-hint"
              checked={values.survivorReuseTeams}
              data-testid="contest-survivor-reuse-teams"
              onChange={(event) => onChange({ survivorReuseTeams: event.target.checked })}
            />
            <Text variant="strong">{displayString('page.contests.rulesSurvivorReuse')}</Text>
          </label>
          <Text as="p" id="contest-survivor-reuse-teams-hint" tone="muted">{displayString('page.contests.rulesSurvivorReuseHint')}</Text>
        </div>
      </div>
    );
  },
  parse: (values) => {
    // The lives are the setup's until the commissioner changes them: none means no setup has filled the form.
    if (values.survivorLives === null) {
      return { configuration: null, error: displayString('page.contests.createChooseSetup') };
    }
    return withEntryLimit(values, {
      contestType: ContestType.SURVIVOR,
      reuseTeamsOnceAllUsed: values.survivorReuseTeams,
      lives: values.survivorLives,
    });
  },
  toValues: (configuration) => ({ survivorReuseTeams: configuration.reuseTeamsOnceAllUsed, survivorLives: configuration.lives }),
  preview: (configuration, pickBasis) => ({
    kind: 'games',
    screen: 'onePick',
    rules: { contestType: ContestType.SURVIVOR, lives: configuration.lives, reuseTeamsOnceAllUsed: configuration.reuseTeamsOnceAllUsed },
    pickBasis,
  }),
  words: (configuration) => configuration,
};
