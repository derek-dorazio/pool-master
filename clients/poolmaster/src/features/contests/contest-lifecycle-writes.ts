import { queryOptions } from '@tanstack/react-query';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import {
  deleteContestMutation,
  getContestConfigurationOptions,
  getCreateContestMenuQueryKey,
  listContestFinishedYearsQueryKey,
  getLeagueHomeContestsQueryKey,
  listCurrentContestsQueryKey,
  listYearFinishedContestsQueryKey,
  openContestMutation,
  runContestDrawMutation,
} from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { apiWrite, askedConsequence } from '@/lib/api-writes';
import { contestEntryWriteReads, entryWriteReads } from './use-contest-entries';
import { leagueContestReads } from './use-league-contests-query';
import { managedContestReads } from './use-managed-contest-query';
import { selectionStateReads } from './use-selection-state';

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
    readsOf(getLeagueHomeContestsQueryKey),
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

/**
 * Run draw: the commissioner's one-way deal of a random-draw contest. It deals every entry its
 * picks, enters them all and closes entries, and there is no undo, so it asks first. The question
 * is told `shown`, the entries and the picks each is dealt, in the words of the contest's sport.
 */
export const runDrawWrite = apiWrite(runContestDrawMutation, {
  // The draw submits every entry with its dealt picks, closes entries and reveals them, so every
  // entry's room, the entry list and the standings all change. Its request names the contest alone.
  invalidates: (_answer, { path: { contestId } }) => [
    ...selectionStateReads(contestId),
    ...contestEntryWriteReads(contestId),
    ...managedContestReads(contestId),
    readsOf(listCurrentContestsQueryKey),
  ],
  saved: () => ({ title: displayString('page.contests.statusDrawHasRun'), tone: 'success' }),
  refused: { fallback: displayString('page.contests.drawFailed') },
  asks: {
    title: () => displayString('page.contests.drawTitle'),
    sentence: (_request, { entries, picks }: { entries: string; picks: string }) => displayString('page.contests.drawDescription', { entries, picks }),
    confirmLabel: displayString('page.contests.drawRun'),
  },
  log: { feature: 'run-draw', action: 'contest.draw' },
});
