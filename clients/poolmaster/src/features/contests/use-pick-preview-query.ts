import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  previewGamePicks,
  previewRosterPicks,
  type GamePickPreviewRequest,
  type RosterPickPreviewRequest,
} from '@/lib/api';
import { QueryKeys } from '@/lib/query-keys';

/** A trial tap's answer replaces the screen without a loading flash: the last screen stays until it lands. */
const PREVIEW_QUERY_DEFAULTS = { placeholderData: keepPreviousData, retry: false, staleTime: Infinity } as const;

/** A roster setup's pick screen with the commissioner's trial picks, as the server draws it. */
export function useRosterPickPreviewQuery(leagueId: string, request: RosterPickPreviewRequest) {
  return useQuery({
    ...PREVIEW_QUERY_DEFAULTS,
    queryKey: QueryKeys.pickPreviews.roster(leagueId, request),
    queryFn: async () => (await previewRosterPicks({ path: { id: leagueId }, body: request })).data,
  });
}

/** A pick'em, bracket or survivor setup's pick screen with the commissioner's trial picks, as the server draws it. */
export function useGamePickPreviewQuery(leagueId: string, request: GamePickPreviewRequest) {
  return useQuery({
    ...PREVIEW_QUERY_DEFAULTS,
    queryKey: QueryKeys.pickPreviews.games(leagueId, request),
    queryFn: async () => (await previewGamePicks({ path: { id: leagueId }, body: request })).data,
  });
}
