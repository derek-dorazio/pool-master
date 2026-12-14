import { useQuery } from '@tanstack/react-query';
import { getSelectionState, type SelectionStateResponse } from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';

/**
 * The contest's selection room: the one read of it (#3136). With an entry, that entry's room on
 * `sportEventId`, or on the contest's current event when none is named; with no entry, the room as
 * anyone in the league sees it (what the draw reads). No contest reads nothing.
 */
export function useSelectionStateQuery(contestId: string, entryId: string | null, sportEventId?: string) {
  return useQuery({
    queryKey: QueryKeys.selectionStates.detail(contestId, entryId, sportEventId),
    queryFn: async (): Promise<SelectionStateResponse> => {
      const response = await getSelectionState({
        path: { contestId },
        ...(entryId === null ? {} : { query: sportEventId === undefined ? { entryId } : { entryId, sportEventId } }),
      });
      if (!response.data) {
        throwApiError(response.error, 'Selection state response is missing data.');
      }
      return response.data;
    },
    enabled: Boolean(contestId) && entryId !== '',
    retry: false,
  });
}
