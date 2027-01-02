import { useState } from 'react';
import type { ContestDetailDto, ContestEntryDetailDto, SelectionStateResponse } from '@/lib/api';
import { enumLabel, displayString, eventNameLabel } from '@poolmaster/contract/display-strings';
import { FilterPicker, PicksSavedLine, formatDateTimeDisplay, refusalOf, useDisplayPreferences } from '@/features/shared/ui';
import { buildHowToPlayFormatPath } from '@/features/event-pages/event-page-paths';
import { getContestPhaseLabel } from './contest-entry-helpers';
import { ContestEntryFrame } from './contest-header';
import { contestRosterParticipantNoun, selectionParticipantLabel } from './contest-sport';
import { entryEventStatus, entrySlotIdOfEvent } from './contest-events';
import { EntryFinishSection } from './entry-finish-section';
import { RosterContestEntryLineupSection } from './roster-contest-entry-lineup-section';
import { entryStatusLine } from './entry-status-line';
import { roomPick, saveLineupDetailsWrite, selectRoomPickWrite, selectionStateQueryOptions, submitLineupWrite } from './use-selection-state';

type SelectionState = SelectionStateResponse;

/**
 * A roster contest's entry: its lineup, picked in the selection room for each of its events, and
 * the Name and submit section. The room starts afresh on each event turned to.
 */
export function RosterContestEntryPage({ contest, entry }: { contest: ContestDetailDto; entry: ContestEntryDetailDto }) {
  const displayPreferences = useDisplayPreferences();
  // Null opens the room on the contest's current event; the server says which one that is.
  const [requestedEventId, setRequestedEventId] = useState<string | null>(null);
  // When picks close: the contest's lock, as the API gives it (#3079), in the words the status line uses.
  const closes = contest.locksAt ? formatDateTimeDisplay(contest.locksAt, displayPreferences) : displayString('word.opensOnceGameTimeSet');

  return (
    <ContestEntryFrame
      contest={contest}
      entry={entry}
      failed={displayString('page.contests.rosterLoadFailed')}
      header={(room) => {
        // The shown event's picks are its own (#713): open while the API's selection state says they are (#2633).
        const isEditable = room.acceptsPicks;
        const status = roomEntryStatus(contest, entry, room);
        return {
          phaseLabel: getContestPhaseLabel(contest, isEditable),
          status,
          statusFacts: [{ id: 'entries-close', label: displayString('page.contests.rosterEntries'), value: isEditable ? (contest.locksAt ? displayString('page.contests.rosterCloseAt', { when: closes }) : closes) : displayString('page.contests.rosterClosed') }],
          // A draw entry is on this page only until the draw: once dealt, its page is its result.
          statusLine: !contest.membersPick ? displayString('page.contests.rosterWaitingForDraw') : entryStatusLine({ closes, isOpen: isEditable, status }),
          title: roomEntry(entry, room)?.name ?? entry.name,
        };
      }}
      loading={displayString('page.contests.rosterLoading')}
      reads={selectionStateQueryOptions(contest.id, entry.id, requestedEventId ?? undefined)}
      testId="roster-entry-page"
    >
      {(room) => <SelectionRoom contest={contest} entry={entry} key={room.sportEventId} onChangeEvent={setRequestedEventId} room={room} />}
    </ContestEntryFrame>
  );
}

/** The entry as the room holds it, which is the fresher copy: a pick change answers with it. */
function roomEntry(entry: ContestEntryDetailDto, room: SelectionState) {
  return room.entries.find((held) => held.id === entry.id) ?? null;
}

/** The entry's status on the shown event: a change that leaves a submitted lineup short sends it back to DRAFT in the room first. */
function roomEntryStatus(contest: ContestDetailDto, entry: ContestEntryDetailDto, room: SelectionState) {
  return roomEntry(entry, room)?.status ?? entryEventStatus(entry, contest, room.sportEventId);
}

/** One event's selection room: the event turned to, its lists to pick from, and the Name and submit section. */
function SelectionRoom({ contest, entry, onChangeEvent, room }: {
  contest: ContestDetailDto;
  entry: ContestEntryDetailDto;
  onChangeEvent: (sportEventId: string) => void;
  room: SelectionState;
}) {
  const ofEntry = { contestId: contest.id, entryId: entry.id };
  const noun = contestRosterParticipantNoun(contest);
  const status = roomEntryStatus(contest, entry, room);
  // The API sends a lineup summary only where picks are made against a salary cap.
  const lineupSummary = room.lineupSummary ?? null;
  // The shown event's picks are its own (#713): open while the API's selection state says they are (#2633).
  const isEditable = room.acceptsPicks;

  return (
    <>
      {contest.sportEvents.length > 1 ? (
        <FilterPicker
          label={displayString('page.contests.switcherEvent')}
          onChange={onChangeEvent}
          options={contest.sportEvents.map((sportEvent) => ({
            label: eventNameLabel(sportEvent),
            value: sportEvent.sportEventId,
            mark: enumLabel('ContestEntryStatus', sportEvent.sportEventId === room.sportEventId ? status : entryEventStatus(entry, contest, sportEvent.sportEventId)),
          }))}
          testId="contest-entry-event-switcher"
          value={room.sportEventId}
        />
      ) : null}

      <RosterContestEntryLineupSection
        // Whether the members pick is the API's answer: a draw deals its entries' picks.
        drawRosterSize={contest.membersPick ? null : room.rosterSize}
        howToPlay={isEditable && contest.membersPick ? {
          help: lineupSummary === null
            ? displayString('page.contests.rosterTieredHelp', { participants: noun.many })
            : displayString('page.contests.rosterBudgetHelp', { participants: noun.many }),
          link: { label: displayString('page.contests.entryHowToPlay'), to: buildHowToPlayFormatPath(contest.sportUrlSegment, contest.contestType) },
        } : null}
        isEditable={isEditable}
        lineupSummary={lineupSummary}
        noun={noun}
        picksSaved={isEditable && contest.membersPick ? <PicksSavedLine testId="contest-entry-picks-saved" write={selectRoomPickWrite} /> : undefined}
        pressOf={(participant, isSelected) => ({
          pick: roomPick(ofEntry, { sportEventParticipantId: participant.sportEventParticipantId, isSelected }, selectionParticipantLabel(participant)),
        })}
        selectionGroups={room.selectionGroups ?? []}
        sport={contest.sport}
      />

      <EntryFinishSection
        contestId={contest.id}
        // The entry's name and tiebreaker are the contest's: whether they can still change is the API's answer (#2881).
        guess={room.tiebreaker !== null && contest.entriesOpen && contest.membersPick
          ? { label: enumLabel('TiebreakerKind', room.tiebreaker.kind), min: room.tiebreaker.min, max: room.tiebreaker.max }
          : null}
        name={{ label: displayString('page.contests.nameLabel'), canChange: contest.entriesOpen }}
        save={{
          write: saveLineupDetailsWrite,
          request: ({ entryName, tiebreakerValue }) => ({ path: ofEntry, body: { ...(entryName !== undefined && { name: entryName }), ...(tiebreakerValue !== undefined && { tiebreakerValue }) } }),
          saved: ({ entry: saved }) => ({ entryName: saved.name, tiebreakerValue: saved.tiebreakerValue }),
        }}
        saved={{ entryName: room.selectedEntryName ?? entry.name, tiebreakerValue: room.tiebreakerValue ?? null }}
        status={status}
        // A random draw deals its picks, so its entry has nothing to submit: the section only names it.
        submit={contest.membersPick ? {
          label: displayString('page.contests.rosterSubmit'),
          refusal: refusalOf('PicksSubmitRefusal', room.submitRefusal),
          write: submitLineupWrite,
          // Submitted on the event's entry slot (#2016).
          request: (changed) => ({ path: { ...ofEntry, contestSeasonSlotId: entrySlotIdOfEvent(contest, room.sportEventId) ?? '' }, body: changed }),
        } : null}
        testId="contest-entry-finish"
        title={contest.membersPick ? displayString('page.contests.finishNameAndSubmit') : displayString('page.contests.finishEntryName')}
      />
    </>
  );
}
