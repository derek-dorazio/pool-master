import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { DetailEditModal, FormField, Input } from '@/features/shared/ui';
import { useIngestionScheduleSave } from './use-ingestion-schedule-save';

const seasonLeadFormSchema = z.object({
  days: z
    .string()
    .trim()
    .refine((value) => /^\d+$/.test(value), 'Enter a whole number of days, 0 or more'),
});
type SeasonLeadFormValues = z.infer<typeof seasonLeadFormSchema>;

/**
 * The schedule's Season lead (#2259): how many days before a Season starts its league counts as in
 * season, so its opening slot's field (odds, spreads) syncs at the in-season interval before the
 * first game. One value for every league; the API holds its range and says when a value is out of it.
 */
export function SeasonLeadDialog({ days, onClose }: { days: number; onClose: () => void }) {
  const [mode, setMode] = useState<'view' | 'edit'>('view');
  const testId = 'root-admin-season-lead-dialog';
  const form = useForm<SeasonLeadFormValues>({
    resolver: zodResolver(seasonLeadFormSchema),
    defaultValues: { days: String(days) },
    mode: 'onChange',
  });

  const saveMutation = useIngestionScheduleSave({
    successTitle: 'Saved the Season lead',
    onSaved: () => setMode('view'),
  });

  const cancelEdit = () => {
    form.reset({ days: String(days) });
    saveMutation.reset();
    setMode('view');
  };

  return (
    <DetailEditModal
      editLabel="Change lead days"
      canSave={form.formState.isValid && form.formState.isDirty}
      error={saveMutation.error}
      errorFallback="We could not save the Season lead."
      facts={[
        {
          id: 'lead',
          label: 'In season from',
          value: `${String(days)} days before a Season starts`,
          testId: `${testId}-lead`,
        },
        {
          id: 'why',
          label: 'Why',
          value:
            "Each league's opening slot syncs its field, odds and spreads at the in-season interval before the first game.",
          testId: `${testId}-why`,
        },
      ]}
      isPending={saveMutation.isPending}
      mode={mode}
      onCancel={onClose}
      onCancelEdit={cancelEdit}
      onEdit={() => {
        form.reset({ days: String(days) });
        setMode('edit');
      }}
      onOpenChange={(open) => (open ? undefined : onClose())}
      onSave={() =>
        void form.handleSubmit((values) =>
          saveMutation.mutate({ seasonLeadDays: Number(values.days) }),
        )()
      }
      open
      pendingLabel="Saving..."
      saveLabel="Save"
      testId={testId}
      title={mode === 'view' ? 'Season lead' : 'Season lead · Edit'}
    >
      <FormField error={form.formState.errors.days?.message} label="Days before a Season starts">
        <Input data-testid={`${testId}-days`} inputMode="numeric" {...form.register('days')} />
      </FormField>
    </DetailEditModal>
  );
}
