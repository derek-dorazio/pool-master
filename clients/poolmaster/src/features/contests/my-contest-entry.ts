import { displayString } from '@poolmaster/shared/display-strings';
import { ContestEntryStatus, ContestStatus } from '@poolmaster/shared/domain';
import type { ContestDto, ContestEntryDto, ContestEntryPlaceDto } from '@/lib/api';
import {
  buildLeagueContestEntryPath,
  buildLeagueContestPath,
} from '@/features/leagues/league-routing';
import { entryCurrentSlotStatus, entrySlotStatus } from './contest-events';
import { areContestEntriesOpen } from './contest-status';
import { listedContestStartsAt } from './use-contest-schedule';

/** Whether the viewer's entries in the current contests are known yet. */
export type MyEntriesState = 'loading' | 'failed' | 'ready';

const ENTRY_STATE_NOTE = {
  failed: () => displayString('page.contests.myEntryCheckFailed'),
  loading: () => displayString('page.contests.myEntryChecking'),
} as const;

/** The pick screen of one of the viewer's entries: Edit picks once submitted, Finish your picks before. */
export type EntryEditStep = { label: string; to: string };

/**
 * The viewer's next step in one current contest (#1763), as League Home's row offers it:
 * - `start`: not entered and open, Make your picks starts an entry on its pick screen (#1739)
 * - `entered`: in it and open, Edit picks (or Finish your picks), and Add entry unless it is full
 * - `full`: open but full and not entered; its commissioners can expand it
 * - `standing`: live, the place of the viewer's best entry when they have one, and in a contest
 *   picked week by week, the pick screen of the week taking picks now (`openPickSlotId`, #2641)
 * - `none`: set up, or closed and not yet live, so nothing to do here
 * - `note`: the viewer can't act yet: no team, or their entries are still loading or failed
 */
export type ContestNextStep =
  | { kind: 'start' }
  | { kind: 'entered'; canAddEntry: boolean; edit: EntryEditStep }
  | { kind: 'full' }
  | { kind: 'standing'; place: ContestEntryPlaceDto | null; picks: EntryEditStep | null }
  | { kind: 'none' }
  | { kind: 'note'; note: string };

/**
 * Whether a contest has no room for another entry: its cap counts every team's entries, drafts
 * too (#947, #987). `entryCount` is the count the caller has: `contestCapacityCount`, every entry
 * the contest holds, which both the list and the single-contest read carry (#1781).
 */
export function isContestFull(contest: Pick<ContestDto, 'entriesPerContest'>, entryCount: number): boolean {
  return contest.entriesPerContest !== null && entryCount >= contest.entriesPerContest;
}

/**
 * The count a contest's cap is checked against: every entry it holds, drafts included, which the
 * list and single-contest reads carry (#1781); a contest write's echo, which omits it, falls back
 * to the submitted count.
 */
export function contestCapacityCount(contest: Pick<ContestDto, 'allEntryCount' | 'entryCount'>): number {
  return Math.max(contest.allEntryCount ?? 0, contest.entryCount ?? 0);
}

/** The one entry's pick screen, or the contest page, where each of the team's entries has its ✎, when it has more than one. */
function picksPathOf(leagueCode: string, contest: ContestDto, myEntries: readonly ContestEntryDto[]): string {
  const onlyEntry = myEntries.length === 1 ? myEntries[0] : undefined;
  return onlyEntry
    ? buildLeagueContestEntryPath(leagueCode, contest.id, onlyEntry.id)
    : buildLeagueContestPath(leagueCode, contest.id);
}

/**
 * Where an entered viewer edits: their one entry's pick screen, or the contest page, where each
 * of their entries has its ✎, when they have more than one (#1763).
 */
function describeEditStep(leagueCode: string, contest: ContestDto, myEntries: readonly ContestEntryDto[]): EntryEditStep {
  // A contest picked slot by slot asks for picks week by week: this is about the current one.
  const isSubmitted = (entry: ContestEntryDto) => entryCurrentSlotStatus(entry, contest) === ContestEntryStatus.SUBMITTED;
  const label = myEntries.some(isSubmitted) ? displayString('page.contests.myEntryEditPicks') : displayString('page.contests.myEntryFinishPicks');
  return { label, to: picksPathOf(leagueCode, contest, myEntries) };
}

/**
 * The pick screen of the slot a live contest picked week by week takes picks on now, as the API
 * names it (`openPickSlotId`, #2641): Edit picks once one of the team's entries has submitted it,
 * else "Make week 5 picks" (Finish your picks for a slot with no week). Null while no slot takes
 * picks, or the team has no entry still in it: an entry its leaderboard has out (`isOut`) picks
 * no later week, so only the entries still in are asked.
 */
export function describeOpenSlotPicks(
  leagueCode: string,
  contest: ContestDto,
  myEntries: readonly ContestEntryDto[] | undefined,
  placeByEntryId: ReadonlyMap<string, ContestEntryPlaceDto>,
): EntryEditStep | null {
  const slot = contest.coveredSlots.find((covered) => covered.contestSeasonSlotId === contest.openPickSlotId);
  const stillIn = myEntries?.filter((entry) => placeByEntryId.get(entry.id)?.isOut !== true) ?? [];
  if (slot === undefined || !stillIn.length) return null;
  const isSubmitted = stillIn.some((entry) => entrySlotStatus(entry, slot) === ContestEntryStatus.SUBMITTED);
  const label = isSubmitted
    ? displayString('page.contests.myEntryEditPicks')
    : slot.weekNumber === null ? displayString('page.contests.myEntryFinishPicks') : displayString('page.contests.myEntryMakeWeekPicks', { week: slot.weekNumber });
  return { label, to: picksPathOf(leagueCode, contest, stillIn) };
}

/** What the viewer can do next in a current contest, from their team's entries in it. */
export function describeContestNextStep({
  bestPlace,
  contest,
  entriesState,
  hasTeam,
  leagueCode,
  myEntries,
  now = new Date(),
  placeByEntryId,
}: {
  bestPlace: ContestEntryPlaceDto | undefined;
  contest: ContestDto;
  entriesState: MyEntriesState;
  hasTeam: boolean;
  leagueCode: string;
  myEntries: readonly ContestEntryDto[] | undefined;
  now?: Date;
  /** Each of the team's live entries' place, which says whether a survivor entry is out. */
  placeByEntryId: ReadonlyMap<string, ContestEntryPlaceDto>;
}): ContestNextStep {
  if (contest.status === ContestStatus.ACTIVE) {
    // Until the entries are known, a pick prompt could point at the wrong entry.
    const picks = hasTeam && entriesState === 'ready' ? describeOpenSlotPicks(leagueCode, contest, myEntries, placeByEntryId) : null;
    return { kind: 'standing', place: bestPlace ?? null, picks };
  }
  if (!areContestEntriesOpen(contest, listedContestStartsAt(contest), now)) {
    return { kind: 'none' };
  }
  if (!hasTeam) {
    return { kind: 'note', note: displayString('page.contests.myEntryCreateTeam') };
  }
  // Until the entries are known, offering to make picks could start a second entry.
  if (entriesState !== 'ready') {
    return { kind: 'note', note: ENTRY_STATE_NOTE[entriesState]() };
  }
  // Whether another entry can start is the API's answer (#2633): it knows the team's entry limit.
  const canEnter = contest.canEnter === true;
  if (myEntries?.length) {
    return { kind: 'entered', canAddEntry: canEnter, edit: describeEditStep(leagueCode, contest, myEntries) };
  }
  if (canEnter) return { kind: 'start' };
  return isContestFull(contest, contestCapacityCount(contest)) ? { kind: 'full' } : { kind: 'none' };
}
