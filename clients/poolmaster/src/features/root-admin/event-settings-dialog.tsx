import { eventNameLabel, enumLabel, profileWords, tierLabel } from '@poolmaster/contract/display-strings';
import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import {
  updateEvent,
  type SportEventDto,
  type SportEventOverviewDto,
  type SportLeagueDto,
} from '@/lib/api';
import {
  Button,
  ConfirmDialog,
  DetailEditModal,
  formatDateTimeDisplay,
  FormField,
  Input,
  LinkButton,
  showToast,
  Textarea,
  useDisplayPreferences,
  type DetailAction,
  type Fact,
} from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { describeBudgetPricing } from './budget-pricing-format';
import { EventTiersDialog } from './event-tiers-dialog';
import { formatSportEventStatus } from './sport-admin-utils';
import { useDetailEditDialog } from './use-detail-edit-dialog';
import { eventWriteKeys, fieldWriteKeys, useSportEventSlotFieldQuery, useSportEventSlotTiersQuery } from './use-sport-event';
import { editsEventName, settingsRequestBody, settingsSavable, settingsSaveCorrects, settingsSchema, valuesOf, type SettingsValues } from './event-settings-form';
import { usePlatformPricingProfilesQuery, usePlatformTierProfilesQuery } from './use-profiles';

const logger = getLogger().child({ feature: 'root-admin-event-settings' });

/**
 * The Event page's ⚙ (#1890): the event's details first, with its status moves and automatic
 * lifecycle as actions, then Edit for its details, a synced event's name and venue as a root
 * admin's correction of its feed with a note (#3285), with one Save
 * (rules/ux-rules.md §12 item 14).
 */
export function EventSettingsDialog({
  event,
  onClose,
  overview,
  sportLeague,
}: {
  event: SportEventDto;
  onClose: () => void;
  overview: SportEventOverviewDto | undefined;
  sportLeague: SportLeagueDto | undefined;
}) {
  const preferences = useDisplayPreferences();
  const platformTierProfilesQuery = usePlatformTierProfilesQuery();
  const platformPricingProfilesQuery = usePlatformPricingProfilesQuery();
  const [autoToggleOpen, setAutoToggleOpen] = useState(false);
  const [tiersOpen, setTiersOpen] = useState(false);
  // The tiers it edits are the tier-set slot's (#2044), released with the event; a later slot's are edited on the Field tab.
  const tierSetSlot = event.tierSets.find((set) => set.isTierSetSlot);
  const tiersQuery = useSportEventSlotTiersQuery(event.id, tierSetSlot?.seasonSlotId ?? '');
  const fieldQuery = useSportEventSlotFieldQuery(event.id, tierSetSlot?.seasonSlotId ?? '');
  const current = valuesOf(event);

  const form = useForm<SettingsValues>({ resolver: zodResolver(settingsSchema), defaultValues: current, mode: 'onChange' });
  const dialog = useDetailEditDialog(form, current, onClose);
  const eventKeys = fieldWriteKeys(event.id);

  const updateMutation = useInvalidatingMutation({
    mutationFn: async (values: SettingsValues) => {
      const response = await updateEvent({
        path: { eventId: event.id },
        body: settingsRequestBody(values, current, event),
      });
      return response.data.event;
    },
    invalidates: eventKeys,
    onSuccess: () => {
      showToast({ title: `Saved ${eventNameLabel(event)}`, tone: 'success' });
      dialog.saved();
    },
    onError: (error) => logger.warn({ action: 'event.update.failed', err: error }, 'Event update was rejected'),
  });

  const autoMutation = useInvalidatingMutation({
    mutationFn: async (autoLifecycleEnabled: boolean) => {
      const response = await updateEvent({ path: { eventId: event.id }, body: { autoLifecycleEnabled } });
      return response.data.event;
    },
    invalidates: eventWriteKeys(event.id),
    onSuccess: () => setAutoToggleOpen(false),
    onError: (error) => logger.warn({ action: 'event.auto-lifecycle.failed', err: error }, 'Event auto-lifecycle toggle was rejected'),
  });

  // poolmaster-allow-list-lookup: profiles are platform reference data, a handful of rows
  const platformTierProfile = platformTierProfilesQuery.data?.find((profile) => profile.id === sportLeague?.platformTierProfileId);
  const platformTierProfileName = platformTierProfile ? profileWords('tierProfile', platformTierProfile).name : '…';
  // poolmaster-allow-list-lookup: profiles are platform reference data, a handful of rows
  const platformPricingProfile = platformPricingProfilesQuery.data?.find((profile) => profile.id === sportLeague?.platformPricingProfileId);
  const platformPricingProfileName = platformPricingProfile ? profileWords('pricingProfile', platformPricingProfile).name : '…';
  const tierOrder = overview === undefined ? '…' : overview.tierOrderBasis === null ? 'No active field' : enumLabel('FieldOrderBasis', overview.tierOrderBasis);
  const testId = 'root-admin-event-settings-dialog';

  /** The profile the event was priced from, by its words (#2205). */
  const pricedFromName = (profileId: string): string => {
    // poolmaster-allow-list-lookup: profiles are platform reference data, a handful of rows
    const profile = platformPricingProfilesQuery.data?.find((candidate) => candidate.id === profileId);
    return profile ? profileWords('pricingProfile', profile).name : '…';
  };

  const facts: Fact[] = [
    { id: 'league', label: 'Sport league', value: sportLeague?.name ?? '…', testId: `${testId}-league` },
    { id: 'status', label: 'Status', value: formatSportEventStatus(event.status), testId: `${testId}-status` },
    { id: 'starts', label: 'Starts', value: formatDateTimeDisplay(event.startDate, preferences), testId: `${testId}-starts` },
    { id: 'ends', label: 'Ends', value: formatDateTimeDisplay(event.endDate, preferences, 'Not set'), testId: `${testId}-ends` },
    { id: 'venue', label: 'Venue', value: event.venue ?? 'Not set', testId: `${testId}-venue` },
    { id: 'location', label: 'Location', value: event.location ?? 'Not set', testId: `${testId}-location` },
    { id: 'rounds', label: 'Rounds', value: event.roundCount === 0 ? 'Not set' : event.roundCount, testId: `${testId}-rounds` },
    {
      id: 'feedId',
      label: 'Feed ids',
      value: event.providerMappings.length === 0 ? 'None' : event.providerMappings.map((mapping) => `${mapping.externalId} (${mapping.providerName})`).join(' · '),
      testId: `${testId}-feed-id`,
    },
    { id: 'platformTierProfile', label: 'Tier profile', value: platformTierProfileName, testId: `${testId}-tier-profile` },
    {
      id: 'tiers',
      label: 'Tiers',
      value: tiersQuery.data === undefined ? '…' : tiersQuery.data.length === 0 ? 'None' : [...tiersQuery.data].sort((a, b) => a.tierNumber - b.tierNumber).map((tier) => tierLabel(tier.tierNumber)).join(' · '),
      testId: `${testId}-tiers`,
    },
    { id: 'platformPricingProfile', label: 'Pricing profile', value: platformPricingProfileName, testId: `${testId}-pricing-profile` },
    {
      id: 'pricedWith',
      label: 'Priced with',
      value: event.pricing === null ? 'Not priced yet' : `${pricedFromName(event.pricing.platformPricingProfileId)}: ${describeBudgetPricing(event.pricing)}`,
      testId: `${testId}-priced-with`,
    },
    {
      id: 'tierOrder',
      label: 'Tier order from',
      value: tierOrder,
      ...(overview !== undefined && overview.tierOrderBasis !== null && !overview.tierOrderCoversField
        ? { detail: 'Not every participant has it; those without go last' }
        : {}),
      testId: `${testId}-tier-order`,
    },
  ];

  const actions: DetailAction[] = [
    ...(overview?.eventPagePath == null ? [] : [{
      id: 'event-page',
      name: 'Event page',
      description: 'The public page that offers this event\'s contests.',
      control: (
        <LinkButton data-testid={`${testId}-open-event-page`} size="sm" to={overview.eventPagePath} variant="secondary">
          Open event page ›
        </LinkButton>
      ),
    }]),
    ...(tierSetSlot === undefined || tierSetSlot.tiersLocked || tiersQuery.data === undefined || fieldQuery.data === undefined ? [] : [{
      id: 'tiers',
      name: 'Tiers',
      description: 'Override the tiers copied from the sport league\'s tier profile, for this event only.',
      control: (
        <Button data-testid={`${testId}-edit-tiers`} onClick={() => setTiersOpen(true)} size="sm" variant="secondary">
          Edit tiers
        </Button>
      ),
    }]),
    {
      id: 'auto-lifecycle',
      name: event.autoLifecycleEnabled ? 'Automatic lifecycle on' : 'Automatic lifecycle off',
      description: event.autoLifecycleEnabled
        ? 'The event follows its slots: their games start and finish it. Set a slot by hand on the Slots tab.'
        : 'The event stays where it is while its slots move, until a root admin sets a slot on the Slots tab. Turning it back on catches it up with its slots.',
      control: (
        <Button data-testid="root-admin-sport-event-auto-toggle" onClick={() => setAutoToggleOpen(true)} size="sm" variant="secondary">
          {event.autoLifecycleEnabled ? 'Turn off' : 'Turn on'}
        </Button>
      ),
    },
  ];

  const confirmOpen = autoToggleOpen || tiersOpen;

  return (
    <>
      <DetailEditModal
        editLabel="Change name, venue and location"
        {...dialog.modalProps(updateMutation)}
        actions={actions}
        canSave={form.formState.isValid && form.formState.isDirty && settingsSavable(event, current, form.watch())}
        errorFallback="We could not save these details."
        facts={facts}
        open={!confirmOpen}
        saveLabel="Save details"
        testId={testId}
        title={dialog.mode === 'view' ? `${eventNameLabel(event)} settings` : `${eventNameLabel(event)} settings · Edit`}
      >
        <div className="grid gap-4">
          {editsEventName(event) ? (
            <FormField error={form.formState.errors.name?.message} label="Name">
              <Input data-testid="root-admin-sport-event-edit-name" {...form.register('name')} />
            </FormField>
          ) : null}
          <FormField label="Venue">
            <Input data-testid="root-admin-sport-event-edit-venue" {...form.register('venue')} />
          </FormField>
          <FormField label="Location">
            <Input data-testid="root-admin-sport-event-edit-location" {...form.register('location')} />
          </FormField>
          {settingsSaveCorrects(event, current, form.watch()) ? (
            <FormField error={form.formState.errors.note?.message} label="Why you are correcting it">
              <Textarea data-testid="root-admin-sport-event-edit-note" {...form.register('note')} />
            </FormField>
          ) : null}
        </div>
      </DetailEditModal>
      {tiersOpen && tierSetSlot !== undefined && tiersQuery.data !== undefined && fieldQuery.data !== undefined ? (
        <EventTiersDialog event={event} field={fieldQuery.data} onClose={() => setTiersOpen(false)} seasonSlotId={tierSetSlot.seasonSlotId} tiers={tiersQuery.data} />
      ) : null}
      <ConfirmDialog
        confirmLabel={event.autoLifecycleEnabled ? 'Turn off automatic lifecycle' : 'Turn on automatic lifecycle'}
        confirmTestId="root-admin-sport-event-auto-confirm"
        description="While it is on, the event follows its slots. While it is off, only a root admin's slot action moves it."
        error={autoMutation.isError ? extractErrorMessage(autoMutation.error, { fallback: 'The change was rejected.' }) : undefined}
        isPending={autoMutation.isPending}
        onCancel={() => setAutoToggleOpen(false)}
        onConfirm={() => autoMutation.mutate(!event.autoLifecycleEnabled)}
        onOpenChange={(open) => !open && setAutoToggleOpen(false)}
        open={autoToggleOpen}
        testId="root-admin-sport-event-auto-modal"
        title="Automatic lifecycle"
      />
    </>
  );
}
