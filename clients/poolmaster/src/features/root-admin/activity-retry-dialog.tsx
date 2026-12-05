import { ConfirmDialog, useMutationActionWorkflow } from '@/features/shared/ui';
import { retryActivityJob, type ActivityJobDto } from '@/lib/api';
import { extractErrorMessage, throwApiError } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';
import { jobTitle } from './activity-labels';

/**
 * Runs a failed job again after a yes (#2432), opened from its job dialog in that dialog's place.
 * The job keeps its own payload and gets its automatic tries again; every Activity grid reads it
 * afresh. A refusal (the job is no longer FAILED, or is gone) shows its reason here.
 */
export function ActivityRetryDialog({ job, onClose }: { job: ActivityJobDto; onClose: () => void }) {
  const retry = useMutationActionWorkflow({
    action: async () => {
      const response = await retryActivityJob({ path: { jobId: job.id } });
      if (!response.data?.job) throwApiError(response.error, 'Retry response is missing data.');
    },
    invalidateQueries: [QueryKeys.rootAdmin.activity],
    onClose,
    successToast: { title: 'Queued the job to run again', tone: 'success' },
  });
  const cancel = () => {
    retry.reset();
    onClose();
  };

  return (
    <ConfirmDialog
      confirmLabel="Run again"
      description="It runs now with the same input and gets its automatic retries again if it fails."
      error={retry.error ? extractErrorMessage(retry.error, { fallback: 'We could not queue the job again.' }) : undefined}
      isPending={retry.isPending}
      onCancel={cancel}
      // A refusal shows its reason in the dialog, so the rejection is already handled.
      onConfirm={() => void retry.run().catch(() => undefined)}
      // Opened from outside, so the one change the dialog reports is a close.
      onOpenChange={cancel}
      open
      pendingLabel="Queuing..."
      testId="activity-retry-dialog"
      title={`Run ${jobTitle(job)} again?`}
    />
  );
}
