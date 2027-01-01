import { formText } from '@/features/shared/ui';
import type { SportEventParticipantDto, UpdateSportEventParticipantsRequest } from '@/lib/api';

// #236: a field row is the shared SportEventParticipant.
export type EventFieldEntry = SportEventParticipantDto;
export type EventFieldPatch = UpdateSportEventParticipantsRequest['participants'][number];

/** The values the field participant dialog edits. Odds are never edited: they come only from the feed. */
export type EventFieldNumericKey = 'ranking' | 'seedNumber';

/** Rank and seed are stored as 32-bit integers, so the server refuses anything larger. */
const MAX_INT32 = 2147483647;

function isPositiveInt(raw: string): boolean {
  return /^\d+$/.test(formText().parse(raw)) && Number(raw) > 0 && Number(raw) <= MAX_INT32;
}

/** Whether a typed value can be stored in that column. Blank is checked by the caller: it clears. */
export const EVENT_FIELD_NUMERIC_VALIDATORS: Record<EventFieldNumericKey, (raw: string) => boolean> = {
  ranking: isPositiveInt,
  seedNumber: isPositiveInt,
};
