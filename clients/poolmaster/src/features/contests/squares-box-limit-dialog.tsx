import { formText } from '@/features/shared/ui/form-text';
import { displayString } from '@poolmaster/contract/display-strings';
import type { SquaresContestRules } from '@poolmaster/shared/domain';
import { useState } from 'react';
import { getSquaresBoardQueryKey, updateContestConfiguration } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { ApiError, extractErrorMessage } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { ConfirmDialog, FormField, Input } from '@/features/shared/ui';
import { contestReads } from './use-contest-query';
import { managedContestReads } from './use-managed-contest-query';

/**
 * "Change boxes per team" (#711, #2695): an open squares contest's one setting that changes until
 * the numbers are drawn. Offered when the API answers `canChangeBoxLimit`; it sends the contest's
 * rules with the new limit and the entry limit the contest type fixes, and the API checks both.
 */
export function SquaresBoxLimitDialog({
  contestId,
  fixedEntryLimit,
  leagueCode,
  leagueId,
  maxBoxes,
  onOpenChange,
  open,
  rules,
}: {
  contestId: string;
  /** The entries-per-team limit the API says squares fixes, sent as it is. */
  fixedEntryLimit: number | null;
  leagueCode: string;
  leagueId: string;
  /** The most boxes one team may claim, from the API's rules limits. */
  maxBoxes: number | undefined;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  rules: SquaresContestRules;
}) {
  const logger = getLogger().child({ feature: 'squares-box-limit-dialog' });
  const [value, setValue] = useState(String(rules.maxSquaresPerEntry));
  const saveMutation = useInvalidatingMutation({
    mutationFn: async (maxSquaresPerEntry: number) => {
      await updateContestConfiguration({
        path: { id: leagueId, contestId },
        body: { ...rules, maxSquaresPerEntry, maxEntriesPerSquad: fixedEntryLimit },
      });
    },
    onSuccess: () => {
      logger.info({ action: 'contest.boxLimit.succeeded', data: { leagueCode, contestId } }, 'Changed squares box limit');
      onOpenChange(false);
    },
    // The board carries the box limit, so it is read again with the contest.
    invalidates: [...contestReads(contestId), ...managedContestReads(contestId), readsOf(getSquaresBoardQueryKey, { path: { contestId } })],
    onError: (error) => {
      const payload = { action: 'contest.boxLimit.failed', data: { leagueCode, contestId }, err: error };
      if (error instanceof ApiError) {
        logger.warn(payload, 'Squares box limit change was rejected');
      } else {
        logger.error(payload, 'Squares box limit change failed unexpectedly');
      }
    },
  });

  function closeDialog() {
    if (!saveMutation.isPending) {
      saveMutation.reset();
      setValue(String(rules.maxSquaresPerEntry));
      onOpenChange(false);
    }
  }

  return (
    <ConfirmDialog
      confirmLabel={displayString('page.contests.boxLimitSave')}
      // The API checks the range and answers a refusal, shown here.
      error={saveMutation.isError
        ? extractErrorMessage(saveMutation.error, { fallback: displayString('page.contests.boxLimitFailed') })
        : null}
      description={displayString('page.contests.boxLimitDescription')}
      isConfirmDisabled={formText().parse(value) === ''}
      isPending={saveMutation.isPending}
      onCancel={closeDialog}
      onConfirm={() => void saveMutation.mutateAsync(Number(value)).catch(() => undefined)}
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
