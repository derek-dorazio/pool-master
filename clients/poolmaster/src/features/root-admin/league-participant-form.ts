import { formText } from '@/features/shared/ui/form-text';
import { zUpdateParticipantRequest } from '@poolmaster/contract/sdk/schemas';
import { ParticipantAddedBy } from '@poolmaster/contract';
import { z } from 'zod';
import type { SportLeagueParticipantOverviewDto, UpdateParticipantData } from '@/lib/api';
import { requestMaxLength } from '@/features/shared/ui/request-bounds';

const NAME_MAX = requestMaxLength(zUpdateParticipantRequest.shape.name.unwrap());
const SHORT_NAME_MAX = requestMaxLength(zUpdateParticipantRequest.shape.shortName.unwrap());
const NATIONALITY_MAX = requestMaxLength(zUpdateParticipantRequest.shape.nationality.unwrap());
const NOTE_MAX = requestMaxLength(zUpdateParticipantRequest.shape.note.unwrap());

/** What the participant dialog's form accepts. Its bounds are the participant write's own. */
export const participantSchema = z.object({
  name: formText().min(1, 'Name is required').max(NAME_MAX),
  shortName: formText().max(SHORT_NAME_MAX),
  nationality: formText().max(NATIONALITY_MAX, `Use a country code of up to ${String(NATIONALITY_MAX)} letters`),
  ranking: formText().refine((value) => value === '' || /^\d+$/.test(value), 'Enter a whole number, or leave it empty for unranked'),
  note: formText().max(NOTE_MAX),
});

export type ParticipantValues = z.infer<typeof participantSchema>;

/** The dialog's form values for a participant as it is now. */
export function participantValuesOf(participant: SportLeagueParticipantOverviewDto): ParticipantValues {
  return {
    name: participant.name,
    shortName: participant.shortName ?? '',
    nationality: participant.nationality ?? '',
    ranking: participant.ranking === null ? '' : String(participant.ranking),
    note: '',
  };
}

/** The dialog's fields that are a participant's own facts, which a feed writes. */
const FED_FACT_FIELDS = ['name', 'nationality'] as const;

/**
 * Whether the save corrects what a feed writes: a changed name or country of a participant the
 * API says a feed added (`addedBy`). The API holds it as a root admin's correction, which needs a
 * note saying why; a participant added by hand is written as it is, with no note.
 */
export function participantSaveCorrects(participant: Pick<SportLeagueParticipantOverviewDto, 'addedBy'>, current: ParticipantValues, values: ParticipantValues): boolean {
  return participant.addedBy === ParticipantAddedBy.FEED && FED_FACT_FIELDS.some((key) => values[key] !== current[key]);
}

/** A field of the participant itself, as the dialog edits it: everything but the note. */
export type ParticipantField = Exclude<keyof ParticipantValues, 'note'>;

/**
 * The fields a root admin may change: short name, country (a correction of the feed's, with a
 * note) and rank, and on a participant added by hand its name too. A player's team and position
 * are their roster row's, which the roster sync writes.
 */
export function editableParticipantFields(participant: Pick<SportLeagueParticipantOverviewDto, 'addedBy'>): ParticipantField[] {
  const always: ParticipantField[] = ['shortName', 'nationality', 'ranking'];
  return participant.addedBy === ParticipantAddedBy.ADMIN ? ['name', ...always] : always;
}

/** Only the changed fields, so a save never overwrites what a sync wrote since the dialog opened, with the note for a correction. */
export function participantUpdateBody(participant: Pick<SportLeagueParticipantOverviewDto, 'addedBy'>, current: ParticipantValues, values: ParticipantValues): UpdateParticipantData['body'] {
  const changed = (key: keyof ParticipantValues) => values[key] !== current[key];
  return {
    ...(participantSaveCorrects(participant, current, values) && { note: values.note }),
    ...(changed('name') && { name: values.name }),
    ...(changed('shortName') && { shortName: values.shortName }),
    ...(changed('nationality') && { nationality: values.nationality }),
    ...(changed('ranking') && { ranking: values.ranking === '' ? null : Number(values.ranking) }),
  };
}
