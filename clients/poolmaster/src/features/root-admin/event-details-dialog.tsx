import { displayString, eventNameLabel } from '@poolmaster/contract/display-strings';
import { zUpdateSportEventRequest } from '@poolmaster/contract/sdk/schemas';
import { FormDialog } from '@/features/shared/ui';
import { updateEventMutation, type SportEventDto } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { errorCodeMessage } from '@/lib/errors';
import { fieldWriteKeys } from './use-sport-event';

const saveDetailsWrite = apiWrite(updateEventMutation, {
  invalidates: (_answer, { path }) => fieldWriteKeys(path.eventId),
  refused: { fallback: displayString('page.rootAdmin.eventDetailsNotSaved') },
  log: { feature: 'root-admin-event-settings', action: 'event.details.save' },
});

const detailsSchema = zUpdateSportEventRequest.pick({ name: true, venue: true, location: true }).required({ name: true });
/** The same form where a value is a correction of what the feed sends, kept with why it was made. */
const correctionSchema = zUpdateSportEventRequest.pick({ name: true, venue: true, location: true, note: true }).required({ name: true, note: true });

type FactEntries = NonNullable<SportEventDto['factEntries']>;
type FactEntry = FactEntries[keyof FactEntries];

/** Why the API takes no entry of this value, as the field's own reason; nothing while it takes one. */
function lockOf({ refusal }: FactEntry): string | undefined {
  return refusal === null ? undefined : errorCodeMessage(refusal);
}

/** The details that differ from the event's; an emptied box comes through as absent, and is sent as cleared. */
function changedDetails(event: SportEventDto, { location = null, name, venue = null }: { location?: string | null; name: string; venue?: string | null }) {
  return {
    ...(name !== eventNameLabel(event) && { name }),
    ...(venue !== event.venue && { venue }),
    ...(location !== event.location && { location }),
  };
}

/**
 * Edits an event's name, venue and location, each as the API offers it: an event no feed states
 * takes them as its own, and any other as corrections held over the feed with a note. A name its
 * competition or slot sets is shown locked with why. Only changed values are sent.
 */
export function EventDetailsDialog({ entries, event, onClose }: { entries: FactEntries; event: SportEventDto; onClose: () => void }) {
  const name = eventNameLabel(event);
  const values = { name, venue: event.venue ?? '', location: event.location ?? '' };
  const details = {
    name: { label: displayString('page.rootAdmin.eventName'), locked: lockOf(entries.name) },
    venue: { label: displayString('page.rootAdmin.eventVenue'), locked: lockOf(entries.venue) },
    location: { label: displayString('page.rootAdmin.eventLocation'), locked: lockOf(entries.location) },
  };
  const frame = {
    onClose,
    open: true,
    testId: 'root-admin-event-details-form',
    title: displayString('page.rootAdmin.eventDetailsEdit', { event: name }),
  };
  const takesNote = Object.values(entries).some(({ noteRequired }) => noteRequired);
  return takesNote ? (
    <FormDialog
      {...frame}
      fields={(field) => [
        field.text('name', details.name),
        field.text('venue', details.venue),
        field.text('location', details.location),
        field.longText('note', {
          label: displayString('page.rootAdmin.eventCorrectionNote'),
          helperText: displayString('page.rootAdmin.eventCorrectionNoteHelp'),
        }),
      ]}
      request={({ note, ...typed }) => ({ path: { eventId: event.id }, body: { ...changedDetails(event, typed), note } })}
      schema={correctionSchema}
      values={{ ...values, note: '' }}
      write={saveDetailsWrite}
    />
  ) : (
    <FormDialog
      {...frame}
      fields={(field) => [field.text('name', details.name), field.text('venue', details.venue), field.text('location', details.location)]}
      request={(typed) => ({ path: { eventId: event.id }, body: changedDetails(event, typed) })}
      schema={detailsSchema}
      values={values}
      write={saveDetailsWrite}
    />
  );
}
