import { useQuery } from '@tanstack/react-query';
import { getSelectionStateOptions, getSelectionStateQueryKey } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';

/** Every entry's room in one contest: what a draw, a pick or a contest change makes stale. */
export function selectionStateReads(contestId: string) {
  return [readsOf(getSelectionStateQueryKey, { path: { contestId } })];
}

/** What the selection room read is asked with: the hook's options, and the key a write to the room updates. */
export function selectionStateAsked(contestId: string, entryId: string | null, sportEventId?: string) {
  return {
    path: { contestId },
    ...(entryId === null ? {} : { query: sportEventId === undefined ? { entryId } : { entryId, sportEventId } }),
  };
}

/**
 * The contest's selection room: the one read of it (#3136). With an entry, that entry's room on
 * `sportEventId`, or on the contest's current event when none is named; with no entry, the room as
 * anyone in the league sees it (what the draw reads). No contest reads nothing.
 */
export function useSelectionStateQuery(contestId: string, entryId: string | null, sportEventId?: string) {
  return useQuery({
    ...getSelectionStateOptions(selectionStateAsked(contestId, entryId, sportEventId)),
    enabled: Boolean(contestId) && entryId !== '',
    retry: false,
  });
}
