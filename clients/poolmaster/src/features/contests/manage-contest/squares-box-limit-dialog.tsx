import { zSquaresContestRules } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import type { ContestManagementDetailDto, SquaresContestRules } from '@/lib/api';
import { FormDialog, type StatedRefusal } from '@/features/shared/ui';
import { changeBoxLimitWrite } from '../contest-setup-writes';

/**
 * "Change boxes per team" (#711, #2695): an open squares contest's one setting that changes until
 * the numbers are drawn. Offered when the API answers `canChangeBoxLimit`; it sends the contest's
 * rules with the new limit and the entry limit the contest type fixes, and the API checks both.
 */
export function SquaresBoxLimitDialog({ contest, onClose, open, refusal, rules }: {
  /** The contest as Commissioner tools reads it, whose answer holds the most boxes a team may claim. */
  contest: Pick<ContestManagementDetailDto, 'fixedEntryLimit' | 'id' | 'leagueId' | 'rulesLimits'>;
  onClose: () => void;
  open: boolean;
  /** Why the league takes no change now, the API's. */
  refusal: StatedRefusal | null;
  rules: SquaresContestRules;
}) {
  return (
    <FormDialog
      description={displayString('page.contests.boxLimitDescription')}
      fields={(field) => [
        field.number('maxSquaresPerEntry', { label: displayString('page.contests.manageBoxesPerTeam'), max: contest.rulesLimits.maxSquaresPerEntryMax }),
      ]}
      onClose={onClose}
      open={open}
      refusal={refusal}
      request={({ maxSquaresPerEntry }) => ({
        path: { id: contest.leagueId, contestId: contest.id },
        body: { ...rules, maxSquaresPerEntry, maxEntriesPerSquad: contest.fixedEntryLimit },
      })}
      schema={zSquaresContestRules.pick({ maxSquaresPerEntry: true })}
      testId="box-limit"
      title={displayString('page.contests.boxLimitTitle')}
      values={{ maxSquaresPerEntry: rules.maxSquaresPerEntry }}
      write={changeBoxLimitWrite}
    />
  );
}
