import { ContestStatus, formatDollars, type SportNoun } from '@poolmaster/contract';
import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import type { ContestDetailDto, SelectionStateResponse } from '@/lib/api';
import type { StatStripItem } from '@/features/shared/ui';
import type { SelectionGroup } from './contest-entry-selection';

/**
 * The entry page says what an open contest means for this entry: its picks can change until
 * entries close, or, where the API says members do not pick (`membersPick`), it is open until the
 * draw. Every other status reads as it does on every contest page.
 */
export function getContestPhaseLabel(contest: Pick<ContestDetailDto, 'membersPick' | 'status'>, entriesOpen: boolean): string {
  if (entriesOpen) {
    return contest.membersPick
      ? displayString('page.contests.phaseEditable')
      : displayString('page.contests.phaseOpenUntilDraw');
  }
  // Still OPEN past its start means the event has teed off and the In Progress update is late.
  return contest.status === ContestStatus.OPEN ? displayString('page.contests.phaseEntriesClosed') : enumLabel('ContestStatus', contest.status);
}

type GroupProgress = Pick<SelectionGroup, 'picksFromGroup' | 'selectedParticipantIds'>;

/** How far the lineup is: the tiers already full, and the picks made against the picks needed. */
export function getCompletionStats(selectionGroups: GroupProgress[]) {
  return {
    completedTiers: selectionGroups.filter((group) => group.selectedParticipantIds.length >= group.picksFromGroup).length,
    totalSelections: selectionGroups.reduce((sum, group) => sum + group.selectedParticipantIds.length, 0),
    requiredSelections: selectionGroups.reduce((sum, group) => sum + group.picksFromGroup, 0),
  };
}

/** The first tier still short of picks, which the page opens next, or null when every tier is full. */
export function getNextIncompleteGroupId(selectionGroups: Array<GroupProgress & Pick<SelectionGroup, 'groupId'>>): string | null {
  return selectionGroups.find((group) => group.selectedParticipantIds.length < group.picksFromGroup)?.groupId ?? null;
}

/**
 * A lineup's progress strip (#1769): how many are picked, then the budget spent, or while picks
 * are open the next tier to fill.
 */
export function rosterProgressItems({
  isBudget,
  isEditable,
  lineupSummary,
  selectionGroups,
}: {
  isBudget: boolean;
  isEditable: boolean;
  lineupSummary: SelectionStateResponse['lineupSummary'] | null;
  selectionGroups: Array<GroupProgress & Pick<SelectionGroup, 'groupId' | 'groupName'>>;
}): StatStripItem[] {
  const stats = getCompletionStats(selectionGroups);
  const nextGroupId = getNextIncompleteGroupId(selectionGroups);
  const picked: StatStripItem = { label: displayString('page.contests.helperPicked'), value: displayString('page.contests.helperOf', { n: stats.totalSelections, total: stats.requiredSelections }), testId: 'contest-entry-picked-count' };
  if (isBudget) {
    return lineupSummary
      ? [picked, { label: displayString('page.contests.helperSpent'), value: displayString('page.contests.helperOf', { n: formatDollars(lineupSummary.spent), total: formatDollars(lineupSummary.salaryCap) }), testId: 'contest-entry-spent' }]
      : [picked];
  }
  if (!isEditable) {
    return [picked];
  }
  const nextGroup = selectionGroups.find((group) => group.groupId === nextGroupId);
  return [picked, { label: displayString('page.contests.helperNext'), value: nextGroup ? nextGroup.groupName : displayString('page.contests.helperLineupFull'), testId: 'contest-entry-next-tier' }];
}

/** A random draw's progress strip before it runs (#1769): that it has not, and how many it deals each entry. */
export function drawProgressItems({
  noun,
  rosterSize,
}: {
  /** What the event's sport calls a participant: "golfer", "horse". */
  noun: SportNoun;
  rosterSize: number;
}): StatStripItem[] {
  return [
    { label: displayString('page.contests.helperDraw'), value: displayString('page.contests.helperNotYetRun'), testId: 'contest-entry-draw-status' },
    { label: `${noun.many.charAt(0).toUpperCase()}${noun.many.slice(1)}`, value: String(rosterSize), testId: 'contest-entry-draw-count' },
  ];
}
