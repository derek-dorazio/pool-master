/**
 * Which of a participant's own facts a board shows (#3910): a write that changes one of them says
 * PARTICIPANT_NAMES_CHANGED with its write, so every board showing the participant is computed
 * again. Said here once, for every writer of a participant's facts. Its ranking and status are left
 * out: a ranking sync would otherwise move every event the participant was ever in.
 */
import type { FedParticipantChange, ParticipantFactValues } from '@poolmaster/shared/db';
import { DomainEventType, type ParticipantNamesChanged } from '../domain-events/domain-event';

/** The values any writer of a participant's own facts changes: a root admin's entry, the feed's write, a short name edit. */
type ParticipantWriteValues = ParticipantFactValues & FedParticipantChange & { shortName?: string | null };

/**
 * Whether a board shows each fact a participant write can change. Every key of the writes must be
 * answered here, so a fact a writer gains does not compile until it is said whether boards show it.
 */
const SHOWN_ON_BOARDS: { readonly [Fact in keyof Required<ParticipantWriteValues>]: boolean } = {
  name: true,
  firstName: true,
  lastName: true,
  shortName: true,
  abbreviation: true,
  nationality: true,
  status: false,
};

/** Whether a write's changed values hold a fact a board shows. */
function changesFactBoardsShow(values: ParticipantWriteValues): boolean {
  return Object.entries(SHOWN_ON_BOARDS).some(([fact, shown]) => shown && fact in values);
}

/**
 * The event a write of these participants' changed values says, or null when none of them changed
 * a fact a board shows. Each `values` holds only what the write changes.
 */
export function participantNamesChangedOf(changes: ReadonlyArray<{ participantId: string; values: ParticipantWriteValues }>): ParticipantNamesChanged | null {
  const participantIds = [...new Set(changes.filter(({ values }) => changesFactBoardsShow(values)).map(({ participantId }) => participantId))];
  return participantIds.length === 0 ? null : { type: DomainEventType.PARTICIPANT_NAMES_CHANGED, participantIds };
}
