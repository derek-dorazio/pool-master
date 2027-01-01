import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { refetchFailed } from '@/features/shared/ui';
import { listEventSquaresGamesOptions, type SportEventDto } from '@/lib/api';
import { readWhenKnown } from '@/lib/api-reads';
import { teamNamesByFieldRow } from '@/lib/game-names';
import { eventFieldTeamsQueryOptions } from './use-event-games';


/**
 * The Games a squares contest can be played on, for the chosen event (#711, #2050): the API's
 * choices and its default, with the field's team names. Reads nothing until an event is chosen.
 */
export function useSquaresGameChoices(event: SportEventDto | null) {
  const eventId = event?.id ?? '';
  // The Games of the event a squares contest can be played on, as the API decides them (#2050).
  const choicesQuery = useQuery({
    ...readWhenKnown(listEventSquaresGamesOptions, eventId === '' ? null : { path: { eventId } }),
    retry: false,
  });
  const teamsQuery = useQuery(eventFieldTeamsQueryOptions(eventId));
  const namesById = useMemo(() => (teamsQuery.data ? teamNamesByFieldRow(teamsQuery.data, (team) => team.name) : new Map<string, string>()), [teamsQuery.data]);
  return {
    games: choicesQuery.data?.games ?? [],
    defaultGameId: choicesQuery.data?.defaultSportEventRoundMatchGameId ?? null,
    namesById,
    isLoading: choicesQuery.isLoading || teamsQuery.isLoading,
    isError: choicesQuery.isError || teamsQuery.isError,
    /** Reads again whichever of the two failed. */
    retry: refetchFailed(choicesQuery, teamsQuery),
  };
}
