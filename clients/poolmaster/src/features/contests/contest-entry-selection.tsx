import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { LineupValue, formatDollars, type Sport, type SportNoun } from '@poolmaster/contract';
import type { RoomPickRequest } from './use-selection-state';
import { LockedPickRow, PickList, PickRow, type PickRowFact, type PickRowPress } from './pick-row';
import { selectionParticipantLabel, unavailableParticipantLabel } from './contest-sport';
import type { SelectionPickResponse, SelectionStateResponse } from '@/lib/api';
import { Notice, refusalOf } from '@/features/shared/ui';

type SelectionState = SelectionStateResponse;
export type SelectionGroup = NonNullable<SelectionState['selectionGroups']>[number];
export type SelectionParticipant = SelectionGroup['participants'][number];

/** What a press on a list's row does: the pick it saves, or a setup preview's trial. */
export type LineupRowPress = (participant: SelectionParticipant, isSelected: boolean) => PickRowPress<SelectionPickResponse, RoomPickRequest>;

/** A fact column of a list: its heading, and a row's text under it (null where the row has none). */
type Column = { label: string; textOf: (participant: SelectionParticipant) => string | null };

/**
 * The fact columns a list's rows carry, by what the API sent for any of them: the world ranking,
 * then the price where the lineup is picked against a salary cap. A row with none of a column
 * keeps its place in it.
 */
function columnsOf(group: SelectionGroup): Column[] {
  const sent = (read: (participant: SelectionParticipant) => number | null | undefined) =>
    group.participants.some((participant) => read(participant) !== undefined && read(participant) !== null);
  const text = (value: number | null | undefined, format: (value: number) => string) => (value === undefined || value === null ? null : format(value));
  return [
    ...(sent((participant) => participant.ranking) ? [{ label: displayString('page.contests.pickRowRank'), textOf: (participant: SelectionParticipant) => text(participant.ranking, String) }] : []),
    ...(sent((participant) => participant.price) ? [{ label: enumLabel('LineupValue', LineupValue.PRICE), textOf: (participant: SelectionParticipant) => text(participant.price, formatDollars) }] : []),
  ];
}

function factsOf(participant: SelectionParticipant, columns: readonly Column[]): PickRowFact[] {
  return columns.map((column) => ({ label: column.label, fact: { kind: 'figure', text: column.textOf(participant) } }));
}

/**
 * One list a lineup is picked from while its picks are open: a tier, or a budget's whole field.
 * Every row is the shared pick row on the room's pick write (or a preview's trial), and the list
 * says how far along it is: how many of the API's own picks the group holds, worded by the list.
 */
export function LineupPickList({ group, pressOf, says, sport }: {
  group: SelectionGroup;
  pressOf: LineupRowPress;
  /** Whether the picks counted are saved or a preview's trial ones; left out where the tier's folding head already says the progress. */
  says?: 'picked' | 'saved';
  /** The contest's sport, whose words name a participant's status. */
  sport: Sport | null;
}) {
  const columns = columnsOf(group);
  return (
    <PickList columns={columns.map((column) => column.label)} progress={says === undefined ? undefined : { picked: group.selectedParticipantIds.length, picksFromGroup: group.picksFromGroup, says }} testId={`contest-entry-group-list-${group.groupId}`} title={group.groupName}>
      {group.participants.map((participant) => {
        const isSelected = group.selectedParticipantIds.includes(participant.sportEventParticipantId);
        return (
          <PickRow
            facts={factsOf(participant, columns)}
            isPicked={isSelected}
            key={participant.sportEventParticipantId}
            name={selectionParticipantLabel(participant)}
            press={pressOf(participant, isSelected)}
            refusal={refusalOf('ParticipantPickRefusal', participant.pickRefusal, { sport })}
            testId={`contest-entry-participant-${participant.sportEventParticipantId}`}
          />
        );
      })}
    </PickList>
  );
}

/** One list of a lineup whose picks are closed: the participants the entry holds, each behind a padlock, or that it holds none. */
export function LockedLineupPickList({ group, noun, sport }: { group: SelectionGroup; noun: SportNoun; sport: Sport | null }) {
  const columns = columnsOf(group);
  if (group.selectedParticipantIds.length === 0) {
    return <Notice data-testid={`contest-entry-group-list-${group.groupId}`} title={group.groupName}>{displayString('page.contests.tierNoneSaved', { participant: noun.one })}</Notice>;
  }
  return (
    <PickList columns={columns.map((column) => column.label)} locked testId={`contest-entry-group-list-${group.groupId}`} title={group.groupName}>
      {group.participants.map((participant) => (group.selectedParticipantIds.includes(participant.sportEventParticipantId) ? (
        <LockedPickRow
          facts={factsOf(participant, columns)}
          key={participant.sportEventParticipantId}
          name={selectionParticipantLabel(participant)}
          // The sport's word for a pick the API says is out of the event: "Withdrawn", "Scratched".
          reason={participant.isAvailable ? undefined : unavailableParticipantLabel(participant, sport)}
          testId={`contest-entry-locked-participant-${group.groupId}-${participant.sportEventParticipantId}`}
        />
      ) : null))}
    </PickList>
  );
}
