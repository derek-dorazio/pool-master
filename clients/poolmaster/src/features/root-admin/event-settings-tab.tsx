import { Stack } from '@/features/shared/ui';
import { EventDetailsSection } from './event-details-section';
import { EventLifecycleSection } from './event-lifecycle-section';
import { useEventPage } from './event-page-context';
import { EventReleaseSection } from './event-release-section';

/**
 * The Event page's Settings view: the event's release while it can still be released, its details,
 * and whether its slots move it. Mostly read, so a section shows its values and one Edit opens a form.
 */
export function EventSettingsTab() {
  const { event, overview } = useEventPage();
  return (
    <Stack gap="section" testId="root-admin-event-settings">
      {event.releaseChecks === null ? null : <EventReleaseSection checks={event.releaseChecks} event={event} overview={overview} />}
      <EventDetailsSection event={event} overview={overview} />
      <EventLifecycleSection event={event} />
    </Stack>
  );
}
