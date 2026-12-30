import { displayString } from '@poolmaster/contract/display-strings';
import { useState, type ReactNode } from 'react';
import { openContestMutation } from '@/lib/api';
import { apiWrite, useWrite } from '@/lib/api-writes';
import { extractErrorMessage } from '@/lib/errors';
import { Button, ConfirmDialog } from '@/features/shared/ui';
import { entryWriteReads } from './use-contest-entries';
import { leagueContestReads } from './use-league-contests-query';
import { managedContestReads } from './use-managed-contest-query';

const openContestWrite = apiWrite(openContestMutation, {
  invalidates: (_answer, request) => [
    ...leagueContestReads(request.path.id),
    ...managedContestReads(request.path.contestId),
    ...entryWriteReads({ id: request.path.contestId, leagueId: request.path.id }),
  ],
  saved: (answer) => ({ title: displayString('page.contests.openToast', { contest: answer.contest.name }), tone: 'success' }),
  log: { feature: 'open-contest-action', action: 'contest.open' },
});

/**
 * "Open to league" (#117): the commissioner's one-way release of a draft contest. Members can
 * enter it from then on, and its settings can never change again, so it asks first.
 */
export function OpenContestAction({
  contestId,
  leagueId,
}: {
  contestId: string;
  leagueId: string;
}) {
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);

  return (
    <>
      <Button
        data-action="open"
        data-testid="contest-open-to-league"
        onClick={() => setIsConfirmOpen(true)}
      >
        {displayString('page.contests.openToLeague')}
      </Button>
      <OpenContestDialog
        contestId={contestId}
        leagueId={leagueId}
        onOpenChange={setIsConfirmOpen}
        open={isConfirmOpen}
      />
    </>
  );
}

/**
 * The question "Open to league" asks, and the release once the commissioner confirms, wherever
 * they start it: the contest's own page or the "⋯" on its row in the contests list. A release
 * ends in a toast; a refusal shows inside the dialog, which stays open. Started from the list, it
 * shows the contest's readiness checks as `children` and holds Open until they pass.
 */
export function OpenContestDialog({
  children,
  contestId,
  isConfirmDisabled = false,
  leagueId,
  onOpenChange,
  open,
}: {
  /** Drawn under the question: the readiness checks when the dialog starts from the list. */
  children?: ReactNode;
  contestId: string;
  isConfirmDisabled?: boolean;
  leagueId: string;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const openContest = useWrite(openContestWrite);
  const confirm = async () => {
    const outcome = await openContest.run({ path: { id: leagueId, contestId } });
    if (outcome.saved) onOpenChange(false);
  };

  function closeDialog() {
    if (!openContest.isPending) {
      openContest.reset();
      onOpenChange(false);
    }
  }

  return (
    <ConfirmDialog
      confirmLabel={displayString('page.contests.openToLeague')}
      confirmTestId="contest-open-confirm"
      error={openContest.error === null
        ? null
        : extractErrorMessage(openContest.error, {
          context: 'contestSetup',
          fallback: displayString('page.contests.openFailed'),
        })}
      description={displayString('page.contests.openDescription')}
      isConfirmDisabled={isConfirmDisabled}
      isPending={openContest.isPending}
      onCancel={closeDialog}
      onConfirm={() => void confirm()}
      // Opened from outside the dialog, so the one change it reports is a close (Escape).
      onOpenChange={closeDialog}
      open={open}
      pendingLabel={displayString('page.contests.openOpening')}
      testId="contest-open-dialog"
      title={displayString('page.contests.openTitle')}
    >
      {children}
    </ConfirmDialog>
  );
}
