import { displayString } from '@poolmaster/contract/display-strings';
import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import type { SelectionStateResponse } from '@/lib/api';
import type { Sport, SportNoun } from '@poolmaster/contract';
import { Notice, SectionCard } from '@/features/shared/ui';
import {
  EditableSelectionGroup,
  LockedSelectionGroup,
  type SelectionGroup,
  type TierRowPress,
} from './contest-entry-selection';
import { BudgetLineupBuilder, LockedBudgetLineup } from './contest-entry-budget';
import { DrawPending } from './contest-entry-draw';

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
  picksSaved,
  selectionGroups,
  tierPressOf,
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
  /** Saves one tap on a budget row, which is not on the shared pick row yet; a refusal rejects, once the page has rolled it back. */
  onPick: (change: PickChange) => Promise<unknown>;
  /** Why the last budget pick was refused. */
  pickError: string | null;
  /** The tier picks' one quiet "Saved", a `PicksSavedLine` on their write; none on a preview, which saves nothing. */
  picksSaved?: ReactNode;
  selectionGroups: SelectionGroup[];
  /** What a press on a tier's row does: the pick it saves, or a preview's trial. */
  tierPressOf: TierRowPress;
  sport: Sport | null;
}) {
  // When the API's answer fills a tier, the next one still short opens: the page's own choice of
  // an open tier gives way, so picking runs down the tiers without a tap on each heading.
  const filledTiers = selectionGroups.filter((group) => group.selectedParticipantIds.length >= group.picksFromGroup).length;
  const filledTiersSeen = useRef(filledTiers);
  useEffect(() => {
    if (!isBudget && filledTiers > filledTiersSeen.current) onExpandGroup(undefined);
    filledTiersSeen.current = filledTiers;
  }, [filledTiers, isBudget, onExpandGroup]);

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
      title={title}
      titleTestId="contest-entry-builder-heading"
      trailing={picksSaved}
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
                // A refused pick is shown by the page's pick error and rolled back there.
                void onPick({
                  participantId: participant.sportEventParticipantId,
                  isSelected: group.selectedParticipantIds.includes(participant.sportEventParticipantId),
                }).catch(() => undefined);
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
                isExpanded={isExpanded}
                isPreview={isPreview}
                key={group.groupId}
                noun={noun}
                onToggle={() => onExpandGroup(isExpanded ? null : group.groupId)}
                pressOf={tierPressOf}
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
