import { ParticipantAddedBy } from '@poolmaster/shared/domain';
import { UpdateParticipantRequestSchema } from '@poolmaster/shared/dto';
import { z } from 'zod';
import type { SportLeagueParticipantOverviewDto, UpdateParticipantData } from '@/lib/api';
import { requestMaxLength } from '@/features/shared/ui/request-bounds';

const NAME_MAX = requestMaxLength(UpdateParticipantRequestSchema.shape.name.unwrap());
const SHORT_NAME_MAX = requestMaxLength(UpdateParticipantRequestSchema.shape.shortName.unwrap());
const NATIONALITY_MAX = requestMaxLength(UpdateParticipantRequestSchema.shape.nationality.unwrap());

/** What the participant dialog's form accepts. Its bounds are the participant write's own. */
export const participantSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(NAME_MAX),
  shortName: z.string().trim().max(SHORT_NAME_MAX),
  nationality: z.string().trim().max(NATIONALITY_MAX, `Use a country code of up to ${String(NATIONALITY_MAX)} letters`),
  ranking: z.string().trim().refine((value) => value === '' || /^\d+$/.test(value), 'Enter a whole number, or leave it empty for unranked'),
});

export type ParticipantValues = z.infer<typeof participantSchema>;

/** The dialog's form values for a participant as it is now. */
export function participantValuesOf(participant: SportLeagueParticipantOverviewDto): ParticipantValues {
  return {
    name: participant.name,
    shortName: participant.shortName ?? '',
    nationality: participant.nationality ?? '',
    ranking: participant.ranking === null ? '' : String(participant.ranking),
  };
}

/**
 * The fields a root admin may change: what the feed does not send (short name, country, rank),
 * and on a participant added by hand its name too, since no sync keeps it. A player's team and
 * position are their roster row's, which the roster sync writes.
 */
export function editableParticipantFields(participant: Pick<SportLeagueParticipantOverviewDto, 'addedBy'>): (keyof ParticipantValues)[] {
  const always: (keyof ParticipantValues)[] = ['shortName', 'nationality', 'ranking'];
  return participant.addedBy === ParticipantAddedBy.ADMIN ? ['name', ...always] : always;
}

/** Only the changed fields, so a save never overwrites what a sync wrote since the dialog opened. */
export function participantUpdateBody(current: ParticipantValues, values: ParticipantValues): UpdateParticipantData['body'] {
  const changed = (key: keyof ParticipantValues) => values[key] !== current[key];
  return {
    ...(changed('name') && { name: values.name }),
    ...(changed('shortName') && { shortName: values.shortName }),
    ...(changed('nationality') && { nationality: values.nationality }),
    ...(changed('ranking') && { ranking: values.ranking === '' ? null : Number(values.ranking) }),
  };
}
