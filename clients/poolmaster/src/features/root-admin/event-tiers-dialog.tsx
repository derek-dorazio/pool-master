import { explicitOrderValues, PlatformTierProfileLastTierOrder } from '@poolmaster/contract';
import { displayString, enumLabel, eventNameLabel } from '@poolmaster/contract/display-strings';
import { zReplaceSportEventTiersRequest } from '@poolmaster/contract/sdk/schemas';
import { FormDialog } from '@/features/shared/ui';
import { previewEventSlotTiersReplaceOptions, replaceEventSlotTiersMutation, type ReplaceEventSlotTiersData, type SportEventDto, type SportEventSlotTierSettingsResponse } from '@/lib/api';
import { apiWrite, askedConsequence } from '@/lib/api-writes';
import { fieldWriteKeys } from './use-sport-event';

const changeTiersWrite = apiWrite(replaceEventSlotTiersMutation, {
  invalidates: (_answer, { path }) => fieldWriteKeys(path.eventId),
  asks: {
    title: () => displayString('page.rootAdmin.eventTiersAsk'),
    // Which hand placements the new number of tiers ends, by the API's own answer (#3287).
    consequence: askedConsequence({
      read: ({ body, path }: Pick<ReplaceEventSlotTiersData, 'body' | 'path'>) => previewEventSlotTiersReplaceOptions({ path, query: { tierCount: body.tierCount } }),
      words: ({ droppedHandPlacements }) => ({
        lead: droppedHandPlacements.length === 0
          ? displayString('page.rootAdmin.eventTiersPlaces')
          : displayString('page.rootAdmin.eventTiersDrops', { count: droppedHandPlacements.length }),
      }),
    }),
    confirmLabel: displayString('page.rootAdmin.eventTiersConfirm'),
  },
  refused: { fallback: displayString('page.rootAdmin.eventTiersNotSaved') },
  log: { feature: 'root-admin-event-tiers', action: 'event.tiers.save' },
});

/**
 * An event slot's own tiers in place of its sport league's (#3289): how many, how many go in each,
 * and what the last one takes, starting from what the API says they are now. Saving places the
 * field in them, after a question that says which hand placements end.
 */
export function EventTiersDialog({ event, onClose, seasonSlotId, settings }: {
  event: SportEventDto;
  onClose: () => void;
  /** The Season slot whose set's tiers these are (#2044). */
  seasonSlotId: string;
  settings: SportEventSlotTierSettingsResponse;
}) {
  return (
    <FormDialog
      fields={(field) => [
        field.number('tierCount', { label: displayString('page.rootAdmin.eventTiersCount') }),
        field.number('tierSize', { label: displayString('page.rootAdmin.eventTiersSize'), helperText: displayString('page.rootAdmin.eventTiersSizeHelp') }),
        field.choice('lastTier', {
          label: displayString('page.rootAdmin.eventTiersLast'),
          options: explicitOrderValues(PlatformTierProfileLastTierOrder).map((lastTier) => ({ value: lastTier, label: enumLabel('PlatformTierProfileLastTier', lastTier) })),
        }),
        field.number('lastTierMax', { label: displayString('page.rootAdmin.eventTiersLastMax'), helperText: displayString('page.rootAdmin.eventTiersLastMaxHelp') }),
      ]}
      onClose={onClose}
      open
      request={(body) => ({ path: { eventId: event.id, seasonSlotId }, body })}
      schema={zReplaceSportEventTiersRequest}
      testId="root-admin-event-tiers"
      title={displayString('page.rootAdmin.eventTiersTitle', { event: eventNameLabel(event) })}
      values={{
        tierCount: settings.tierCount,
        tierSize: settings.tierSize ?? '',
        lastTier: settings.lastTier ?? '',
        lastTierMax: settings.lastTierMax ?? '',
      }}
      write={changeTiersWrite}
    />
  );
}
