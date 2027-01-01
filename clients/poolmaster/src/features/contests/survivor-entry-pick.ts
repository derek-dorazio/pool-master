import { teamLabel, teamNamesByFieldRow } from '@/lib/game-names';
import { useQuery } from '@tanstack/react-query';
import type { ContestDetailDto } from '@/lib/api';
import type { ContestCoveredSlot } from './contest-events';
import { isSurvivorWeek, shownSeasonWeek, survivorPickTeam } from './pick-em-week';
import { eventFieldTeamsQueryOptions } from './use-event-games';
import { gamePicksQueryOptions } from './use-game-picks';

/**
 * The viewer's own survivor entry's pick for the week the entry list shows (#1757): "Week 1:
 * PHI", by the week the pick is for and the team's code where it has one; null with no pick yet,
 * or for any other contest. Read only when `enabled`, so another team's entry reads nothing, and
 * a pick'em or bracket entry's week, which the pick screen may have cached, names no team.
 */
export function useSurvivorEntryPick(
  contest: Pick<ContestDetailDto, 'id' | 'status'>,
  entryId: string,
  /** The week the list shows: its covered slot (18.A0), its entry slot and its event. */
  slot: Pick<ContestCoveredSlot, 'entrySlotId' | 'sportEventId'> | null,
  enabled: boolean,
): string | null {
  const reads = enabled && slot !== null && slot.sportEventId !== null;
  const picksQuery = useQuery({ ...gamePicksQueryOptions(contest, entryId, slot?.entrySlotId ?? ''), enabled: reads });
  const teamsQuery = useQuery({ ...eventFieldTeamsQueryOptions(slot?.sportEventId ?? ''), enabled: reads });
  const picks = picksQuery.data;
  if (!reads || !picks || !isSurvivorWeek(picks)) {
    return null;
  }
  const team = survivorPickTeam(picks);
  if (!team) {
    return null;
  }
  const name = (teamsQuery.data ? teamNamesByFieldRow(teamsQuery.data, teamLabel) : undefined)?.get(team.sportEventParticipantId) ?? team.name;
  // The week goes by the name the API gives it (#2634): a contest from Week 5 starts at "Week 5".
  const week = shownSeasonWeek(picks);
  return week === null ? name : `${week.name}: ${name}`;
}
