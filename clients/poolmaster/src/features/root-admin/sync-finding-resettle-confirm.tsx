import type { ReactNode } from 'react';
import { ConfirmDialog, LoadingState, Notice, showToast } from '@/features/shared/ui';
import type { SlotResettlePreviewResponse } from '@/lib/api';
import { extractErrorMessage } from '@/lib/errors';
import { SLOT_RESETTLE_WORDS, slotResettleQueuedText, slotResettleText } from './slot-resettle-text';
import { ResettleQueuedAt } from './resettle-queued-at';
import { useResettleSyncFindingSlot, useSlotResettlePreviewQuery, type ResettleSubject } from './use-sync-findings';

/**
 * Re-settle's confirm on a finding (18.B, domain-model-concepts §4 *Not in the model*): it says what
 * the Re-settle will do in the API's own counts (#3300), read when it opens, and cannot be
 * confirmed until that answer is in, on a failed read, or when the answer says the slot cannot be
 * re-settled. Yes queues the Re-settle.
 */
export function SyncFindingResettleConfirm({
  subject,
  queuedAt,
  open,
  onClose,
  testId,
}: {
  subject: ResettleSubject;
  /** When the slot's waiting Re-settle is due, as the finding says (#3088); null while none waits. */
  queuedAt: string | null;
  open: boolean;
  onClose: () => void;
  testId: string;
}) {
  const preview = useSlotResettlePreviewQuery(subject, open);
  const mutation = useResettleSyncFindingSlot(subject, {
    onSuccess: (queued) => {
      onClose();
      showToast({ title: slotResettleQueuedText(queued.consequence), tone: 'success' });
    },
  });

  return (
    <ConfirmDialog
      confirmLabel={SLOT_RESETTLE_WORDS.confirm}
      confirmTestId={`${testId}-confirm`}
      description={<span data-testid={`${testId}-consequence`}>{consequenceText(preview)}</span>}
      error={mutation.isError ? extractErrorMessage(mutation.error, { fallback: 'We could not re-settle this slot.' }) : null}
      isConfirmDisabled={preview.data?.canResettle !== true}
      isPending={mutation.isPending}
      onCancel={onClose}
      onConfirm={() => mutation.mutate()}
      onOpenChange={(next) => (next ? undefined : onClose())}
      open={open}
      pendingLabel={SLOT_RESETTLE_WORDS.pending}
      testId={testId}
      title={SLOT_RESETTLE_WORDS.title}
    >
      {queuedAt === null ? null : <Notice tone="info"><ResettleQueuedAt at={queuedAt} testId={`${testId}-due`} /></Notice>}
      {preview.data?.canResettle === false
        ? <Notice data-testid={`${testId}-all-closed`} tone="warning">{SLOT_RESETTLE_WORDS.cannot}</Notice>
        : null}
    </ConfirmDialog>
  );
}

/** What the confirm says: the API's answer worded, or why there is none to confirm on. */
function consequenceText(preview: { data: SlotResettlePreviewResponse | undefined; isError: boolean; error: unknown }): ReactNode {
  if (preview.data !== undefined) return slotResettleText(preview.data.consequence);
  if (preview.isError) return extractErrorMessage(preview.error, { fallback: 'We could not read what this will do, so it cannot be confirmed.' });
  return <LoadingState size="plain" />;
}
