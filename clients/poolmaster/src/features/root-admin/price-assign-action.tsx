import { useState } from 'react';
import { SportEventParticipantStatus } from '@poolmaster/contract';
import type { SportEventOverviewDto } from '@/lib/api';
import { autoAssignEventSlotPrices } from '@/lib/api';
import { Button, ConfirmDialog } from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { valuationWriteKeys } from './use-sport-event';
import type { EventFieldEntry } from './event-field-patch';
import { describeFieldOrder } from './field-order-copy';

/**
 * Field tab › Auto-assign prices (#93): prices the slot's active field for budget contests, best
 * first, by the sport league's pricing profile (#4427). The admin confirms and sends no values.
 * Repeatable until release.
 */
export function PriceAssignAction({
  disabled,
  eventId,
  field,
  isPriced,
  overview,
  seasonSlotId,
}: {
  disabled: boolean;
  eventId: string;
  /** The event's field: its active participants are priced, in the order the dialog names (#1807). */
  field: readonly EventFieldEntry[];
  /** Whether the slot's set has prices now, which assigning again replaces. */
  isPriced: boolean;
  /** The event's overview: the order the server decided for its field, which the dialog names. */
  overview: SportEventOverviewDto | undefined;
  /** The Season slot whose set is priced (#2044). */
  seasonSlotId: string;
}) {
  const activeParticipantCount = field.filter((entry) => (entry.status === SportEventParticipantStatus.ACTIVE)).length;
  const logger = getLogger().child({ feature: 'root-admin-event-field' });
  const [open, setOpen] = useState(false);

  const mutation = useInvalidatingMutation({
    mutationFn: async () => {
      const response = await autoAssignEventSlotPrices({ path: { eventId, seasonSlotId } });
      return response.data;
    },
    // Prices land on the field's valuations; the tournament carries its salary cap and readiness.
    invalidates: valuationWriteKeys(eventId),
    onSuccess: () => setOpen(false),
    onError: (error) => {
      logger.warn({ action: 'event.prices.autoAssign.failed', err: error }, 'Price auto-assign was rejected');
    },
  });

  function openDialog() {
    mutation.reset();
    setOpen(true);
  }

  return (
    <>
      <Button
        data-testid="root-admin-tier-auto-prices"
        disabled={disabled}
        onClick={openDialog}
        size="sm"
        variant="secondary"
      >
        Auto-assign prices
      </Button>
      <ConfirmDialog
        confirmLabel={isPriced ? 'Replace prices' : 'Assign prices'}
        confirmTestId="root-admin-tier-auto-prices-confirm"
        description={`${describeFieldOrder(overview, activeParticipantCount > 0)} Every active participant is priced in that order, the order tiers use too, the first dearest, for every number of picks a budget contest may have. Tiers are untouched. You can price again until the event is released.`}
        error={mutation.isError ? extractErrorMessage(mutation.error, { fallback: 'We could not assign prices.' }) : undefined}
        isPending={mutation.isPending}
        onCancel={() => setOpen(false)}
        onConfirm={() => mutation.mutate()}
        onOpenChange={(next) => !next && setOpen(false)}
        open={open}
        testId="root-admin-tier-auto-prices-modal"
        title="Auto-assign prices"
      />
    </>
  );
}
