import type { SelectionPickResponse, SelectionStateResponse } from '@/lib/api';
import type { SelectionGroup } from './contest-entry-selection';

type SelectionState = SelectionStateResponse;

/** A group with exactly `isSelected` picked, listed in the group's own order as the server lists them. */
function withSelected(group: SelectionGroup, isSelected: (participantId: string) => boolean): SelectionGroup {
  const participants = group.participants.map((participant) => ({
    ...participant,
    isSelected: isSelected(participant.sportEventParticipantId),
  }));
  return {
    ...group,
    selectedParticipantIds: participants
      .filter((participant) => participant.isSelected)
      .map((participant) => participant.sportEventParticipantId),
    participants,
  };
}

/**
 * The room with one pick change's answer merged in (#1259), so the page settles on what the
 * server kept without reading the room again: the entry's picks replace the ones shown (which
 * also puts right a full tier's swap guessed differently), with its status and budget summary.
 * An answer about another entry or event than the room shows changes only that entry's rows.
 */
export function mergePickChange(selectionState: SelectionState, change: SelectionPickResponse): SelectionState {
  if (change.sportEventId !== selectionState.sportEventId) {
    return selectionState;
  }
  const merged: SelectionState = {
    ...selectionState,
    entries: selectionState.entries.map((entry) => (entry.id === change.entryId
      ? { ...entry, status: change.entryStatus }
      : entry)),
    pickHistories: [
      ...selectionState.pickHistories.filter((pick) => pick.entryId !== change.entryId),
      ...change.picks,
    ],
  };
  if (selectionState.selectedEntryId !== change.entryId) {
    return merged;
  }
  const heldIds = new Set(change.picks.flatMap((pick) => (pick.participantId ? [pick.participantId] : [])));
  const selectionGroups = (selectionState.selectionGroups ?? []).map((group) =>
    withSelected(group, (participantId) => heldIds.has(participantId)));
  return {
    ...merged,
    selectionGroups,
    submitRefusal: change.submitRefusal,
    lineupSummary: change.lineupSummary,
  };
}
