import { displayString } from '@poolmaster/contract/display-strings';
import type { ReactElement } from 'react';
import { PickEmMode, ContestType, type SportNoun, describeBracketRules, formatDollars, describePickEmMode, describeRankedTopN, describeSurvivorRules, formatPickEmModeName } from '@poolmaster/contract';
import type { ContestRulesLimitsDto, TieredRosterChoiceDto } from '@/lib/api';
import { Checkbox, FormField, Input, SegmentedControl, Text } from '@/features/shared/ui';
import {
  defaultCountedScoresFor,
  perEntryLabel,
  tieredRosterSizeFor,
  type ContestRulesBounds,
  type ContestRulesValues,
  type EditableContestType,
} from './contest-rules-form';
import { playerNoun } from './contest-sport';

/** "Scores that count", the field a tiered and a random-draw contest share (#1409). */
function CountedScoresField({
  helperText,
  onChange,
  testId,
  value,
}: {
  helperText: string | undefined;
  onChange: (next: Partial<ContestRulesValues>) => void;
  testId: string;
  value: string;
}) {
  return (
    <FormField helperText={helperText} label={displayString('page.contests.rulesScoresThatCount')}>
      <Input
        data-testid={testId}
        min={1}
        onChange={(event) => onChange({ countedScores: event.target.value })}
        type="number"
        value={value}
      />
    </FormField>
  );
}

function TieredRulesInputs({
  choices,
  onChange,
  participant,
  tierCount,
  values,
}: {
  /** The event's picks-per-tier choices (#2107), empty until its tiers are filled. */
  choices: readonly TieredRosterChoiceDto[];
  onChange: (next: Partial<ContestRulesValues>) => void;
  participant: SportNoun;
  tierCount: number;
  values: ContestRulesValues;
}) {
  const rosterSize = tieredRosterSizeFor(values.picksPerTier, choices);

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <FormField
        helperText={tierCount > 0
          ? displayString('page.contests.rulesTierMath', { tiers: tierCount, perTier: values.picksPerTier || '?', roster: rosterSize ?? '—', participants: participant.many })
          : displayString('page.contests.rulesNoTiers')}
        label={displayString('page.contests.rulesPicksPerTier')}
      >
        <Input
          data-testid="contest-tiered-picks-per-tier"
          max={choices.at(-1)?.picksPerTier}
          min={1}
          onChange={(event) => {
            const next = event.target.value;
            const countedScores = defaultCountedScoresFor(next, choices);
            onChange(countedScores === null ? { picksPerTier: next } : { countedScores, picksPerTier: next });
          }}
          type="number"
          value={values.picksPerTier}
        />
      </FormField>
      <CountedScoresField
        helperText={rosterSize !== null ? displayString('page.contests.rulesBestOf', { counted: values.countedScores || '?', total: rosterSize }) : undefined}
        onChange={onChange}
        testId="contest-tiered-counted-scores"
        value={values.countedScores}
      />
    </div>
  );
}

/** The budget inputs (#93). The salary cap is the event's, so it shows but does not edit. */
function BudgetRulesInputs({
  limits,
  onChange,
  participant,
  salaryCap,
  values,
}: {
  limits: ContestRulesLimitsDto | null;
  onChange: (next: Partial<ContestRulesValues>) => void;
  participant: SportNoun;
  salaryCap: number | null;
  values: ContestRulesValues;
}) {
  return (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-2">
        <FormField label={perEntryLabel(participant)}>
          <Input
            data-testid="contest-budget-roster-size"
            max={limits?.rosterSizeMax}
            min={1}
            onChange={(event) => onChange({ rosterSize: event.target.value })}
            type="number"
            value={values.rosterSize}
          />
        </FormField>
        <FormField
          helperText={displayString('page.contests.rulesBestOf', { counted: values.countedScores || '?', total: values.rosterSize || '?' })}
          label={displayString('page.contests.rulesScoresThatCount')}
        >
          <Input
            data-testid="contest-budget-counted-scores"
            min={1}
            onChange={(event) => onChange({ countedScores: event.target.value })}
            type="number"
            value={values.countedScores}
          />
        </FormField>
      </div>
      <Text as="div" className="rounded-xl bg-muted/40 px-4 py-3" data-testid="contest-budget-salary-cap">
        <Text size="inherit" weight="semibold">
          {salaryCap === null ? displayString('page.contests.rulesSalaryCapNotSet') : displayString('page.contests.rulesSalaryCap', { amount: formatDollars(salaryCap) })}
        </Text>
        <Text className="block" variant="caption">
          {salaryCap === null
            ? displayString('page.contests.rulesNoPrices', { participants: participant.many })
            : displayString('page.contests.rulesSalaryCapSource')}
        </Text>
      </Text>
    </div>
  );
}

/**
 * The random-draw inputs: how many golfers the commissioner's draw deals each entry, and how many
 * of their scores count. Nobody picks, so there is nothing else to set.
 */
function RandomDrawRulesInputs({
  limits,
  onChange,
  participant,
  values,
}: {
  limits: ContestRulesLimitsDto | null;
  onChange: (next: Partial<ContestRulesValues>) => void;
  participant: SportNoun;
  values: ContestRulesValues;
}) {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <FormField
        helperText={displayString('page.contests.rulesDrawDeals', { participants: participant.many })}
        label={perEntryLabel(participant)}
      >
        <Input
          data-testid="contest-draw-picks-per-entry"
          max={limits?.picksPerEntryMax}
          min={1}
          onChange={(event) => onChange({ picksPerEntry: event.target.value })}
          type="number"
          value={values.picksPerEntry}
        />
      </FormField>
      <CountedScoresField
        helperText={displayString('page.contests.rulesBestOf', { counted: values.countedScores || '?', total: values.picksPerEntry || '?' })}
        onChange={onChange}
        testId="contest-draw-counted-scores"
        value={values.countedScores}
      />
    </div>
  );
}

const PICK_EM_MODES = Object.values(PickEmMode);

/**
 * The pick'em inputs (#716): straight up or ranked by confidence, and on a league whose feed sends
 * a weekly poll, whether each week picks only its ranked games (#2165), up to the API's bound.
 * Against the spread is the template's scoring (#2018).
 */
function PickEmRulesInputs({
  limits,
  onChange,
  values,
}: {
  limits: ContestRulesLimitsDto | null;
  onChange: (next: Partial<ContestRulesValues>) => void;
  values: ContestRulesValues;
}) {
  const rankedTopNMax = limits?.rankedTopNMax ?? null;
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
        <Text as="div" className="space-y-3">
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
          <Text as="p" id="contest-pick-em-ranked-hint" size="inherit" tone="muted">
            {describeRankedTopN(values.pickEmRanked ? Number(values.pickEmRankedTopN) || rankedTopNMax : rankedTopNMax)}
          </Text>
          {values.pickEmRanked && (
            <FormField label={displayString('page.contests.rankedInTheTop')}>
              <Input
                data-testid="contest-pick-em-ranked-top-n"
                max={rankedTopNMax}
                min={1}
                onChange={(event) => onChange({ pickEmRankedTopN: event.target.value })}
                type="number"
                value={values.pickEmRankedTopN}
              />
            </FormField>
          )}
        </Text>
      )}
    </div>
  );
}

/**
 * The bracket rules (#721): every game of the event is picked, from the first round to the
 * final, and the round points below say what each is worth.
 */
function BracketRulesInputs() {
  return <Text as="p" data-testid="contest-bracket-rules" variant="meta">{describeBracketRules()}</Text>;
}

/** The survivor Lives choice (#1754): 1 up to the most the API allows; none until it says. */
function survivorLivesChoices(limits: ContestRulesLimitsDto | null) {
  return Array.from({ length: limits?.livesMax ?? 0 }, (_, index) => index + 1);
}

type RulesInputsProps = {
  bounds: ContestRulesBounds;
  onChange: (next: Partial<ContestRulesValues>) => void;
  participant: SportNoun;
  salaryCap: number | null;
  tierCount: number;
  values: ContestRulesValues;
};

/** Each format's own inputs. A `Record` over the type, so a new format without inputs fails the typecheck. */
const RULES_INPUTS: Record<EditableContestType, (props: RulesInputsProps) => ReactElement> = {
  [ContestType.TIERED]: ({ bounds, onChange, participant, tierCount, values }: RulesInputsProps) => (
    <TieredRulesInputs choices={bounds.tieredRosterChoices} onChange={onChange} participant={participant} tierCount={tierCount} values={values} />
  ),
  [ContestType.CLUTCH_CARD]: ({ bounds, onChange, tierCount, values }: RulesInputsProps) => (
    <TieredRulesInputs choices={bounds.tieredRosterChoices} onChange={onChange} participant={playerNoun()} tierCount={tierCount} values={values} />
  ),
  [ContestType.BUDGET_PICK]: ({ bounds, onChange, participant, salaryCap, values }: RulesInputsProps) => (
    <BudgetRulesInputs limits={bounds.limits} onChange={onChange} participant={participant} salaryCap={salaryCap} values={values} />
  ),
  [ContestType.RANDOM_DRAW]: ({ bounds, onChange, participant, values }: RulesInputsProps) => (
    <RandomDrawRulesInputs limits={bounds.limits} onChange={onChange} participant={participant} values={values} />
  ),
  [ContestType.PICK_EM]: ({ bounds, onChange, values }: RulesInputsProps) => (
    <PickEmRulesInputs limits={bounds.limits} onChange={onChange} values={values} />
  ),
  [ContestType.BRACKET]: () => <BracketRulesInputs />,
  [ContestType.SURVIVOR]: ({ bounds, onChange, values }: RulesInputsProps) => {
    const choices = survivorLivesChoices(bounds.limits);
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
      <Text as="div" className="space-y-1">
        <label className="flex items-center gap-3 font-medium text-foreground">
          <Checkbox
            aria-describedby="contest-survivor-reuse-teams-hint"
            checked={values.survivorReuseTeams}
            data-testid="contest-survivor-reuse-teams"
            onChange={(event) => onChange({ survivorReuseTeams: event.target.checked })}
          />
          <span>{displayString('page.contests.rulesSurvivorReuse')}</span>
        </label>
        <Text as="p" id="contest-survivor-reuse-teams-hint" size="inherit" tone="muted">{displayString('page.contests.rulesSurvivorReuseHint')}</Text>
      </Text>
    </div>
    );
  },
  [ContestType.SQUARES]: ({ bounds, onChange, values }: RulesInputsProps) => (
    <FormField helperText={displayString('page.contests.rulesSquaresEmptyBoxes')} label={displayString('page.contests.rulesBoxesPerEntry')}>
      <Input
        data-testid="contest-squares-boxes-per-entry"
        max={bounds.limits?.maxSquaresPerEntryMax}
        min={1}
        onChange={(event) => onChange({ maxSquaresPerEntry: event.target.value })}
        type="number"
        value={values.maxSquaresPerEntry}
      />
    </FormField>
  ),
};

/**
 * The rules inputs for a contest's format: picks per tier and scores that count for a tiered
 * contest, golfers per entry and scores that count under the event's salary cap for a budget
 * one, golfers dealt per entry and scores that count for a random draw, the mode for a pick'em
 * contest, a bracket's rules, a survivor contest's rules, a squares contest's boxes per entry, then entries per member with No limit (a squares contest takes one). Create and Edit contest both use it, so a new format
 * adds its fields here once.
 */
export function ContestRulesFields({
  bounds,
  onChange,
  participant,
  salaryCap,
  contestType,
  tierCount,
  values,
}: {
  /** The API's bounds on the rules (#2107): the limits and the event's picks-per-tier choices. */
  bounds: ContestRulesBounds;
  onChange: (next: Partial<ContestRulesValues>) => void;
  /** What the event's sport calls a competitor: "golfer", "horse". */
  participant: SportNoun;
  /** The event's salary cap, or null while its field is unpriced. */
  salaryCap: number | null;
  contestType: EditableContestType;
  tierCount: number;
  values: ContestRulesValues;
}) {
  return (
    <div className="space-y-4">
      {RULES_INPUTS[contestType]({ bounds, onChange, participant, salaryCap, tierCount, values })}
      {bounds.fixedEntryLimit !== null ? (
        // The contest type fixes the entry limit (#2629): a squares entry holds its member's boxes (#711).
        <Text as="p" data-testid="contest-fixed-entry-limit" variant="meta">{displayString('page.contests.rulesFixedEntries', { count: bounds.fixedEntryLimit })}</Text>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          <FormField label={displayString('page.contests.rulesEntriesPerMember')}>
            <Input
              data-testid="contest-max-entries"
              disabled={values.unlimitedEntries}
              min={1}
              onChange={(event) => onChange({ maxEntriesPerTeam: event.target.value })}
              type="number"
              value={values.unlimitedEntries ? '' : values.maxEntriesPerTeam}
            />
          </FormField>
          <label className="flex items-end gap-3 pb-3 text-sm font-medium text-foreground">
            <Checkbox
              checked={values.unlimitedEntries}
              data-testid="contest-max-entries-unlimited"
              onChange={(event) => onChange({ unlimitedEntries: event.target.checked })}
            />
            {displayString('page.contests.rulesNoLimit')}
          </label>
        </div>
      )}
    </div>
  );
}
