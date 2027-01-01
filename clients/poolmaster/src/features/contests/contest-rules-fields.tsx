import { displayString } from '@poolmaster/contract/display-strings';
import type { ContestType, SportNoun } from '@poolmaster/contract';
import { Checkbox, FormField, Input, Text } from '@/features/shared/ui';
import { ENTRIES_PER_MEMBER_RANGE, type ContestRulesBounds, type ContestRulesValues } from './contest-rules/rules-module';
import { contestRulesOf } from './contest-type-table';

/**
 * The rules inputs for a contest: its contest type's own, from that type's rules module, then
 * entries per member with No limit, which every type shares (a type that fixes its entry limit
 * says so instead). Create and Edit contest both use it. A new contest type adds nothing here:
 * its inputs are in its module.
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
  contestType: ContestType;
  tierCount: number;
  values: ContestRulesValues;
}) {
  return (
    <div className="space-y-4">
      {contestRulesOf(contestType).inputs({ bounds, onChange, participant, salaryCap, tierCount, values })}
      {bounds.fixedEntryLimit !== null ? (
        // The contest type fixes the entry limit (#2629): a squares entry holds its member's boxes (#711).
        <Text as="p" data-testid="contest-fixed-entry-limit" variant="meta">{displayString('page.contests.rulesFixedEntries', { count: bounds.fixedEntryLimit })}</Text>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          <FormField label={displayString('page.contests.rulesEntriesPerMember')}>
            <Input
              data-testid="contest-max-entries"
              disabled={values.unlimitedEntries}
              min={ENTRIES_PER_MEMBER_RANGE.min}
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
