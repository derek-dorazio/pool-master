import { displayString, enumLabel, slotLabel } from '@poolmaster/contract/display-strings';
import { useState, type ReactNode } from 'react';
import { Navigate, useParams } from 'react-router';
import { assertNever, ContestEntryMethod, SlotKind } from '@poolmaster/contract';
import { buildLeagueContestEntryLinkPath, buildLeagueContestPath, buildLeaguePath } from '@/features/leagues/league-routing';
import type { ContestDetailDto, ContestEntryDetailDto } from '@/lib/api';
import { FilterPicker, PageByRead } from '@/features/shared/ui';
import { BracketEntryPage } from './bracket-entry-page';
import { ContestEventSwitcher } from './contest-event-switcher';
import { entrySlotStatus, type ContestCoveredSlot } from './contest-events';
import { EntryResultPage } from './entry-result-page';
import { PickEmEntryPage } from './pick-em-entry-page';
import { RosterContestEntryPage } from './roster-contest-entry-page';
import { contestEntryQueryOptions, contestEntryReads } from './use-contest-entries';
import { leaderboardReads } from './use-contest-leaderboard';
import { contestQueryOptions, useLiveContestQuery } from './use-contest-query';

/**
 * An entry's one page (#4105), at one address in every state. For the slot shown, a viewer the API
 * says can still change its picks (no `editRefusal` on the entry's slot) gets the pick screen: a bracket
 * to fill in (#721), a week's games (#718, #719), or a lineup built in the selection room. Anyone
 * else, and everyone once the slot has locked, gets how the entry is doing there, live and settled.
 *
 * A squares contest has no entry page (#1766): its boxes are claimed on the board on the contest's
 * own page, so a link to a squares entry lands there with the entry opened (?entry=).
 */
export function ContestEntryPage() {
  const { contestId = '', entryId = '', leagueCode = '' } = useParams<{ contestId: string; entryId: string; leagueCode: string }>();
  // At go-live and at the end both what can still be picked and the results change.
  const { contestQuery } = useLiveContestQuery(contestId, () => [...contestEntryReads(contestId), ...leaderboardReads(contestId)]);
  const liveContest = contestQuery.data;
  // Before the entry is read: a withdrawn squares entry is not there to read, and its link still lands on the board.
  const onBoard = liveContest ? beforeEntryIsRead(liveContest.entryMethod) : null;
  if (onBoard !== null) return onBoard;

  return (
    <PageByRead
      failed={displayString('page.contests.rosterLoadFailed')}
      loading={displayString('page.contests.entryLoading')}
      reads={{ contest: contestQueryOptions(contestId), entry: contestEntryQueryOptions(contestId, entryId) }}
      testId="contest-entry"
      wayBack={{
        contest: {
          back: { label: displayString('page.contests.pendingBackToLeague'), to: buildLeaguePath(leagueCode) },
          notFound: { title: displayString('page.shared.stateNotFound'), body: displayString('page.contests.pendingNotFound') },
        },
        entry: { back: { label: liveContest ? displayString('page.contests.entryBackToContest', { contest: liveContest.name }) : displayString('page.contests.standingBackToBoard'), to: buildLeagueContestPath(leagueCode, contestId) } },
      }}
    >
      {/* Keyed by the entry, so opening another entry starts from that entry's own slot, name and tiebreaker. */}
      {({ contest, entry: { entry } }) => <EntryOnSlot contest={contest} entry={entry} key={entryId} />}
    </PageByRead>
  );
}

/**
 * Where an entry's link lands before its entry is read, by how the contest's entries are made: an
 * entry of boxes opens on the board; every other is read first, then drawn on its slot.
 */
function beforeEntryIsRead(entryMethod: ContestEntryMethod): ReactNode {
  switch (entryMethod) {
    case ContestEntryMethod.BOXES:
      return <EntryOnBoard />;
    case ContestEntryMethod.GAME_PICKS:
    case ContestEntryMethod.BRACKET:
    case ContestEntryMethod.LINEUP:
      return null;
    default:
      return assertNever(entryMethod, 'entry method');
  }
}

/** An entry of boxes, opened on the contest's own page. */
function EntryOnBoard() {
  const { contestId = '', entryId = '', leagueCode = '' } = useParams<{ contestId: string; entryId: string; leagueCode: string }>();
  return <Navigate replace to={buildLeagueContestEntryLinkPath(leagueCode, contestId, entryId)} />;
}

/** The entry on one of its slots: the one the API opens it on until the viewer turns to another. */
function EntryOnSlot({ contest, entry }: { contest: ContestDetailDto; entry: ContestEntryDetailDto }) {
  const [requestedSlotId, setRequestedSlotId] = useState<string | null>(null);
  const shownSlotId = requestedSlotId ?? entry.shownSlotId;
  const slot = contest.coveredSlots.find((covered) => covered.contestSeasonSlotId === shownSlotId) ?? null;
  // Whether the slot's picks can still change is the API's answer, for this viewer (#4110).
  const slotRow = entry.slots.find((row) => row.contestSeasonSlotId === slot?.entrySlotId);
  const editRefusal = slotRow?.editRefusal ?? null;
  const canEdit = slotRow !== undefined && editRefusal === null;

  const result = (switcher: ReactNode) => <EntryResultPage contest={contest} editRefusal={editRefusal} entry={entry} slot={slot} switcher={switcher} />;

  // How an entry is made is the API's answer (#4377), never worked out from the contest type.
  switch (contest.entryMethod) {
    case ContestEntryMethod.GAME_PICKS: {
      const switcher = <WeekSwitcher contest={contest} entry={entry} onChange={setRequestedSlotId} slot={slot} />;
      return canEdit && slot !== null
        ? <PickEmEntryPage contest={contest} entry={entry} key={slot.contestSeasonSlotId} slot={slot} switcher={switcher} />
        : result(switcher);
    }
    case ContestEntryMethod.BRACKET:
      return canEdit && slot !== null ? <BracketEntryPage contest={contest} entry={entry} slot={slot} /> : result(null);
    case ContestEntryMethod.LINEUP:
      return canEdit
        ? <RosterContestEntryPage contest={contest} entry={entry} />
        : result(<PlayedEventSwitcher contest={contest} entry={entry} onChange={setRequestedSlotId} slot={slot} />);
    case ContestEntryMethod.BOXES:
      return <EntryOnBoard />;
    default:
      return assertNever(contest.entryMethod, 'entry method');
  }
}

/** What the week picker calls one of its choices, by the kind of slot on show: the display string, words only. */
const WEEK_PICKER_LABEL = {
  [SlotKind.WEEK]: 'word.week',
  [SlotKind.PLAY_IN]: 'word.roundHeading',
  [SlotKind.ROUND_OF_64]: 'word.roundHeading',
  [SlotKind.ROUND_OF_32]: 'word.roundHeading',
  [SlotKind.ROUND_OF_16]: 'word.roundHeading',
  [SlotKind.QUARTERFINAL]: 'word.roundHeading',
  [SlotKind.SEMIFINAL]: 'word.roundHeading',
  [SlotKind.THIRD_PLACE]: 'word.roundHeading',
  [SlotKind.FINAL]: 'word.roundHeading',
  [SlotKind.TOURNAMENT]: 'word.roundHeading',
} as const satisfies Record<SlotKind, 'word.week' | 'word.roundHeading'>;

/**
 * The weeks (or a playoff's rounds, #785) of a contest picked week by week, as the filter picker: each
 * covered slot an event plays, with the entry's status in it after its name. A contest of one
 * week has nothing to turn to, so there is no picker.
 */
function WeekSwitcher({ contest, entry, onChange, slot }: { contest: ContestDetailDto; entry: ContestEntryDetailDto; onChange: (contestSeasonSlotId: string) => void; slot: ContestCoveredSlot | null }) {
  const weeks = contest.coveredSlots.filter((week) => week.sportEventId !== null);
  if (slot === null || weeks.length < 2) return null;
  return (
    <FilterPicker
      label={displayString(WEEK_PICKER_LABEL[slot.slotKind])}
      onChange={onChange}
      options={weeks.map((week) => ({ label: slotLabel(week), value: week.contestSeasonSlotId, mark: enumLabel('ContestEntryStatus', entrySlotStatus(entry, week)) }))}
      testId="pick-em-week-switcher"
      value={slot.contestSeasonSlotId}
    />
  );
}

/**
 * The events of a lineup's contest the API offers this viewer results for (`resultSlotIds`, #4153),
 * in its order. Which those are is the API's; here each slot is only looked up by id for its event.
 */
function PlayedEventSwitcher({ contest, entry, onChange, slot }: { contest: ContestDetailDto; entry: Pick<ContestEntryDetailDto, 'resultSlotIds'>; onChange: (contestSeasonSlotId: string) => void; slot: ContestCoveredSlot | null }) {
  const shownEventId = slot?.sportEventId ?? null;
  const slotById = new Map(contest.coveredSlots.map((covered) => [covered.contestSeasonSlotId, covered]));
  const eventById = new Map(contest.sportEvents.map((event) => [event.sportEventId, event]));
  // A lineup is scored event by event, so an event with several slots is offered once.
  const eventIds = new Set(entry.resultSlotIds.flatMap((slotId) => slotById.get(slotId)?.sportEventId ?? []));
  return (
    <ContestEventSwitcher
      events={[...eventIds].flatMap((sportEventId) => eventById.get(sportEventId) ?? [])}
      onChange={(sportEventId) => {
        // A lineup is scored event by event, so any of the event's slots shows all of it.
        const played = contest.coveredSlots.find((covered) => covered.sportEventId === sportEventId);
        if (played) onChange(played.contestSeasonSlotId);
      }}
      testId="entry-result-event-switcher"
      value={shownEventId ?? ''}
    />
  );
}
