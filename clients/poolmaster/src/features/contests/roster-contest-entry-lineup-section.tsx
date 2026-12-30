import { displayString } from '@poolmaster/contract/display-strings';
import type { ReactNode, RefObject } from 'react';
import type { SelectionStateResponse } from '@/lib/api';
import type { Sport, SportNoun } from '@poolmaster/contract';
import { Notice, SavedLine, SectionCard } from '@/features/shared/ui';
import type { SavedInPlace } from '@/lib/api-writes';
import {
  EditableSelectionGroup,
  LockedSelectionGroup,
  type SelectionGroup,
} from './contest-entry-selection';
import { BudgetLineupBuilder, LockedBudgetLineup } from './contest-entry-budget';
import { DrawPending } from './contest-entry-draw';
import { getNextSelectedParticipantIds } from './contest-entry-lineup';

/** One tap on a field row: `isSelected` is whether the entry held it before the tap. */
export type PickChange = { participantId: string; isSelected: boolean };

/**
 * The roster entry's lineup: what a random draw will deal it, or each tier (or the one budget
 * group) to pick from, open for picks while the event has not started and read-only after.
 */
export function RosterContestEntryLineupSection({
  drawRosterSize,
  expandedGroupId,
  groupToggleRefs,
  howToPlay = null,
  isBudget,
  isBusy,
  isEditable,
  isPreview = false,
  lineupSummary,
  noun,
  onExpandGroup,
  onPick,
  pickError,
  pickedAtById,
  savedInPlace,
  selectionGroups,
  sport,
}: {
  /** How many a random draw will deal the entry, in place of picking; null for every other format. */
  drawRosterSize: number | null;
  expandedGroupId: string | null;
  groupToggleRefs: RefObject<Record<string, HTMLButtonElement | null>>;
  /** How to pick, behind the title's (?), with its link to How to Play; none on a preview. */
  howToPlay?: { help: ReactNode; link: { label: string; to: string } } | null;
  isBudget: boolean;
  isBusy: boolean;
  isEditable: boolean;
  /** A setup's preview (#1612): nothing is saved, so the tiers count what is picked. */
  isPreview?: boolean;
  lineupSummary: NonNullable<SelectionStateResponse['lineupSummary']> | null;
  noun: SportNoun;
  /** Opens a tier, closes every tier (null), or hands on to the next short tier (undefined). */
  onExpandGroup: (groupId: string | null | undefined) => void;
  /** Saves one tap; answers whether it was saved, once a refused one is rolled back. */
  onPick: (change: PickChange) => Promise<{ saved: boolean }>;
  /** Why the last pick was refused. */
  pickError: string | null;
  /** When each picked participant was picked, so a full tier's swap drops the newest. */
  pickedAtById: ReadonlyMap<string, string>;
  /** The select and unselect writes' saved state, for the Saved line; none on a preview, which saves nothing. */
  savedInPlace?: readonly [SavedInPlace, SavedInPlace];
  selectionGroups: SelectionGroup[];
  sport: Sport | null;
}) {
  const many = noun.many;
  const title = drawRosterSize !== null
    ? many.charAt(0).toUpperCase() + many.slice(1)
    : isEditable ? displayString('page.contests.rosterBuild') : displayString('page.contests.rosterSaved');

  return (
    <SectionCard
      headingLevel={3}
      help={howToPlay?.help}
      helpLink={howToPlay?.link}
      padded
      testId="contest-entry-lineup"
      trailing={savedInPlace && isEditable ? <SavedLine savedInPlace={savedInPlace} testId="contest-entry-picks-saved" /> : undefined}
      title={title}
      titleTestId="contest-entry-builder-heading"
    >
      {drawRosterSize !== null ? (
        <DrawPending noun={noun} rosterSize={drawRosterSize} />
      ) : (
        <div className="space-y-5">
          {isBudget ? selectionGroups.map((group) => (isEditable ? (
            <BudgetLineupBuilder
              sport={sport}
              group={group}
              isBusy={isBusy}
              key={group.groupId}
              noun={noun}
              onParticipantSelect={(participant) => {
                // A refused pick is shown by the page's pick error and rolled back by its write.
                void onPick({
                  participantId: participant.sportEventParticipantId,
                  isSelected: group.selectedParticipantIds.includes(participant.sportEventParticipantId),
                });
              }}
              summary={lineupSummary}
            />
          ) : (
            <LockedBudgetLineup group={group} key={group.groupId} noun={noun} summary={lineupSummary} />
          ))) : selectionGroups.map((group) => {
            if (!isEditable) {
              return <LockedSelectionGroup group={group} key={group.groupId} noun={noun} sport={sport} />;
            }

            const isExpanded = expandedGroupId === group.groupId;

            return (
              <EditableSelectionGroup
                  sport={sport}
                group={group}
                isBusy={isBusy}
                isExpanded={isExpanded}
                isPreview={isPreview}
                key={group.groupId}
                noun={noun}
                onParticipantSelect={(nextParticipant) => {
                  const participantId = nextParticipant.sportEventParticipantId;
                  // The tier closes, and the next short one opens, as soon as the tap fills it:
                  // the lineup after the tap decides, not the server's answer.
                  const nextSelectedIds = getNextSelectedParticipantIds(
                    group,
                    participantId,
                    pickedAtById,
                  );
                  if (nextSelectedIds.length >= group.picksFromGroup) {
                    const currentIndex = selectionGroups.findIndex((candidate) => candidate.groupId === group.groupId);
                    const nextGroup = selectionGroups
                      .slice(currentIndex + 1)
                      .find((candidate) => candidate.selectedParticipantIds.length < candidate.picksFromGroup);
                    // With no short group after this one, the first short group opens instead.
                    onExpandGroup(nextGroup?.groupId);
                  }
                  void onPick({ participantId, isSelected: group.selectedParticipantIds.includes(participantId) })
                    // A refused pick is shown by the page's pick error and rolled back by its write;
                    // the refused tier is opened again so the fix is in view.
                    .then(({ saved }) => {
                      if (!saved) onExpandGroup(group.groupId);
                    });
                }}
                onToggle={() => onExpandGroup(isExpanded ? null : group.groupId)}
                setToggleRef={(element) => {
                  groupToggleRefs.current[group.groupId] = element;
                }}
              />
            );
          })}

          {pickError ? <Notice tone="danger">{pickError}</Notice> : null}
        </div>
      )}
    </SectionCard>
  );
}
