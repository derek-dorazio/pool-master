/**
 * The declared moves of the statuses a provider's feed or a root admin sets (#3160): a player's
 * status on the league's roster, a field row's place in its event, a side's result in a FIELD
 * Game and a standing's live state. Each is the feed's or the admin's word, written as it comes,
 * so any status may follow any other. Each has one writer in the core-api adapters, named on its
 * table.
 */
import { GameSideStatus, ParticipantPickRefusal, ParticipantStandingStatus, ParticipantStatus, SportEventParticipantStatus } from '@poolmaster/contract';
import type { StatusMoves } from './status-moves';

/** A league's player or team on its roster. Written by `prisma-sport-league-participant-repository.ts`. */
export const PARTICIPANT_STATUS_MOVES = {
  [ParticipantStatus.ACTIVE]: [ParticipantStatus.INACTIVE, ParticipantStatus.RETIRED, ParticipantStatus.SUSPENDED],
  [ParticipantStatus.INACTIVE]: [ParticipantStatus.ACTIVE, ParticipantStatus.RETIRED, ParticipantStatus.SUSPENDED],
  [ParticipantStatus.RETIRED]: [ParticipantStatus.ACTIVE, ParticipantStatus.INACTIVE, ParticipantStatus.SUSPENDED],
  [ParticipantStatus.SUSPENDED]: [ParticipantStatus.ACTIVE, ParticipantStatus.INACTIVE, ParticipantStatus.RETIRED],
} as const satisfies StatusMoves<ParticipantStatus>;

/** A field row's place in its event. Written by `sport-event-participant-status.ts`. */
export const SPORT_EVENT_PARTICIPANT_STATUS_MOVES = {
  [SportEventParticipantStatus.ACTIVE]: [SportEventParticipantStatus.WITHDRAWN, SportEventParticipantStatus.ELIMINATED, SportEventParticipantStatus.DISQUALIFIED],
  [SportEventParticipantStatus.WITHDRAWN]: [SportEventParticipantStatus.ACTIVE, SportEventParticipantStatus.ELIMINATED, SportEventParticipantStatus.DISQUALIFIED],
  [SportEventParticipantStatus.ELIMINATED]: [SportEventParticipantStatus.ACTIVE, SportEventParticipantStatus.WITHDRAWN, SportEventParticipantStatus.DISQUALIFIED],
  [SportEventParticipantStatus.DISQUALIFIED]: [SportEventParticipantStatus.ACTIVE, SportEventParticipantStatus.WITHDRAWN, SportEventParticipantStatus.ELIMINATED],
} as const satisfies StatusMoves<SportEventParticipantStatus>;

/**
 * A field row's unstated status (#3510): what a row is created with and holds while no feed and no
 * root admin has said otherwise. Row creation writes it, and a removed status correction on a field
 * whose feed states no status writes it back (rules/domain-model-conventions-rules.md §17 *A fed
 * value and an admin's override*): the one name both read.
 */
export const SPORT_EVENT_PARTICIPANT_UNSTATED_STATUS: SportEventParticipantStatus = SportEventParticipantStatus.ACTIVE;

/**
 * The status a field row is in its event's field by (#3708): a row that is ACTIVE still competes;
 * WITHDRAWN, ELIMINATED or DISQUALIFIED is out. An out row keeps the tier and price it held when it
 * left (picks on it were bought at them), but it is no golfer of a tier: picks are not offered on
 * it, a tier's size and the release check count only rows in the field, and no hand placement
 * moves it. Adapters that count in SQL filter by this status.
 */
export const IN_FIELD_STATUS = SportEventParticipantStatus.ACTIVE;

/** Whether the field row is in its event's field (`IN_FIELD_STATUS`): the one question every reader asks, never a comparison of its own. */
export function isInField(row: { status: SportEventParticipantStatus }): boolean {
  return row.status === IN_FIELD_STATUS;
}

/** Why a field row in each status cannot be picked; null for the status it is in the field by. */
const PICK_REFUSAL_BY_STATUS: Readonly<Record<SportEventParticipantStatus, ParticipantPickRefusal | null>> = {
  [IN_FIELD_STATUS]: null,
  [SportEventParticipantStatus.WITHDRAWN]: ParticipantPickRefusal.WITHDRAWN,
  [SportEventParticipantStatus.ELIMINATED]: ParticipantPickRefusal.ELIMINATED,
  [SportEventParticipantStatus.DISQUALIFIED]: ParticipantPickRefusal.DISQUALIFIED,
};

/**
 * Why the participant of a field row cannot be added to an entry's picks now, or null when nothing
 * about the participant stops it (#4404): the selection room answers it on each row the entry does
 * not hold, and a pick is refused by it. `needsPrice` is whether the contest picks under a salary
 * cap. A reason about the entry or the slot (a full roster, picks that have closed) is not here.
 */
export function participantPickRefusal(
  row: { status: SportEventParticipantStatus; price?: number | null },
  { needsPrice }: { needsPrice: boolean },
): ParticipantPickRefusal | null {
  return PICK_REFUSAL_BY_STATUS[row.status] ?? (needsPrice && row.price == null ? ParticipantPickRefusal.NO_PRICE : null);
}

/** How one side's part in a FIELD Game ended. Written by `match-status.ts`, with its Game. */
export const GAME_SIDE_STATUS_MOVES = {
  [GameSideStatus.FINISHED]: [GameSideStatus.DID_NOT_FINISH, GameSideStatus.DISQUALIFIED, GameSideStatus.DID_NOT_START],
  [GameSideStatus.DID_NOT_FINISH]: [GameSideStatus.FINISHED, GameSideStatus.DISQUALIFIED, GameSideStatus.DID_NOT_START],
  [GameSideStatus.DISQUALIFIED]: [GameSideStatus.FINISHED, GameSideStatus.DID_NOT_FINISH, GameSideStatus.DID_NOT_START],
  [GameSideStatus.DID_NOT_START]: [GameSideStatus.FINISHED, GameSideStatus.DID_NOT_FINISH, GameSideStatus.DISQUALIFIED],
} as const satisfies StatusMoves<GameSideStatus>;

/** A participant's live state within one event. Rewritten whole by `prisma-standing-rewrite.ts`. */
export const PARTICIPANT_STANDING_STATUS_MOVES = {
  [ParticipantStandingStatus.ACTIVE]: [ParticipantStandingStatus.IN_PROGRESS, ParticipantStandingStatus.COMPLETE, ParticipantStandingStatus.WITHDRAWN, ParticipantStandingStatus.ELIMINATED],
  [ParticipantStandingStatus.IN_PROGRESS]: [ParticipantStandingStatus.ACTIVE, ParticipantStandingStatus.COMPLETE, ParticipantStandingStatus.WITHDRAWN, ParticipantStandingStatus.ELIMINATED],
  [ParticipantStandingStatus.COMPLETE]: [ParticipantStandingStatus.ACTIVE, ParticipantStandingStatus.IN_PROGRESS, ParticipantStandingStatus.WITHDRAWN, ParticipantStandingStatus.ELIMINATED],
  [ParticipantStandingStatus.WITHDRAWN]: [ParticipantStandingStatus.ACTIVE, ParticipantStandingStatus.IN_PROGRESS, ParticipantStandingStatus.COMPLETE, ParticipantStandingStatus.ELIMINATED],
  [ParticipantStandingStatus.ELIMINATED]: [ParticipantStandingStatus.ACTIVE, ParticipantStandingStatus.IN_PROGRESS, ParticipantStandingStatus.COMPLETE, ParticipantStandingStatus.WITHDRAWN],
} as const satisfies StatusMoves<ParticipantStandingStatus>;
