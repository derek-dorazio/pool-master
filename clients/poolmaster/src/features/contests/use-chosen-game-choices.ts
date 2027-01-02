import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { refetchFailed } from '@/features/shared/ui';
import { getChosenGameChoicesOptions } from '@/lib/api';
import { readWhenKnown } from '@/lib/api-reads';
import { teamNamesByFieldRow } from '@/lib/game-names';
import { eventFieldTeamsQueryOptions } from './use-event-games';

/**
 * The Games a contest of the chosen preset can be played on, for a league and event (#2050, #4655):
 * the API's choices, which of them the league already uses, its default and why none is left, with
 * the field's team names. Reads nothing until asked with a league, event and preset (null until then).
 */
export function useChosenGameChoices(asked: { leagueId: string; sportEventId: string; templateId: string } | null) {
  const choicesQuery = useQuery({
    ...readWhenKnown(getChosenGameChoicesOptions, asked === null ? null : { path: { id: asked.leagueId }, query: { sportEventId: asked.sportEventId, templateId: asked.templateId } }),
    retry: false,
  });
  const teamsQuery = useQuery(eventFieldTeamsQueryOptions(asked?.sportEventId ?? ''));
  const namesById = useMemo(() => (teamsQuery.data ? teamNamesByFieldRow(teamsQuery.data, (team) => team.name) : new Map<string, string>()), [teamsQuery.data]);
  return {
    games: choicesQuery.data?.games ?? [],
    defaultGameId: choicesQuery.data?.defaultSportEventRoundMatchGameId ?? null,
    /** Why no game can be chosen, as the API says; null while one can. */
    setUpRefusal: choicesQuery.data?.setUpRefusal ?? null,
    namesById,
    isLoading: choicesQuery.isLoading || teamsQuery.isLoading,
    isError: choicesQuery.isError || teamsQuery.isError,
    /** Reads again whichever of the two failed. */
    retry: refetchFailed(choicesQuery, teamsQuery),
  };
}
