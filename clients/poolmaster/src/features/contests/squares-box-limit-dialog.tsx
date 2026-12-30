import { formText } from '@/features/shared/ui/form-text';
import { displayString } from '@poolmaster/contract/display-strings';
import type { SquaresContestRules } from '@/lib/api';
import { useState } from 'react';
import { getSquaresBoardQueryKey, updateContestConfigurationMutation } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { apiWrite, useWrite } from '@/lib/api-writes';
import { extractErrorMessage } from '@/lib/errors';
import { ConfirmDialog, FormField, Input } from '@/features/shared/ui';
import { contestReads } from './use-contest-query';
import { managedContestReads } from './use-managed-contest-query';

const saveBoxLimitWrite = apiWrite(updateContestConfigurationMutation, {
  // The board carries the box limit, so it is read again with the contest.
  invalidates: (_answer, request) => [
    ...contestReads(request.path.contestId),
    ...managedContestReads(request.path.contestId),
    readsOf(getSquaresBoardQueryKey, { path: { contestId: request.path.contestId } }),
  ],
  saved: () => ({ title: displayString('page.contests.boxLimitSaved'), tone: 'success' }),
  log: { feature: 'squares-box-limit-dialog', action: 'contest.boxLimit' },
});

/**
 * "Change boxes per team" (#711, #2695): an open squares contest's one setting that changes until
 * the numbers are drawn. Offered when the API answers `canChangeBoxLimit`; it sends the contest's
 * rules with the new limit and the entry limit the contest type fixes, and the API checks both.
 */
export function SquaresBoxLimitDialog({
  contestId,
  fixedEntryLimit,
  leagueId,
  maxBoxes,
  onOpenChange,
  open,
  rules,
}: {
  contestId: string;
  /** The entries-per-team limit the API says squares fixes, sent as it is. */
  fixedEntryLimit: number | null;
  leagueId: string;
  /** The most boxes one team may claim, from the API's rules limits. */
  maxBoxes: number | undefined;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  rules: SquaresContestRules;
}) {
  const [value, setValue] = useState(String(rules.maxSquaresPerEntry));
  const save = useWrite(saveBoxLimitWrite);
  const saveLimit = async () => {
    const outcome = await save.run({
      path: { id: leagueId, contestId },
      body: { ...rules, maxSquaresPerEntry: Number(value), maxEntriesPerSquad: fixedEntryLimit },
    });
    if (outcome.saved) onOpenChange(false);
  };

  function closeDialog() {
    if (!save.isPending) {
      save.reset();
      setValue(String(rules.maxSquaresPerEntry));
      onOpenChange(false);
    }
  }

  return (
    <ConfirmDialog
      confirmLabel={displayString('page.contests.boxLimitSave')}
      // The API checks the range and answers a refusal, shown here.
      error={save.error !== null
        ? extractErrorMessage(save.error, { fallback: displayString('page.contests.boxLimitFailed') })
        : null}
      description={displayString('page.contests.boxLimitDescription')}
      isConfirmDisabled={formText().parse(value) === ''}
      isPending={save.isPending}
      onCancel={closeDialog}
      onConfirm={() => void saveLimit()}
      onOpenChange={closeDialog}
      open={open}
      pendingLabel={displayString('page.contests.boxLimitSaving')}
      confirmTestId="box-limit-dialog-confirm"
      testId="box-limit-dialog"
      title={displayString('page.contests.boxLimitTitle')}
    >
      <FormField label={displayString('page.contests.manageBoxesPerTeam')}>
        <Input
          data-testid="box-limit-input"
          max={maxBoxes}
          min={1}
          onChange={(event) => setValue(event.target.value)}
          type="number"
          value={value}
        />
      </FormField>
    </ConfirmDialog>
  );
}
