import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import { Navigate, useParams } from 'react-router';
import { ContestFormat, ContestType, SlotKind, SportEventStatus } from '@poolmaster/contract';
import { buildLeagueContestEntryLinkPath, buildLeagueContestPath } from '@/features/leagues/league-routing';
import type { ContestDetailDto, ContestEntryDetailDto } from '@/lib/api';
import { ErrorState, LinkButton, LoadingState } from '@/features/shared/ui';
import { extractErrorMessage, hasErrorCode } from '@/lib/errors';
import { BracketEntryPage } from './bracket-entry-page';
import { ContestEventSwitcher, ContestSlotSwitcher } from './contest-event-switcher';
import { entrySlotStatus, eventOfSlot, type ContestCoveredSlot } from './contest-events';
import { ContestPagePending } from './contest-page-pending';
import { EntryResultPage } from './entry-result-page';
import { PickEmEntryPage } from './pick-em-entry-page';
import { RosterContestEntryPage } from './roster-contest-entry-page';
import { contestEntryReads, useContestEntryQuery } from './use-contest-entries';
import { leaderboardReads } from './use-contest-leaderboard';
import { useContestLeagueCode } from './use-contest-league';
import { useLiveContestQuery } from './use-contest-query';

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
  const contestQuery = useLiveContestQuery(contestId, () => [...contestEntryReads(contestId), ...leaderboardReads(contestId)]);
  const contest = contestQuery.data;
  const isSquares = contest?.contestType === ContestType.SQUARES;
  const entryQuery = useContestEntryQuery(contestId, entryId, !isSquares);
  const entry = entryQuery.data?.entry;

  if (isSquares) return <Navigate replace to={buildLeagueContestEntryLinkPath(leagueCode, contestId, entryId)} />;
  if (contest && entry) {
    // Keyed by the entry, so opening another entry starts from that entry's own slot, name and tiebreaker.
    return <EntryOnSlot contest={contest} entry={entry} key={entryId} />;
  }
  if (contestQuery.isError) return <ContestPagePending error={contestQuery.error} onRetry={() => void contestQuery.refetch()} />;
  if (entryQuery.isError) return <EntryNotRead contestId={contestId} error={entryQuery.error} onRetry={() => void entryQuery.refetch()} />;
  return <LoadingState body={displayString('page.contests.entryLoading')} />;
}

/** Why the entry has no page: reading again cannot find one the contest does not have. */
function EntryNotRead({ contestId, error, onRetry }: { contestId: string; error: unknown; onRetry: () => void }) {
  const leagueCode = useContestLeagueCode();
  const isMissing = hasErrorCode(error, 'CONTEST_ENTRY_NOT_FOUND');
  return (
    <ErrorState
      action={isMissing ? <LinkButton to={buildLeagueContestPath(leagueCode, contestId)} variant="subtle">{displayString('page.contests.standingBackToBoard')}</LinkButton> : undefined}
      body={extractErrorMessage(error, { fallback: displayString('page.contests.rosterLoadFailed') })}
      onRetry={isMissing ? null : onRetry}
      testId="contest-entry-error"
    />
  );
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

  if (contest.contestType === ContestType.PICK_EM || contest.contestType === ContestType.SURVIVOR) {
    const switcher = <WeekSwitcher contest={contest} entry={entry} onChange={setRequestedSlotId} slot={slot} />;
    return canEdit && slot !== null
      ? <PickEmEntryPage contest={contest} entry={entry} key={slot.contestSeasonSlotId} slot={slot} switcher={switcher} />
      : <EntryResultPage contest={contest} editRefusal={editRefusal} entry={entry} slot={slot} switcher={switcher} />;
  }
  if (canEdit) {
    return contest.contestType === ContestType.BRACKET
      ? <BracketEntryPage contest={contest} entry={entry} />
      : <RosterContestEntryPage contest={contest} entry={entry} />;
  }
  return (
    <EntryResultPage
      contest={contest}
      editRefusal={editRefusal}
      entry={entry}
      slot={slot}
      switcher={contest.contestFormat === ContestFormat.ROSTER ? <PlayedEventSwitcher contest={contest} onChange={setRequestedSlotId} slot={slot} /> : null}
    />
  );
}

/** The weeks (or a playoff's rounds, #785) of a contest picked week by week: each covered slot an event plays, with the entry's status in it. */
function WeekSwitcher({ contest, entry, onChange, slot }: { contest: ContestDetailDto; entry: ContestEntryDetailDto; onChange: (contestSeasonSlotId: string) => void; slot: ContestCoveredSlot | null }) {
  return (
    <ContestSlotSwitcher
      describe={(week) => enumLabel('ContestEntryStatus', entrySlotStatus(entry, week))}
      eventStartOf={(week) => eventOfSlot(contest, week)?.startDate ?? null}
      label={slot && slot.slotKind !== SlotKind.WEEK ? displayString('word.roundHeading') : displayString('word.week')}
      onChange={onChange}
      slots={contest.coveredSlots.filter((week) => week.sportEventId !== null)}
      testId="pick-em-week-switcher"
      value={slot?.contestSeasonSlotId ?? ''}
    />
  );
}

/** The events of a lineup's contest there are results to turn to: those under way or over, and the one shown. */
function PlayedEventSwitcher({ contest, onChange, slot }: { contest: ContestDetailDto; onChange: (contestSeasonSlotId: string) => void; slot: ContestCoveredSlot | null }) {
  const shownEventId = slot?.sportEventId ?? null;
  return (
    <ContestEventSwitcher
      events={contest.sportEvents.filter((event) => event.status !== SportEventStatus.SCHEDULED || event.sportEventId === shownEventId)}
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
