import { formText } from '@/features/shared/ui/form-text';
import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { DetailEditModal, FormField, Input } from '@/features/shared/ui';
import { useIngestionScheduleSave } from './use-ingestion-schedule-save';

const leadFormSchema = z.object({
  days: formText()
    .refine((value) => /^\d+$/.test(value), 'Enter a whole number of days, 0 or more'),
});
type LeadFormValues = z.infer<typeof leadFormSchema>;

/** The schedule's day counts one lead dialog edits: the Season lead and the next-Season lead. */
export type ScheduleLeadField = 'seasonLeadDays' | 'nextSeasonLeadDays';

/** What a lead dialog says: display strings only; the API holds each lead's range. */
export interface ScheduleLeadCopy {
  /** The dialog's title, e.g. "Season lead". */
  title: string;
  /** The lead's name inside a sentence, e.g. "Season lead" or "next-Season lead". */
  name: string;
  /** The edit field's label, e.g. "Days before a Season starts". */
  fieldLabel: string;
  /** The label of the fact line that shows the lead. */
  factLabel: string;
  /** The words after the day count, e.g. "days before a Season starts". */
  daysPhrase: string;
  /** Why the lead matters, one sentence. */
  why: string;
  /** The test id stem of the dialog and its parts. */
  testId: string;
}

/**
 * One dialog for a day-count lead in the ingestion schedule (#2259 Season lead, #3303 next-Season
 * lead): shows the lead, edits it as a whole number of days and saves only that field through the
 * schedule's one PUT. The API checks the range and says when a value is out of it.
 */
export function ScheduleLeadDialog({
  field,
  days,
  copy,
  onClose,
}: {
  field: ScheduleLeadField;
  days: number;
  copy: ScheduleLeadCopy;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<'view' | 'edit'>('view');
  const { testId } = copy;
  const form = useForm<LeadFormValues>({
    resolver: zodResolver(leadFormSchema),
    defaultValues: { days: String(days) },
    mode: 'onChange',
  });

  const saveMutation = useIngestionScheduleSave({
    successTitle: `Saved the ${copy.name}`,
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
      errorFallback={`We could not save the ${copy.name}.`}
      facts={[
        {
          id: 'lead',
          label: copy.factLabel,
          value: `${String(days)} ${copy.daysPhrase}`,
          testId: `${testId}-lead`,
        },
        { id: 'why', label: 'Why', value: copy.why, testId: `${testId}-why` },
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
        void form.handleSubmit((values) => saveMutation.mutate({ [field]: Number(values.days) }))()
      }
      open
      pendingLabel="Saving..."
      saveLabel="Save"
      testId={testId}
      title={mode === 'view' ? copy.title : `${copy.title} · Edit`}
    >
      <FormField error={form.formState.errors.days?.message} label={copy.fieldLabel}>
        <Input data-testid={`${testId}-days`} inputMode="numeric" {...form.register('days')} />
      </FormField>
    </DetailEditModal>
  );
}
