import { zodResolver } from '@hookform/resolvers/zod';
import { TierRowButtons } from './tier-row-buttons';
import { useQuery } from '@tanstack/react-query';
import { useFieldArray, useForm, useWatch } from 'react-hook-form';
import { previewEventSlotTiersReplaceOptions, replaceEventSlotTiers, type SportEventDto, type SportEventTierDto } from '@/lib/api';
import { eventNameLabel, tierLabel } from '@poolmaster/contract/display-strings';
import { Button, FormModal, FormSection, showToast, Text } from '@/features/shared/ui';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import {
  eventTiersRequestBody,
  eventTiersSchema,
  eventTiersValuesOf,
  nextTierKey,
  type EventTiersValues,
} from './event-tiers-form';
import { fieldWriteKeys } from './use-sport-event';

const logger = getLogger().child({ feature: 'root-admin-event-tiers' });

/**
 * Save writes the tiers, then places the field in them in a second write (the tier replace route).
 * An unexpected failure may be the second one, with the tiers already saved: Save again finishes it.
 */
/**
 * The event's own tiers, from ⚙ (#1890): an optional override of the tiers it copied from its
 * sport league's tier profile. Rename, reorder, add or remove them; Save places the field in the
 * new tiers. A participant placed by hand keeps its place unless its tier is removed: the API's
 * preview says how many lose a hand placement that way, and Save ends those placements.
 */
export function EventTiersDialog({
  event,
  onClose,
  seasonSlotId,
  tiers,
}: {
  event: SportEventDto;
  onClose: () => void;
  /** The Season slot whose set's tiers these are (#2044). */
  seasonSlotId: string;
  tiers: readonly SportEventTierDto[];
}) {
  const testId = 'root-admin-event-tiers-dialog';
  const form = useForm<EventTiersValues>({ resolver: zodResolver(eventTiersSchema), defaultValues: eventTiersValuesOf(tiers), mode: 'onChange' });
  const rows = useFieldArray({ control: form.control, name: 'tiers' });
  const values = useWatch({ control: form.control }) as EventTiersValues;
  const keptKeys = values.tiers.map((tier) => tier.tierKey);
  const removesATier = tiers.some((tier) => !keptKeys.includes(tier.tierKey));
  const preview = useQuery({
    ...previewEventSlotTiersReplaceOptions({ path: { eventId: event.id, seasonSlotId }, query: { tierKeys: keptKeys } }),
    enabled: removesATier,
  });
  const dropped = removesATier ? preview.data?.droppedHandPlacements.length ?? 0 : 0;

  const saveMutation = useInvalidatingMutation({
    mutationFn: async (submitted: EventTiersValues) => {
      await replaceEventSlotTiers({ path: { eventId: event.id, seasonSlotId }, body: eventTiersRequestBody(submitted) });
    },
    invalidates: fieldWriteKeys(event.id),
    onSuccess: () => {
      showToast({ title: `Saved ${eventNameLabel(event)}'s tiers`, tone: 'success' });
      onClose();
    },
    onError: (error) => logger.warn({ action: 'event.tiers.save.failed', data: { sportEventId: event.id }, err: error }, 'Tier change was rejected'),
  });

  return (
    <FormModal
      canSave={form.formState.isValid && form.formState.isDirty && (!removesATier || preview.isSuccess)}
      error={saveMutation.error}
      errorContext="eventTiers"
      errorFallback="We could not save these tiers."
      isPending={saveMutation.isPending}
      onCancel={onClose}
      onOpenChange={(open) => (open ? undefined : onClose())}
      onSave={() => void form.handleSubmit((submitted) => saveMutation.mutate(submitted))()}
      open
      pendingLabel="Saving..."
      saveLabel="Save tiers"
      testId={testId}
      title={`${eventNameLabel(event)} tiers`}
    >
      <div className="grid gap-4">
        <FormSection
          help="These tiers replace the ones copied from the sport league's tier profile. Saving places the field in them again; a participant placed by hand keeps its tier."
          testId={`${testId}-tiers`}
          title="Tiers, first to last"
        >
          <div className="grid gap-2">
            {rows.fields.map((row, index) => (
              <div className="flex items-end gap-2" data-testid={`${testId}-row-${String(index)}`} key={row.id}>
                <div className="flex-1"><Text data-testid={`${testId}-label-${String(index)}`}>{tierLabel(index + 1)}</Text></div>
                <TierRowButtons count={rows.fields.length} index={index} move={(from, to) => rows.move(from, to)} remove={(at) => rows.remove(at)} testId={testId} />
              </div>
            ))}
            <div>
              <Button
                data-testid={`${testId}-add`}
                onClick={() => rows.append({ tierKey: nextTierKey([...tiers, ...values.tiers].map((tier) => tier.tierKey)) })}
                size="sm"
                type="button"
                variant="secondary"
              >
                + Add tier
              </Button>
            </div>
          </div>
        </FormSection>
        {dropped > 0 ? (
          <Text data-testid={`${testId}-dropped`}>
            {`${String(dropped)} placed by hand ${dropped === 1 ? 'is' : 'are'} in a removed tier. Saving ends ${dropped === 1 ? 'that hand placement' : 'those hand placements'} and places them with the field.`}
          </Text>
        ) : null}
      </div>
    </FormModal>
  );
}
