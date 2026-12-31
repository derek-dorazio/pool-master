import { displayString } from '@poolmaster/contract/display-strings';
import type { ReactNode } from "react";
import type { Sport, SportNoun } from "@poolmaster/contract";
import type { RoomPickRequest } from "./use-selection-state";
import { LockedPickRow, PickList, PickRow, type PickRowFact, type PickRowPress } from "./pick-row";
import { selectionParticipantLabel, unavailableParticipantLabel } from "./contest-sport";
import type { EntryTiebreakerUi } from "./scoring-family-ui/types";
import type { SelectionPickResponse, SelectionStateResponse } from "@/lib/api";
import {
  Button,
  Checkbox,
  Chip,
  FormField,
  ExpandableRow,
  SectionCard,
  SectionEmpty,
  SectionBody,
  Select,
  StatusBadge,
  Text,
} from "@/features/shared/ui";

type SelectionState = SelectionStateResponse;
export type SelectionGroup = NonNullable<SelectionState["selectionGroups"]>[number];
export type SelectionParticipant = SelectionGroup["participants"][number];

function getSelectedParticipants(group: SelectionGroup) {
  const selectedIds = new Set(group.selectedParticipantIds);
  return group.participants.filter((participant) =>
    selectedIds.has(participant.sportEventParticipantId),
  );
}

function getGroupStatusLabel(group: SelectionGroup) {
  if (group.selectedParticipantIds.length >= group.picksFromGroup) {
    return displayString('page.contests.tierComplete');
  }

  if (group.selectedParticipantIds.length > 0) {
    return displayString('page.contests.tierInProgress');
  }

  return displayString('page.contests.tierNextUp');
}

/** The fact columns a tier's rows carry: the world ranking, where the API sent one for any of them. */
function tierColumns(group: SelectionGroup) {
  return group.participants.some((participant) => participant.ranking !== undefined && participant.ranking !== null)
    ? [displayString('page.contests.pickRowRank')]
    : [];
}

/** A row's world ranking as its one fact; a row with none keeps its place in a tier that has the column. */
function rankFacts(participant: SelectionParticipant, hasRank: boolean): PickRowFact[] {
  return hasRank ? [{
    label: displayString('page.contests.pickRowRank'),
    value: participant.ranking === undefined || participant.ranking === null ? displayString('page.contests.pickRowNoFact') : String(participant.ranking),
  }] : [];
}

/** What a press on a tier's row does: the pick it saves, or a setup preview's trial. */
export type TierRowPress = (participant: SelectionParticipant, isSelected: boolean) => PickRowPress<SelectionPickResponse, RoomPickRequest>;

function TierPickRow({
  group,
  hasRank,
  pressOf,
  participant,
  sport,
}: {
  group: SelectionGroup;
  /** Whether the tier's rows have a rank column, so a row with no ranking keeps its place in it. */
  hasRank: boolean;
  pressOf: TierRowPress;
  participant: SelectionParticipant;
  /** The contest's sport, whose words name a participant's status. */
  sport: Sport | null;
}) {
  const isSelected = group.selectedParticipantIds.includes(participant.sportEventParticipantId);
  return (
    <PickRow
      facts={rankFacts(participant, hasRank)}
      isPicked={isSelected}
      name={selectionParticipantLabel(participant)}
      press={pressOf(participant, isSelected)}
      testId={`contest-entry-participant-${participant.sportEventParticipantId}`}
      // A held participant can still be given back after withdrawing: otherwise the entry would be stuck holding them.
      unavailable={participant.isAvailable || isSelected ? undefined : unavailableParticipantLabel(participant, sport)}
    />
  );
}

/**
 * One participant in a list the person picks from: a choice row with its check box, which says
 * what tapping it does (`actionLabel`). The row's body is the caller's.
 */
export function ParticipantChoiceRow({
  actionLabel,
  children,
  isDisabled,
  isSelected,
  onSelect,
  participant,
}: {
  actionLabel: string;
  children: ReactNode;
  isDisabled: boolean;
  isSelected: boolean;
  onSelect: (participant: SelectionParticipant) => void;
  participant: SelectionParticipant;
}) {
  return (
    <Button
      data-testid={`contest-entry-participant-${participant.sportEventParticipantId}`}
      disabled={isDisabled}
      isSelected={isSelected}
      layout="row"
      onClick={() => onSelect(participant)}
      variant="choice"
    >
      <Checkbox aria-label={actionLabel} checked={isSelected} readOnly tabIndex={-1} />
      {children}
    </Button>
  );
}

function SelectedParticipantChips({ group }: { group: SelectionGroup }) {
  const selectedParticipants = getSelectedParticipants(group);

  if (!selectedParticipants.length) {
    return null;
  }

  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {selectedParticipants.map((participant) => (
        <Chip
          data-testid={`contest-entry-selected-${participant.sportEventParticipantId}`}
          key={participant.sportEventParticipantId}
        >
          {selectionParticipantLabel(participant)}
        </Chip>
      ))}
    </div>
  );
}

export function EditableSelectionGroup({
  group,
  isExpanded,
  isPreview = false,
  noun,
  onToggle,
  pressOf,
  setToggleRef,
  sport,
}: {
  group: SelectionGroup;
  isExpanded: boolean;
  /** A setup's preview, whose trial picks are never saved: the count says "picked". */
  isPreview?: boolean;
  noun: SportNoun;
  onToggle: () => void;
  pressOf: TierRowPress;
  setToggleRef: (element: HTMLButtonElement | null) => void;
  sport: Sport | null;
}) {
  const isComplete = group.selectedParticipantIds.length >= group.picksFromGroup;
  const statusLabel = getGroupStatusLabel(group);
  const columns = tierColumns(group);

  return (
    <SectionCard
      headingLevel={4}
      testId={`contest-entry-group-${group.groupId}`}
      title={group.groupName}
      trailing={(
        <>
          <Text data-testid={`contest-entry-group-count-${group.groupId}`} variant="meta">
            {isPreview
              ? displayString('page.contests.tierPicked', { picked: group.selectedParticipantIds.length, total: group.picksFromGroup })
              : displayString('page.contests.tierSaved', { picked: group.selectedParticipantIds.length, total: group.picksFromGroup })}
          </Text>
          <StatusBadge tone={isComplete ? "neutral" : "warning"}>{statusLabel}</StatusBadge>
        </>
      )}
    >
      <ExpandableRow
        isOpen={isExpanded}
        label={isExpanded
          ? displayString('page.contests.tierHide', { tier: group.groupName })
          : isComplete ? displayString('page.contests.tierReview', { tier: group.groupName }) : displayString('page.contests.tierOpen', { tier: group.groupName })}
        look="card"
        onToggle={onToggle}
        summary={(
          <div className="space-y-2" data-testid={`contest-entry-group-summary-${group.groupId}`}>
            <Text as="p" variant="meta">
              {displayString('page.contests.tierChoose', { count: group.picksFromGroup, participant: noun.one, participants: noun.many })}
            </Text>
            <SelectedParticipantChips group={group} />
          </div>
        )}
        toggleRef={setToggleRef}
        toggleTestId={`contest-entry-group-toggle-${group.groupId}`}
      >
        <div className="p-2 sm:p-4">
          <PickList columns={columns} testId={`contest-entry-group-list-${group.groupId}`} title={group.groupName}>
            {group.participants.map((participant) => (
              <TierPickRow
                group={group}
                hasRank={columns.length > 0}
                key={participant.sportEventParticipantId}
                participant={participant}
                pressOf={pressOf}
                sport={sport}
              />
            ))}
          </PickList>
        </div>
      </ExpandableRow>
    </SectionCard>
  );
}

export function LockedSelectionGroup({
  group,
  noun,
  sport,
}: {
  group: SelectionGroup;
  noun: SportNoun;
  sport: Sport | null;
}) {
  const selectedParticipants = getSelectedParticipants(group);
  const columns = tierColumns(group);

  return (
    <SectionCard
      headingLevel={4}
      testId={`contest-entry-group-${group.groupId}`}
      title={group.groupName}
      trailing={<StatusBadge tone="locked">{displayString('page.contests.tierLocked')}</StatusBadge>}
    >
      {selectedParticipants.length ? (
        <SectionBody>
          <PickList columns={columns} locked testId={`contest-entry-group-list-${group.groupId}`} title={group.groupName}>
            {selectedParticipants.map((participant) => (
              <LockedPickRow
                facts={rankFacts(participant, columns.length > 0)}
                key={participant.sportEventParticipantId}
                name={selectionParticipantLabel(participant)}
                // The sport's word for a pick the API says is out of the event: "Withdrawn", "Scratched".
                reason={participant.isAvailable ? undefined : unavailableParticipantLabel(participant, sport)}
                testId={`contest-entry-locked-participant-${group.groupId}-${participant.sportEventParticipantId}`}
              />
            ))}
          </PickList>
        </SectionBody>
      ) : (
        <SectionEmpty>{displayString('page.contests.tierNoneSaved', { participant: noun.one })}</SectionEmpty>
      )}
    </SectionCard>
  );
}

/**
 * The entry's tiebreaker prediction, for a scoring family that asks for one: a choice from the
 * family's list. Not `TiebreakerNumberField` (tiebreaker-number-field.tsx), the free number a
 * pick'em week or a bracket takes for one game's total.
 */
export function TiebreakerField({
  disabled,
  onChange,
  tiebreaker,
  value,
}: {
  disabled: boolean;
  onChange: (value: string) => void;
  tiebreaker: EntryTiebreakerUi;
  value: string;
}) {
  return (
    <FormField label={tiebreaker.label}>
      <Select
        data-testid="contest-entry-tiebreaker-select"
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        value={value}
      >
        <option value="">{tiebreaker.placeholder}</option>
        {tiebreaker.options.map((option) => (
          <option key={option} value={option}>
            {tiebreaker.format(option)}
          </option>
        ))}
      </Select>
    </FormField>
  );
}
