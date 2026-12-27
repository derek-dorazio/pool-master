import type { EventBracketTeamDto, SportEventRoundMatchDto } from '@/lib/api';
import { teamOn } from '@/lib/match-sides';

/** A team as the bracket names it: "(1) Duke", or just the name when it has no seed. */
export function describeEntry(entry: EventBracketTeamDto): string {
  return entry.seedNumber === null ? entry.name : `(${entry.seedNumber}) ${entry.name}`;
}

/** The team on one side of a match, if one is named there. */
export function sideEntry(
  match: Pick<SportEventRoundMatchDto, 'sides'>,
  sideNumber: number,
  teamById: ReadonlyMap<string, EventBracketTeamDto>,
): EventBracketTeamDto | undefined {
  const sportEventParticipantId = teamOn(match, sideNumber);
  return sportEventParticipantId === null ? undefined : teamById.get(sportEventParticipantId);
}
