import { zodResolver } from '@hookform/resolvers/zod';
import { useController, useForm } from 'react-hook-form';
import { explicitOrderValues, FieldOrderBasisOrder, formatDollars } from '@poolmaster/shared/domain';
import { PlatformPricingProfileWriteRequestSchema } from '@poolmaster/shared/dto';
import { createPlatformPricingProfile, type PlatformPricingProfileDto, type PlatformPricingProfileWriteRequest } from '@/lib/api';
import { FormField, Input, useMutationActionWorkflow } from '@/features/shared/ui';
import { throwApiError } from '@/lib/errors';
import { numberFieldErrors } from '@/lib/number-field-errors';
import { QueryKeys } from '@/lib/query-keys';
import { clearsSaveError } from './clears-save-error';
import type { ProfileEditorProps } from './profile-dialog';
import { ProfileFormModal } from './profile-form-modal';

const { shape } = PlatformPricingProfileWriteRequestSchema;
const dollarsRange = (min: number, max: number) => `From ${formatDollars(min)} to ${formatDollars(max)}.`;
const shareRange = (min: number, max: number) => `From ${min}% to ${max}% of the cap.`;

const pricingErrors = numberFieldErrors({
  salaryCap: { schema: shape.salaryCap, range: dollarsRange, blank: 'Enter a salary cap.', whole: 'Whole dollars only.' },
  unit: { schema: shape.unit, range: dollarsRange, blank: 'Enter a rounding unit.', whole: 'Whole dollars only.' },
  topSharePercent: { schema: shape.topSharePercent, range: shareRange, blank: 'Enter a share of the cap.' },
  floorSharePercent: { schema: shape.floorSharePercent, range: shareRange, blank: 'Enter a share of the cap.' },
  steepness: { schema: shape.steepness, range: (min, max) => `From ${min} to ${max}.`, blank: 'Enter a steepness.' },
});

const NUMBER_FIELDS = [
  { key: 'salaryCap', label: 'Salary cap ($)', step: '1' },
  { key: 'unit', label: 'Unit ($)', step: '1' },
  { key: 'topSharePercent', label: 'Top share (% of cap)', step: 'any' },
  { key: 'floorSharePercent', label: 'Floor share (% of cap)', step: 'any' },
  { key: 'steepness', label: 'Steepness', step: 'any' },
] as const;

/** A new pricing profile's form as it opens; a profile once made is never edited (#2364). */
const NEW_PROFILE: PlatformPricingProfileWriteRequest = { code: '', name: '', description: '', sources: explicitOrderValues(FieldOrderBasisOrder), salaryCap: 50_000, unit: 100, topSharePercent: 24, floorSharePercent: 12, steepness: 4 };

/**
 * A pricing profile's dialog (#1849): a profile's view, or a new one's form. A profile once made is
 * never edited (#2364). Save creates the profile and hands back what the server saved; a refusal (a
 * taken code or name, values that disagree) stays in the dialog.
 */
export function PlatformPricingProfileEditor(dialog: ProfileEditorProps<PlatformPricingProfileDto>) {
  const { onSaved } = dialog;
  const form = useForm<PlatformPricingProfileWriteRequest>({
    resolver: zodResolver(PlatformPricingProfileWriteRequestSchema, { error: pricingErrors }),
    defaultValues: NEW_PROFILE,
  });
  const save = useMutationActionWorkflow({
    action: async (body: PlatformPricingProfileWriteRequest) => {
      const response = await createPlatformPricingProfile({ body });
      if (!response.data?.platformPricingProfile) {
        throwApiError(response.error, 'Pricing profile response is missing data.');
      }
      return response.data.platformPricingProfile;
    },
    invalidateQueries: [QueryKeys.rootAdmin.platformPricingProfiles],
    onSuccess: onSaved,
    successToast: { title: 'Pricing profile saved', tone: 'success' },
  });
  const { errors } = form.formState;
  const clearError = clearsSaveError(save);
  const sources = useController({ control: form.control, name: 'sources' });

  return (
    <ProfileFormModal
      dialog={dialog}
      errorFallback="We could not save the pricing profile."
      form={form}
      identity={{ errors, onEdit: clearError, register: (field) => form.register(field, { onChange: clearError }), sources: sources.field }}
      kind="pricing"
      save={save}
      newTitle="New pricing profile"
    >
      <>
        <div className="grid gap-4 sm:grid-cols-2">
          {NUMBER_FIELDS.map((field) => (
            <FormField error={errors[field.key]?.message} id={`pricing-profile-${field.key}`} key={field.key} label={field.label}>
              <Input
                data-testid={`root-admin-pricing-profile-editor-${field.key}`}
                id={`pricing-profile-${field.key}`}
                step={field.step}
                type="number"
                {...form.register(field.key, { valueAsNumber: true, onChange: clearError })}
              />
            </FormField>
          ))}
        </div>
      </>
    </ProfileFormModal>
  );
}
