import { enumLabel } from '@poolmaster/shared/display-strings';
import { ProviderSyncFindingAction } from '@poolmaster/shared/domain';
import { ConfirmDialog, Notice, QueryState, showToast } from '@/features/shared/ui';
import type { SlotResettleResponse } from '@/lib/api';
import { extractErrorMessage } from '@/lib/errors';
import { useResettleSyncFindingSlot, useSyncFindingResettlePlanQuery, type ResettleSubject } from './use-sync-findings';

const LABEL = enumLabel('ProviderSyncFindingAction', ProviderSyncFindingAction.RESETTLE);

/** The confirm's list: each contest the Re-settle reaches, and which stand because their year closed. */
function ResettleContests({ plan, testId }: { plan: SlotResettleResponse; testId: string }) {
  if (plan.contests.length === 0) {
    return <p data-testid={`${testId}-none`}>No contest covers this slot. Re-settling it resolves its findings.</p>;
  }
  return (
    <ul className="space-y-1" data-testid={`${testId}-contests`}>
      {plan.contests.map((contest) => (
        <li data-testid={`${testId}-contest-${contest.contestId}`} key={contest.contestId}>
          <span className="font-medium">{contest.contestName}</span>
          {` · ${contest.leagueName} · ${String(contest.championshipYear)}`}
          {contest.yearClosed ? <span className="text-muted-foreground">{' · Year closed: its results stand'}</span> : null}
        </li>
      ))}
    </ul>
  );
}

/**
 * Re-settle's confirm on a finding (18.B, ADR 0013): it lists the contests covering the finding's
 * slot, from the API's preview, and says which stand because their league closed that year. Yes
 * queues the Re-settle; the finding resolves once every contest is settled again.
 */
export function SyncFindingResettleConfirm({
  findingId,
  subject,
  open,
  onClose,
  testId,
}: {
  findingId: string;
  subject: ResettleSubject;
  open: boolean;
  onClose: () => void;
  testId: string;
}) {
  const plan = useSyncFindingResettlePlanQuery(findingId, subject, open);
  const mutation = useResettleSyncFindingSlot(subject, {
    onSuccess: (queued) => {
      onClose();
      const reached = queued.contests.filter((contest) => !contest.yearClosed).length;
      showToast({ title: `${LABEL} queued for ${String(reached)} ${reached === 1 ? 'contest' : 'contests'}`, tone: 'success' });
    },
  });
  const nothingToSettle = plan.data !== undefined && plan.data.contests.length > 0 && plan.data.contests.every((contest) => contest.yearClosed);

  return (
    <ConfirmDialog
      confirmLabel={LABEL}
      confirmTestId={`${testId}-confirm`}
      description="Settles every contest below again from the results stored now: their standings, totals and finishes are rewritten, and each league's commissioners are told. The finding resolves once every contest is done."
      error={mutation.isError ? extractErrorMessage(mutation.error, { fallback: 'We could not re-settle this slot.' }) : null}
      isConfirmDisabled={plan.data === undefined || nothingToSettle}
      isPending={mutation.isPending}
      onCancel={onClose}
      onConfirm={() => mutation.mutate()}
      onOpenChange={(next) => (next ? undefined : onClose())}
      open={open}
      pendingLabel="Re-settling..."
      testId={testId}
      title="Re-settle this slot?"
    >
      <QueryState
        error={extractErrorMessage(plan.error, { fallback: 'We could not load the contests.' })}
        loading="Loading contests..."
        query={plan}
        testId={`${testId}-plan`}
      >
        {(loaded) => (
          <>
            <ResettleContests plan={loaded} testId={testId} />
            {nothingToSettle
              ? <Notice data-testid={`${testId}-all-closed`} tone="warning">Every contest on this slot is in a year its league has closed, so there is nothing to re-settle.</Notice>
              : null}
          </>
        )}
      </QueryState>
    </ConfirmDialog>
  );
}
