import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  previewGamePicks,
  previewRosterPicks,
  type GamePickPreviewRequest,
  type RosterPickPreviewRequest,
} from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';

/** A trial tap's answer replaces the screen without a loading flash: the last screen stays until it lands. */
const PREVIEW_QUERY_DEFAULTS = { placeholderData: keepPreviousData, retry: false, staleTime: Infinity } as const;

/** A preview's answer, or the refusal it met. */
async function previewData<T>(call: Promise<{ data?: T; error?: unknown }>): Promise<T> {
  const response = await call;
  if (!response.data) {
    throwApiError(response.error, 'Pick preview response is missing data.');
  }
  return response.data;
}

/** A roster setup's pick screen with the commissioner's trial picks, as the server draws it. */
export function useRosterPickPreviewQuery(leagueId: string, request: RosterPickPreviewRequest) {
  return useQuery({
    ...PREVIEW_QUERY_DEFAULTS,
    queryKey: QueryKeys.pickPreviews.roster(leagueId, request),
    queryFn: () => previewData(previewRosterPicks({ path: { id: leagueId }, body: request })),
  });
}

/** A pick'em, bracket or survivor setup's pick screen with the commissioner's trial picks, as the server draws it. */
export function useGamePickPreviewQuery(leagueId: string, request: GamePickPreviewRequest) {
  return useQuery({
    ...PREVIEW_QUERY_DEFAULTS,
    queryKey: QueryKeys.pickPreviews.games(leagueId, request),
    queryFn: () => previewData(previewGamePicks({ path: { id: leagueId }, body: request })),
  });
}
