import { displayString } from '@poolmaster/contract/display-strings';
import { useNavigate } from 'react-router';
import { enterContestMutation, getSquaresBoardQueryKey, type ContestDetailDto } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { apiWrite } from '@/lib/api-writes';
import { buildLeagueContestEntryPath } from '@/features/leagues/league-routing';
import { actionOf, type ActionData } from '@/features/shared/ui';
import { contestEntryWriteReads } from '../use-contest-entries';
import { firstEntryAction, type StartEntryAction } from './start-entry-action';

const startEntryWrite = apiWrite(enterContestMutation, {
  // A squares board states which entry its viewer claims for, so it is read again too.
  invalidates: (_answer, request) => [...contestEntryWriteReads(request.path.contestId), readsOf(getSquaresBoardQueryKey, { path: { contestId: request.path.contestId } })],
  saved: () => ({ title: displayString('page.contests.startEntryDone'), tone: 'success' }),
  refused: { fallback: displayString('page.contests.startEntryFailed') },
  log: { feature: 'start-entry-button', action: 'contestEntry.start' },
});

/**
 * The press that starts an entry, for `StartEntryButton` and `useStartEntry`: the write, and the
 * new entry's pick screen once the API has made it.
 */
export function useStartEntryPress(contestId: string, leagueCode: string) {
  const navigate = useNavigate();
  return {
    write: startEntryWrite,
    request: { path: { contestId } },
    then: (answer: { entry: { id: string } }) => void navigate(buildLeagueContestEntryPath(leagueCode, contestId, answer.entry.id)),
  };
}

/** The words on each way in. */
const LABEL: Record<StartEntryAction, string> = {
  'make-picks': displayString('page.contests.listMakeYourPicks'),
  'join-draw': displayString('page.contests.listJoinTheDraw'),
  'add-entry': displayString('page.contests.listCreateAnotherEntry'),
};

/**
 * Starting an entry, as an action a page hands to a shared piece's slot: the viewer's first entry
 * (Make your picks, or Join the draw where a draw deals them), or another one. Null while the API
 * refuses this viewer an entry (`entryRefusal`): the action is then not offered, and the page's
 * notice says why.
 *
 * Use it for: a page header or an empty list, which take `actionOf` data.
 *
 * Do not use it for: a row that still draws its own buttons (`StartEntryButton`).
 */
export function useStartEntry(
  contest: Pick<ContestDetailDto, 'entryRefusal' | 'id' | 'membersPick' | 'myEntryIds'>,
  { leagueCode, testId }: { leagueCode: string; testId: string },
): ActionData | null {
  const action = useStartEntryPress(contest.id, leagueCode);
  if (contest.entryRefusal !== null) return null;
  const apiAction = contest.myEntryIds.length > 0 ? 'add-entry' : firstEntryAction(contest.membersPick);
  return actionOf.runs({ action, apiAction, label: LABEL[apiAction], testId });
}
