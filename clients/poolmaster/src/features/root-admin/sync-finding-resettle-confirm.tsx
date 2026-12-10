import { enumLabel } from '@poolmaster/shared/display-strings';
import { ProviderSyncFindingAction } from '@poolmaster/shared/domain';
import { ConfirmDialog, Notice, QueryState, Text, showToast } from '@/features/shared/ui';
import type { SlotResettleResponse } from '@/lib/api';
import { extractErrorMessage } from '@/lib/errors';
import { useResettleSyncFindingSlot, useSlotResettlePlanQuery, type ResettleSubject } from './use-sync-findings';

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
          <Text as="span" weight="medium">{contest.contestName}</Text>
          {` · ${contest.leagueName} · ${String(contest.championshipYear)}`}
          {contest.yearClosed ? <Text as="span" tone="muted">{' · Year closed: its results stand'}</Text> : null}
        </li>
      ))}
    </ul>
  );
}

/**
 * Re-settle's confirm on a finding (18.B, domain-model-concepts §4 *Not in the model*): it lists the contests covering the finding's
 * slot, from the API's preview, and says which stand because their league closed that year. Yes
 * queues the Re-settle; the finding resolves once every contest is settled again. A correction
 * re-settles its slot by itself (#3060); this is the root admin's way when that could not finish.
 */
export function SyncFindingResettleConfirm({
  subject,
  open,
  onClose,
  testId,
}: {
  subject: ResettleSubject;
  open: boolean;
  onClose: () => void;
  testId: string;
}) {
  const plan = useSlotResettlePlanQuery(subject, open);
  const mutation = useResettleSyncFindingSlot(subject, {
    onSuccess: (queued) => {
      onClose();
      showToast({ title: `${LABEL} queued for ${String(queued.contestsReached)} ${queued.contestsReached === 1 ? 'contest' : 'contests'}`, tone: 'success' });
    },
  });

  return (
    <ConfirmDialog
      confirmLabel={LABEL}
      confirmTestId={`${testId}-confirm`}
      description="Settles every contest below again from the results stored now: their standings, totals and finishes are rewritten, and each league's commissioners are told. The finding resolves once every contest is done. A corrected result re-settles its slot by itself about half an hour later and emails the root admins, so this is for a slot that Re-settle could not finish; pressed while one waits, it joins it."
      error={mutation.isError ? extractErrorMessage(mutation.error, { fallback: 'We could not re-settle this slot.' }) : null}
      isConfirmDisabled={plan.data?.canResettle !== true}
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
            {loaded.canResettle
              ? null
              : <Notice data-testid={`${testId}-all-closed`} tone="warning">Every contest on this slot is in a year its league has closed, so there is nothing to re-settle.</Notice>}
          </>
        )}
      </QueryState>
    </ConfirmDialog>
  );
}
