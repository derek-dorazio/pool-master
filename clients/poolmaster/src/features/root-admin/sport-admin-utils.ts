import type { SportLeagueParticipantDto } from '@/lib/api';
import type { AssertTrue } from '@poolmaster/contract';

// --- Player status (Participant.status) ---

export type ManagedParticipantStatus = SportLeagueParticipantDto['status'];

export const PARTICIPANT_STATUSES = [
  'ACTIVE',
  'INACTIVE',
  'RETIRED',
  'SUSPENDED',
] as const satisfies readonly ManagedParticipantStatus[];

// Compile-time exhaustiveness: a new value in the generated status union that is
// not listed here (or vice versa) breaks typecheck.
type _ParticipantStatusExhaustive =
  Exclude<ManagedParticipantStatus, (typeof PARTICIPANT_STATUSES)[number]> extends never
    ? (typeof PARTICIPANT_STATUSES)[number] extends ManagedParticipantStatus
      ? true
      : ['unknown golf player status listed', (typeof PARTICIPANT_STATUSES)[number]]
    : ['golf player status missing from PARTICIPANT_STATUSES', ManagedParticipantStatus];
export type ParticipantStatusesMatchEnum = AssertTrue<_ParticipantStatusExhaustive>;
