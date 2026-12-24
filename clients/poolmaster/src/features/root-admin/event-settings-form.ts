import { formText } from '@/features/shared/ui/form-text';
import { eventNameLabel } from '@poolmaster/contract/display-strings';
import { z } from 'zod';
import { EventNameSetBy } from '@poolmaster/contract';
import { zUpdateSportEventRequest } from '@poolmaster/contract/sdk/schemas';
import type { SportEventDto, UpdateSportEventRequest } from '@/lib/api';
import { requestMaxLength } from '@/features/shared/ui/request-bounds';

const NOTE_MAX = requestMaxLength(zUpdateSportEventRequest.shape.note.unwrap());

/** The details form's checks. An event's rounds are its slots' and its feed's (#2008), so the form has none. */
export const settingsSchema = z.object({
  name: formText().min(1, 'Name is required'),
  venue: formText(),
  location: formText(),
  note: formText().max(NOTE_MAX),
});

export type SettingsValues = z.infer<typeof settingsSchema>;

export function valuesOf(event: SportEventDto): SettingsValues {
  return {
    name: eventNameLabel(event),
    venue: event.venue ?? '',
    location: event.location ?? '',
    note: '',
  };
}

/** The event as the form reads it: whether it is a test event, and who the API says sets its name. */
type SettingsEvent = Pick<SportEventDto, 'isTestData' | 'nameSetBy'>;

/**
 * Whether the form edits the event's name: a test event's, which its admin named, or one the
 * feed sets, which a root admin may correct (#3285). A name its competition or slot gives is
 * changed there.
 */
export function editsEventName(event: SettingsEvent): boolean {
  return event.isTestData || event.nameSetBy === EventNameSetBy.FEED;
}

/**
 * Whether the save corrects what the feed writes (#3285, #3710): a changed name, venue or location
 * of an event its league's sync keeps. The API holds it as a root admin's correction, which needs a note saying why.
 */
export function settingsSaveCorrects(event: SettingsEvent, current: SettingsValues, values: SettingsValues): boolean {
  return !event.isTestData && (fieldChanged(values, current, 'name') || fieldChanged(values, current, 'venue') || fieldChanged(values, current, 'location'));
}

/** Whether the form's field differs from what it opened with. */
function fieldChanged(values: SettingsValues, current: SettingsValues, key: keyof SettingsValues): boolean {
  return values[key] !== current[key];
}

/**
 * Whether the values can be saved: a synced event's venue or location is never cleared here (its
 * override is removed on Findings instead), and a correction carries its note.
 */
export function settingsSavable(event: SettingsEvent, current: SettingsValues, values: SettingsValues): boolean {
  if (!event.isTestData && values.venue === '' && current.venue !== '') return false;
  if (!event.isTestData && values.location === '' && current.location !== '') return false;
  return !settingsSaveCorrects(event, current, values) || values.note.trim() !== '';
}

/**
 * The details as an update, changed values only. An event's dates are its slots' (#2004), so the
 * form has none. A synced event's name (where its feed sets it), venue and location are sent as a
 * root admin's correction, with the note (#3285, #3710).
 */
export function settingsRequestBody(values: SettingsValues, current: SettingsValues, event: SettingsEvent): UpdateSportEventRequest {
  const changed = (key: keyof SettingsValues) => fieldChanged(values, current, key);
  return {
    ...(editsEventName(event) && changed('name') && { name: values.name }),
    // A blank field clears a test event's value (null), rather than storing an empty string.
    ...(changed('venue') && { venue: values.venue === '' ? null : values.venue }),
    ...(changed('location') && { location: values.location === '' ? null : values.location }),
    ...(settingsSaveCorrects(event, current, values) && { note: values.note }),
  };
}
