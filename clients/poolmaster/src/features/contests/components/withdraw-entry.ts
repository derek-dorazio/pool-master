import { displayString } from '@poolmaster/contract/display-strings';
import { withdrawContestEntryMutation, getSquaresBoardQueryKey, type ContestDetailDto, type ContestEntrySummaryDto } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { apiWrite } from '@/lib/api-writes';
import { actionOf, type ActionData } from '@/features/shared/ui';
import { contestEntryWriteReads } from '../use-contest-entries';

/** Withdraws one of the viewer's team's entries, with its picks. */
const withdrawEntryWrite = apiWrite(withdrawContestEntryMutation, {
  // A squares board states which entry its viewer claims for, so it is read again too.
  invalidates: (_answer, request) => [...contestEntryWriteReads(request.path.contestId), readsOf(getSquaresBoardQueryKey, { path: { contestId: request.path.contestId } })],
  // The answer names no entry, so the row that was pressed hands over its name.
  saved: (_answer, _request, shown: { entryName: string }) => ({
    title: displayString('page.contests.withdrawEntryDone', { name: shown.entryName }),
    tone: 'success',
  }),
  refused: { fallback: displayString('page.contests.withdrawEntryFailed') },
  // One way: the entry and its picks are gone, so it asks first, naming the entry.
  asks: {
    title: (_request, shown) => displayString('page.contests.withdrawEntryTitle', { name: shown.entryName }),
    sentence: (_request, shown) => displayString('page.contests.withdrawEntryFacts', { name: shown.entryName }),
    confirmLabel: displayString('page.contests.withdrawEntry'),
    tone: 'danger',
  },
  log: { feature: 'withdraw-entry-button', action: 'contestEntry.withdraw' },
});

/**
 * Withdrawing one of the viewer's own entries (#2673), as an action: on its row of the entry list,
 * or in the header of a squares contest, whose entries have no row. Null once the API says it is
 * too late (`canWithdraw`), so it is then not offered. `naming` puts the entry's name in the label,
 * for a header that offers one for each of the team's entries; a row already names its entry.
 */
export function withdrawEntryAction(contest: Pick<ContestDetailDto, 'canWithdraw' | 'id'>, entry: Pick<ContestEntrySummaryDto, 'id' | 'name'>, { naming = false }: { naming?: boolean } = {}): ActionData | null {
  if (!contest.canWithdraw) return null;
  return actionOf.remove({
    action: { write: withdrawEntryWrite, request: { path: { contestId: contest.id, entryId: entry.id } }, shown: { entryName: entry.name } },
    apiAction: 'withdraw',
    label: naming ? displayString('page.contests.withdrawEntryOf', { name: entry.name }) : displayString('page.contests.withdrawEntry'),
    testId: `contest-board-withdraw-entry-${entry.id}`,
  });
}
