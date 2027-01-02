import type { SelectionPickResponse, SelectionStateResponse } from '@/lib/api';
import type { SelectionGroup } from './contest-entry-selection';

type SelectionState = SelectionStateResponse;

/** A tiered group's picks after a tap, for a setup preview's trial picks: unselect a held golfer, swap the newest on a full tier. */
export function getNextSelectedParticipantIds(
  group: SelectionGroup,
  participantId: string,
  pickedAtById: ReadonlyMap<string, string>,
) {
  if (group.selectedParticipantIds.includes(participantId)) {
    return group.selectedParticipantIds.filter((selectedParticipantId) => selectedParticipantId !== participantId);
  }

  if (group.selectedParticipantIds.length >= group.picksFromGroup) {
    // A golfer with no pick time is treated as the oldest, so it is never the one displaced.
    const newest = group.selectedParticipantIds.reduce((latest, candidate) =>
      (pickedAtById.get(candidate) ?? '') >= (pickedAtById.get(latest) ?? '') ? candidate : latest);
    return [...group.selectedParticipantIds.filter((selectedParticipantId) => selectedParticipantId !== newest), participantId];
  }

  return Array.from(new Set([...group.selectedParticipantIds, participantId]));
}

/** A budget roster's picks after a tap: unselect a held golfer; a full roster takes no one new. */
export function getNextBudgetSelectedParticipantIds(group: SelectionGroup, participantId: string) {
  if (group.selectedParticipantIds.includes(participantId)) {
    return group.selectedParticipantIds.filter((selectedParticipantId) => selectedParticipantId !== participantId);
  }
  return group.selectedParticipantIds.length >= group.picksFromGroup
    ? group.selectedParticipantIds
    : [...group.selectedParticipantIds, participantId];
}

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
