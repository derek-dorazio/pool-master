import { displayString } from '@poolmaster/contract/display-strings';
import { contestEntryWriteReads } from './use-contest-entries';
import { leaderboardReads } from './use-contest-leaderboard';

/**
 * What every submit of an entry's picks changes beyond its own answer, whichever screen made it,
 * and what it says once saved: the contest's entries and counts, the viewer's entries and the
 * leaderboards that show a submitted entry are read again. Each screen's submit write adds the
 * read its own answer fills.
 */
export const entrySubmitEffects = {
  invalidates: (_answer: unknown, request: { path: { contestId: string } }) => [...contestEntryWriteReads(request.path.contestId), ...leaderboardReads(request.path.contestId)],
  saved: () => ({ title: displayString('page.contests.picksSubmitted'), tone: 'success' as const }),
};
