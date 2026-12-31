import { queryOptions } from '@tanstack/react-query';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import {
  deleteContestMutation,
  getContestConfigurationOptions,
  getCreateContestMenuQueryKey,
  listContestFinishedYearsQueryKey,
  listCurrentContestsQueryKey,
  listYearFinishedContestsQueryKey,
  openContestMutation,
} from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { apiWrite, askedConsequence } from '@/lib/api-writes';
import { entryWriteReads } from './use-contest-entries';
import { leagueContestReads } from './use-league-contests-query';
import { managedContestReads } from './use-managed-contest-query';

type OpenContestRequest = { path: { id: string; contestId: string } };

/**
 * "Open to league" (#117): the commissioner's one-way release of a draft contest. Members can
 * enter it from then on, and its settings can never change again, so it asks first, wherever it
 * is started: the contest's own page or the "⋯" on its row in the contests list. The question
 * reads what holds the release back from the API (`openBlockedBy`, #2015), the same rule the
 * release itself applies, and is not offered until nothing does.
 */
export const openContestWrite = apiWrite(openContestMutation, {
  invalidates: (_answer, request) => [
    ...leagueContestReads(request.path.id),
    ...managedContestReads(request.path.contestId),
    ...entryWriteReads({ id: request.path.contestId, leagueId: request.path.id }),
  ],
  saved: (answer) => ({ title: displayString('page.contests.openToast', { contest: answer.contest.name }), tone: 'success' }),
  refused: { context: 'contestSetup', fallback: displayString('page.contests.openFailed') },
  asks: {
    title: () => displayString('page.contests.openTitle'),
    confirmLabel: displayString('page.contests.openToLeague'),
    consequence: askedConsequence({
      read: (request: OpenContestRequest) => queryOptions({
        ...getContestConfigurationOptions({ path: request.path }),
        select: (answer) => ({ openBlockedBy: answer.contest.openBlockedBy }),
      }),
      words: ({ openBlockedBy }) => ({
        lead: displayString('page.contests.openDescription'),
        notOffered: openBlockedBy === null ? undefined : enumLabel('ContestOpeningReason', openBlockedBy),
      }),
    }),
  },
  log: { feature: 'open-contest-action', action: 'contest.open' },
});

/**
 * Delete contest: removes a contest that was never opened to the league, for good. The contest's
 * own page and the "⋯" on its row in the contests list both run it, and it asks first.
 */
export const deleteContestWrite = apiWrite(deleteContestMutation, {
  // The request names the contest alone, so the contest lists and Create contest menus the viewer
  // has read are all read again, whichever league they are of.
  invalidates: (_answer, request) => [
    ...managedContestReads(request.path.contestId),
    readsOf(listCurrentContestsQueryKey),
    readsOf(listContestFinishedYearsQueryKey),
    readsOf(listYearFinishedContestsQueryKey),
    readsOf(getCreateContestMenuQueryKey),
  ],
  saved: (_answer, _request, shown: { contestName: string }) => ({ title: displayString('page.contests.deleteToast', { contest: shown.contestName }), tone: 'success' }),
  refused: { fallback: displayString('page.contests.deleteFailed') },
  asks: {
    title: () => displayString('page.contests.deleteTitle'),
    sentence: (_request, shown) => displayString('page.contests.deleteDescription', { contest: shown.contestName }),
    confirmLabel: displayString('page.contests.deleteConfirm'),
    tone: 'danger',
  },
  log: { feature: 'delete-contest', action: 'contest.delete' },
});
