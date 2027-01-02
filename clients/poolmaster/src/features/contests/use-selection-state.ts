import { useQuery } from '@tanstack/react-query';
import { displayString } from '@poolmaster/contract/display-strings';
import {
  getSelectionStateOptions,
  getSelectionStateQueryKey,
  selectContestPickMutation,
  submitContestEntryMutation,
  unselectContestPickMutation,
  updateContestEntryMutation,
  type SelectionPickResponse,
} from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { apiSaveOnPress, apiWrite, writesThatWait } from '@/lib/api-writes';
import type { PickAction } from '@/features/shared/ui';
import { mergePickChange } from './contest-entry-lineup';
import { leaderboardReads } from './use-contest-leaderboard';
import { contestEntryWriteReads } from './use-contest-entries';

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
export function selectionStateQueryOptions(contestId: string, entryId: string | null, sportEventId?: string) {
  return {
    ...getSelectionStateOptions(selectionStateAsked(contestId, entryId, sportEventId)),
    enabled: Boolean(contestId) && entryId !== '',
    retry: false,
  } as const;
}

/** The selection room, for a reader that is not a page's frame. */
export function useSelectionStateQuery(contestId: string, entryId: string | null, sportEventId?: string) {
  return useQuery(selectionStateQueryOptions(contestId, entryId, sportEventId));
}

export type RoomPickRequest = { path: { contestId: string; entryId: string; sportEventParticipantId: string } };

/** One entry's rooms, on whichever event each was opened: what a pick on the entry is shown in. */
function roomsOfEntry({ contestId, entryId }: { contestId: string; entryId: string }) {
  return { path: { contestId }, query: { entryId } };
}

/**
 * What a pick or an unpick in the selection room does, the same for both. The answer is only what
 * changed on the entry, which the contract says the room merges (`mergePickChange`), so the room
 * is not read again: a full tier's swap shows when the answer lands, and the web guesses nothing.
 * The contest's entry reads change only when the pick sent a submitted entry back to draft, which
 * the answer says. That is also the one pick the member is told about in a toast; every other
 * says "Saved" beside the picks. A refused pick reads the entry's rooms again, since what they
 * show may then not be the server's.
 */
const roomPickEffects = {
  caches: (...[answer, request, , merge]: Parameters<Parameters<typeof apiSaveOnPress<SelectionPickResponse, RoomPickRequest>>[1]['caches']>) => [
    merge(getSelectionStateOptions, roomsOfEntry(request.path), (room) => mergePickChange(room, answer)),
  ],
  invalidates: (answer: SelectionPickResponse) => (answer.returnedToDraft ? contestEntryWriteReads(answer.contestId) : []),
  rereadsWhenRefused: (request: RoomPickRequest) => [readsOf(getSelectionStateQueryKey, roomsOfEntry(request.path))],
  toastWhen: (answer: SelectionPickResponse) => (answer.returnedToDraft
    ? { title: displayString('page.contests.picksBackInDraft'), description: displayString('page.contests.picksBackInDraftSubmitAgain') }
    : null),
};

export const selectRoomPickWrite = apiSaveOnPress(selectContestPickMutation, { ...roomPickEffects, log: { feature: 'selection-room', action: 'room.pick.select' } });
const unselectRoomPickWrite = apiSaveOnPress(unselectContestPickMutation, { ...roomPickEffects, log: { feature: 'selection-room', action: 'room.pick.unselect' } });

/**
 * The submit of a lineup's picks on one event, with the entry's name and tiebreaker that changed
 * (#4313). Its answer is the entry's room on that event, which replaces the room as shown. It
 * changes the contest's entries and counts, the viewer's entries and the leaderboards that show a
 * submitted entry.
 */
export const submitLineupWrite = apiWrite(submitContestEntryMutation, {
  log: { feature: 'selection-room', action: 'room.submit' },
  caches: (answer, request, _fill, merge) => [
    merge(getSelectionStateOptions, roomsOfEntry(request.path), (room) => (room.sportEventId === answer.sportEventId ? answer : room)),
  ],
  invalidates: (_answer, request) => [...contestEntryWriteReads(request.path.contestId), ...leaderboardReads(request.path.contestId)],
  saved: () => ({ title: displayString('page.contests.picksSubmitted'), tone: 'success' }),
});

/**
 * A save of a lineup entry's name and tiebreaker alone, once its picks are submitted or where
 * nobody picks (a random draw). Its answer is the entry, so the entry's rooms, which show both,
 * are read again, with the contest's entry reads that show a name.
 */
export const saveLineupDetailsWrite = apiWrite(updateContestEntryMutation, {
  log: { feature: 'selection-room', action: 'room.saveDetails' },
  invalidates: (_answer, request) => [...contestEntryWriteReads(request.path.contestId), readsOf(getSelectionStateQueryKey, roomsOfEntry(request.path))],
});

/**
 * A room's writes wait for each other: picks are saved one at a time in the order pressed,
 * whichever of the two a press is, and the submit never passes a pick still being saved.
 */
writesThatWait(selectRoomPickWrite, unselectRoomPickWrite, submitLineupWrite, saveLineupDetailsWrite);

/**
 * The pick a press on a participant's row saves, for the row's `PickChoice`: the entry gives back
 * a participant it holds and takes anyone else. A refusal names the participant.
 */
export function roomPick(
  entry: { contestId: string; entryId: string },
  participant: { sportEventParticipantId: string; isSelected: boolean },
  label: string,
): PickAction<SelectionPickResponse, RoomPickRequest> {
  return {
    write: participant.isSelected ? unselectRoomPickWrite : selectRoomPickWrite,
    request: { path: { ...entry, sportEventParticipantId: participant.sportEventParticipantId } },
    label,
  };
}
