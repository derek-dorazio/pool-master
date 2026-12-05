import { updateIngestionSchedule, type IngestionScheduleConfigPatch } from '@/lib/api';
import { showToast } from '@/features/shared/ui';
import { throwApiError } from '@/lib/errors';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';

/**
 * Saves a patch of the ingestion schedule through its one PUT, toasts `successTitle` and refreshes the
 * root admin settings. The sync and Season lead dialogs both save through it.
 */
export function useIngestionScheduleSave({
  successTitle,
  onSaved,
}: {
  successTitle: string;
  onSaved: () => void;
}) {
  return useInvalidatingMutation({
    mutationFn: async (patch: IngestionScheduleConfigPatch) => {
      const response = await updateIngestionSchedule({ body: patch });
      if (!response.data) {
        throwApiError(response.error, 'Sync schedule update response is missing data.');
      }
      return response.data;
    },
    onSuccess: () => {
      showToast({ title: successTitle, tone: 'success' });
      onSaved();
    },
    invalidates: [QueryKeys.rootAdmin.settings],
  });
}
