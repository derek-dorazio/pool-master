import { displayString } from '@poolmaster/shared/display-strings';
import { useQuery } from '@tanstack/react-query';
import type { ContestDto } from '@/lib/api';
import type { ContestCoveredSlot } from './contest-events';
import { teamNamesOf } from './pick-em-board';
import { isSurvivorWeek, shownSeasonWeek, survivorPickTeam } from './pick-em-week';
import { eventFieldQueryOptions } from './use-event-games';
import { gamePicksQueryOptions } from './use-game-picks';

/**
 * The viewer's own survivor entry's pick for the week the entry list shows (#1757): "Week 1:
 * PHI", by the week the pick is for and the team's code where it has one; null with no pick yet,
 * or for any other contest. Read only when `enabled`, so another team's entry reads nothing, and
 * a pick'em or bracket entry's week, which the pick screen may have cached, names no team.
 */
export function useSurvivorEntryPick(
  contest: Pick<ContestDto, 'id' | 'status'>,
  entryId: string,
  /** The week the list shows: its covered slot (18.A0), its entry slot and its event. */
  slot: Pick<ContestCoveredSlot, 'entrySlotId' | 'sportEventId'> | null,
  enabled: boolean,
): string | null {
  const reads = enabled && slot !== null && slot.sportEventId !== null;
  const picksQuery = useQuery({ ...gamePicksQueryOptions(contest, entryId, slot?.entrySlotId ?? ''), enabled: reads });
  const namesQuery = useQuery({ ...eventFieldQueryOptions(slot?.sportEventId ?? ''), select: teamNamesOf, enabled: reads });
  const picks = picksQuery.data;
  if (!reads || !picks || !isSurvivorWeek(picks)) {
    return null;
  }
  const team = survivorPickTeam(picks);
  if (!team) {
    return null;
  }
  const name = namesQuery.data?.get(team.sportEventParticipantId) ?? team.name;
  const weekNumber = shownSeasonWeek(picks)?.weekNumber;
  return weekNumber === undefined ? name : `${displayString('word.weekNumber', { n: weekNumber })}: ${name}`;
}
