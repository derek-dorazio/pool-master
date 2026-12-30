import { useQuery, type QueryClient } from '@tanstack/react-query';
import { displayString } from '@poolmaster/contract/display-strings';
import {
  getSelectionStateOptions,
  getSelectionStateQueryKey,
  selectContestPickMutation,
  submitContestEntryMutation,
  unselectContestPickMutation,
  type SelectionPickResponse,
  type SelectionStateResponse,
} from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { apiSaveOnPress, apiWrite, useWrite, type FillRead, type MergeRead } from '@/lib/api-writes';
import { lineupRulesFor, mergePickChange } from './contest-entry-lineup';
import { contestEntryWriteReads } from './use-contest-entries';

/** Every entry's room in one contest: what a draw, a pick or a contest change makes stale. */
export function selectionStateReads(contestId: string) {
  return [readsOf(getSelectionStateQueryKey, { path: { contestId } })];
}

/** What the selection room read is asked with. */
function selectionStateAsked(contestId: string, entryId: string | null, sportEventId?: string) {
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

type PickRequest = { path: { contestId: string; entryId: string; sportEventParticipantId: string } };

/** One entry's rooms, on whichever event each was opened: what a pick on the entry is shown in. */
function roomsOfEntry({ contestId, entryId }: { contestId: string; entryId: string }) {
  return { path: { contestId }, query: { entryId } };
}

/**
 * The pick shown at once, before the API answers (#1259): a held row unselected, anyone else
 * selected, in each cached room of the entry that lists the row. A refusal puts each room back.
 */
async function showPickAtOnce(queryClient: QueryClient, { path }: PickRequest) {
  const rooms = { queryKey: readsOf(getSelectionStateQueryKey, roomsOfEntry(path)) };
  await queryClient.cancelQueries(rooms);
  const shown = queryClient.getQueriesData<SelectionStateResponse>(rooms);
  for (const [queryKey, room] of shown) {
    if (room !== undefined) {
      queryClient.setQueryData(queryKey, lineupRulesFor(room.contestType).applySelection(room, path.sportEventParticipantId, path.entryId));
    }
  }
  return () => {
    for (const [queryKey, room] of shown) queryClient.setQueryData(queryKey, room);
  };
}

/**
 * What a pick or an unpick in the selection room does, the same for both. The answer is only what
 * changed on the entry, which the contract says the room merges (`mergePickChange`), so the room
 * is not read again. The contest's entry reads change only when the pick sent a submitted entry
 * back to draft, which the answer says: a plain pick reads nothing. That is also the one pick
 * the member is told about in a toast; every other says Saved in the room.
 */
const pickChangeEffects = {
  before: showPickAtOnce,
  caches: (answer: SelectionPickResponse, request: PickRequest, _fill: FillRead, merge: MergeRead) => [
    merge(getSelectionStateOptions, roomsOfEntry(request.path), (room) => mergePickChange(room, answer)),
  ],
  invalidates: (answer: SelectionPickResponse) => (answer.returnedToDraft ? contestEntryWriteReads(answer.contestId) : []),
  toastWhen: (answer: SelectionPickResponse) => (answer.returnedToDraft
    ? { title: displayString('page.contests.picksBackInDraft'), description: displayString('page.contests.picksBackInDraftSubmitAgain') }
    : null),
};

const selectPickWrite = apiSaveOnPress(selectContestPickMutation, { ...pickChangeEffects, log: { feature: 'selection-room', action: 'room.pick.select' } });
const unselectPickWrite = apiSaveOnPress(unselectContestPickMutation, { ...pickChangeEffects, log: { feature: 'selection-room', action: 'room.pick.unselect' } });

/**
 * The entry's lineup submitted on one of its slots. The entry's rooms are read again beside the
 * contest's entry reads: the answer is one event's room, and the request does not say which of the
 * entry's cached rooms that is.
 */
const submitEntryWrite = apiWrite(submitContestEntryMutation, {
  log: { feature: 'selection-room', action: 'room.submit' },
  invalidates: (_answer, request) => [
    ...contestEntryWriteReads(request.path.contestId),
    readsOf(getSelectionStateQueryKey, roomsOfEntry(request.path)),
  ],
  saved: () => ({ title: displayString('page.contests.rosterSubmitted'), tone: 'success' }),
});

/** The selection room's writes for one entry: a pick or unpick on a press, and the submit. */
export function useSelectionRoomWrites(contestId: string, entryId: string) {
  const select = useWrite(selectPickWrite);
  const unselect = useWrite(unselectPickWrite);
  const submit = useWrite(submitEntryWrite);
  return {
    pick: {
      /** Selects the row, or unselects one the entry holds. A refusal shows by the lineup, from `error`. */
      change: (sportEventParticipantId: string, isSelected: boolean) => {
        select.reset();
        unselect.reset();
        const request = { path: { contestId, entryId, sportEventParticipantId } };
        return isSelected ? unselect.run(request) : select.run(request);
      },
      error: select.error ?? unselect.error,
      isPending: select.isPending || unselect.isPending,
      savedInPlace: [select.savedInPlace, unselect.savedInPlace] as const,
    },
    submit: {
      error: submit.error,
      isPending: submit.isPending,
      reset: submit.reset,
      /** Submits the lineup on the entry slot; answers whether it landed. */
      run: async (contestSeasonSlotId: string) => (await submit.run({ path: { contestId, entryId, contestSeasonSlotId } })).saved,
    },
  };
}
