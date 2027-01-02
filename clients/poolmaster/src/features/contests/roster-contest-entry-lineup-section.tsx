import { displayString } from '@poolmaster/contract/display-strings';
import type { ReactNode } from 'react';
import type { SelectionStateResponse } from '@/lib/api';
import { formatDollars, type Sport, type SportNoun } from '@poolmaster/contract';
import { ExpandableRow, FactList, SectionCard, SectionStack, Stack, Text } from '@/features/shared/ui';
import { upperFirst } from '@/lib/upper-first';
import { LineupPickList, LockedLineupPickList, type LineupRowPress, type SelectionGroup } from './contest-entry-selection';
import { DrawPending } from './contest-entry-draw';

type LineupSummary = NonNullable<SelectionStateResponse['lineupSummary']>;

/** A folded tier's progress in words. Goes when the list folds itself (`PickList` `folds`, ruled on #4271): the list then words its own head. */
function progressOf(group: SelectionGroup, isPreview: boolean): string {
  const counts = { picked: group.selectedParticipantIds.length, total: group.picksFromGroup };
  return isPreview ? displayString('page.contests.tierPicked', counts) : displayString('page.contests.tierSaved', counts);
}

/**
 * The roster entry's lineup: what a random draw will deal it, or each list to pick from (a tier,
 * or a budget's one field), open for picks while the API says the event takes them and locked
 * after. Tiers fold, each behind its name and progress; under a salary cap the API's spend stands
 * above the one list as facts.
 */
export function RosterContestEntryLineupSection({ drawRosterSize, howToPlay = null, isEditable, isPreview = false, lineupSummary, noun, picksSaved, pressOf, selectionGroups, sport }: {
  /** How many a random draw will deal the entry, in place of picking; null for every other format. */
  drawRosterSize: number | null;
  /** How to pick, behind the title's (?), with its link to How to Play; none on a preview. */
  howToPlay?: { help: string; link: { label: string; to: string } } | null;
  isEditable: boolean;
  /** A setup's preview (#1612): nothing is saved, so the lists count what is picked. */
  isPreview?: boolean;
  /** The API's spend against the salary cap, where the lineup is picked under one. */
  lineupSummary: LineupSummary | null;
  noun: SportNoun;
  /** The picks' one quiet "Saved", a `PicksSavedLine` on their write; none on a preview, which saves nothing. */
  picksSaved?: ReactNode;
  /** What a press on a row does: the pick it saves, or a preview's trial. */
  pressOf: LineupRowPress;
  selectionGroups: SelectionGroup[];
  sport: Sport | null;
}) {
  const title = drawRosterSize !== null
    ? upperFirst(noun.many)
    : isEditable ? displayString('page.contests.rosterBuild') : displayString('page.contests.rosterSaved');
  // Tiers to pick from fold (the owner, 2 January 2027): each starts closed, named with how far along
  // it is, and the member opens the ones they want. Which one to open is never chosen here. A
  // lineup under a salary cap is one list, and a closed lineup is only its held picks: neither folds.
  const folds = drawRosterSize === null && isEditable && lineupSummary === null;

  return (
    <SectionCard
      headingLevel={3}
      help={howToPlay?.help}
      helpLink={howToPlay?.link}
      padded={!folds}
      testId="contest-entry-lineup"
      title={title}
      titleTestId="contest-entry-builder-heading"
      trailing={picksSaved}
    >
        {drawRosterSize !== null ? (
          <DrawPending noun={noun} rosterSize={drawRosterSize} />
        ) : folds ? (
          <SectionStack>
            {selectionGroups.map((group) => (
              <ExpandableRow
                key={group.groupId}
                label={group.groupName}
                look="card"
                summary={<Text variant="strong">{displayString('page.contests.pickListTitleProgress', { title: group.groupName, progress: progressOf(group, isPreview) })}</Text>}
                testId={`contest-entry-group-${group.groupId}`}
              >
                <LineupPickList group={group} pressOf={pressOf} sport={sport} />
              </ExpandableRow>
            ))}
          </SectionStack>
        ) : (
          <Stack>
            {lineupSummary === null ? null : (
              <FactList
                facts={[
                  { id: 'spent', label: displayString('page.contests.helperSpent'), value: formatDollars(lineupSummary.spent), testId: 'contest-entry-spent' },
                  { id: 'cap', label: displayString('page.contests.budgetCapLabel'), value: formatDollars(lineupSummary.salaryCap), testId: 'contest-entry-salary-cap' },
                  { id: 'left', label: displayString('page.contests.budgetLeftLabel'), value: formatDollars(lineupSummary.remaining), testId: 'contest-entry-budget-remaining' },
                  { id: 'places', label: displayString('page.contests.budgetPlacesLabel'), value: lineupSummary.openSlots, testId: 'contest-entry-open-places' },
                ]}
                testId="contest-entry-spend"
              />
            )}
            {selectionGroups.map((group) => (isEditable ? <LineupPickList group={group} key={group.groupId} pressOf={pressOf} says={isPreview ? 'picked' : 'saved'} sport={sport} /> : <LockedLineupPickList group={group} key={group.groupId} noun={noun} sport={sport} />))}
          </Stack>
        )}
    </SectionCard>
  );
}
