import { displayString } from '@poolmaster/contract/display-strings';
import { ContestEntryStatus, ContestStatus } from '@poolmaster/contract';
import type { ContestEntryPlaceDto, ContestSummaryDto, MyContestEntrySummaryDto } from '@/lib/api';
import {
  buildLeagueContestEntryPath,
  buildLeagueContestPath,
} from '@/features/leagues/league-routing';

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
 * - `entered`: in it and open, Edit picks (or Finish your picks), and Add entry while the team has entries left
 * - `standing`: live, the place of the viewer's best entry when they have one, and in a contest
 *   picked week by week, the pick screen of the week taking picks now (`openPickSlot`, #2641)
 * - `none`: set up, or closed and not yet live, so nothing to do here
 * - `note`: the viewer can't act yet: no team, or their entries are still loading or failed
 */
export type ContestNextStep =
  | { kind: 'start' }
  | { kind: 'entered'; canAddEntry: boolean; edit: EntryEditStep }
  | { kind: 'standing'; place: ContestEntryPlaceDto | null; picks: EntryEditStep | null }
  | { kind: 'none' }
  | { kind: 'note'; note: string };

/** The one entry's pick screen, or the contest page, where each of the team's entries has its ✎, when it has more than one. */
function picksPathOf(leagueCode: string, contestId: string, myEntries: readonly MyContestEntrySummaryDto[]): string {
  const onlyEntry = myEntries.length === 1 ? myEntries[0] : undefined;
  return onlyEntry
    ? buildLeagueContestEntryPath(leagueCode, contestId, onlyEntry.id)
    : buildLeagueContestPath(leagueCode, contestId);
}

/**
 * Where an entered viewer edits: their one entry's pick screen, or the contest page, where each
 * of their entries has its ✎, when they have more than one (#1763). Whether an entry's picks are
 * in is the API's answer (`status`, for the slot the contest's pages open on).
 */
function describeEditStep(leagueCode: string, contestId: string, myEntries: readonly MyContestEntrySummaryDto[]): EntryEditStep {
  const label = myEntries.some((entry) => entry.status === ContestEntryStatus.SUBMITTED) ? displayString('page.contests.myEntryEditPicks') : displayString('page.contests.myEntryFinishPicks');
  return { label, to: picksPathOf(leagueCode, contestId, myEntries) };
}

/**
 * The pick screen of the slot a live contest picked week by week takes picks on now, as the API
 * names it on each of the team's entries (`openPickSlot`, #2641): Edit picks once one of them has
 * submitted it, else "Make week 5 picks" (Finish your picks for a slot with no week). Null while
 * no entry is asked for picks: no slot takes them, or the team has no entry still in.
 */
export function describeOpenSlotPicks(
  leagueCode: string,
  contestId: string,
  myEntries: readonly MyContestEntrySummaryDto[],
): EntryEditStep | null {
  const asked = myEntries.flatMap((entry) => (entry.openPickSlot === null ? [] : [{ entry, slot: entry.openPickSlot }]));
  const first = asked.at(0);
  if (first === undefined) return null;
  const slot = first.slot;
  const isSubmitted = asked.some((each) => each.slot.status === ContestEntryStatus.SUBMITTED);
  const label = isSubmitted
    ? displayString('page.contests.myEntryEditPicks')
    : slot.weekNumber === null ? displayString('page.contests.myEntryFinishPicks') : displayString('page.contests.myEntryMakeWeekPicks', { week: slot.weekNumber });
  return { label, to: picksPathOf(leagueCode, contestId, asked.map((each) => each.entry)) };
}

/** What the viewer can do next in a current contest, from their team's entries in it. */
export function describeContestNextStep({
  contest,
  entriesState,
  hasTeam,
  leagueCode,
  mine,
}: {
  contest: Pick<ContestSummaryDto, 'id' | 'status' | 'entriesOpen'>;
  entriesState: MyEntriesState;
  hasTeam: boolean;
  leagueCode: string;
  /** The team's entries in the contest, each with its place, as the API answers them (#3317). */
  mine: readonly MyContestEntrySummaryDto[];
}): ContestNextStep {
  if (contest.status === ContestStatus.ACTIVE) {
    // Until the entries are known, a pick prompt could point at the wrong entry.
    const picks = hasTeam && entriesState === 'ready' ? describeOpenSlotPicks(leagueCode, contest.id, mine) : null;
    // Which entry's place the contest's row shows is the API's answer (`isContestBest`, #3317).
    return { kind: 'standing', place: mine.find((entry) => entry.isContestBest)?.place ?? null, picks };
  }
  // Whether the contest takes entries now is the API's answer (#2881).
  if (!contest.entriesOpen) {
    return { kind: 'none' };
  }
  if (!hasTeam) {
    return { kind: 'note', note: displayString('page.contests.myEntryCreateTeam') };
  }
  // Until the entries are known, offering to make picks could start a second entry.
  if (entriesState !== 'ready') {
    return { kind: 'note', note: ENTRY_STATE_NOTE[entriesState]() };
  }
  if (mine.length) {
    // Whether the team has entries left is the API's answer (#2633): it knows the team's entry limit.
    return { kind: 'entered', canAddEntry: mine.some((entry) => entry.canAddEntry), edit: describeEditStep(leagueCode, contest.id, mine) };
  }
  // Whether the contest is full is not a list's to say (#3980): the page the entry starts on says so.
  return { kind: 'start' };
}
