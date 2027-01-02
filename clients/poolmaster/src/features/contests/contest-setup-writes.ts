import { displayString } from '@poolmaster/contract/display-strings';
import { createContestMutation, getSquaresBoardQueryKey, setContestCoverageMutation, updateContestConfigurationMutation } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { apiWrite } from '@/lib/api-writes';
import { createContestMenuReads } from './create-contest/use-create-contest-menu-query';
import { contestOfferingReads, contestStartReads } from './use-contest-offerings-query';
import { contestReads } from './use-contest-query';
import { leagueContestReads } from './use-league-contests-query';
import { managedContestReads } from './use-managed-contest-query';

/** Create contest: a new contest in Set up. It shows on the league's lists, and changes what the league can still set up. */
export const createContestWrite = apiWrite(createContestMutation, {
  invalidates: (_answer, { path: { id } }) => [...leagueContestReads(id), ...contestOfferingReads(id), ...createContestMenuReads(id)],
  saved: ({ contest }) => ({ title: displayString('page.contests.createDone', { name: contest.name }), tone: 'success' }),
  refused: { context: ['contestSetup'], fallback: displayString('page.contests.createFailed') },
  log: { feature: 'create-contest-page', action: 'contest.create' },
});

/** Edit contest: the name, the rules and the scoring of a contest in Set up, in one write (#2626). */
export const saveContestSetupWrite = apiWrite(updateContestConfigurationMutation, {
  invalidates: (_answer, { path: { contestId, id } }) => [...leagueContestReads(id), ...contestReads(contestId), ...managedContestReads(contestId)],
  refused: { context: ['contestSetup'], fallback: displayString('page.contests.editSaveFailed') },
  log: { feature: 'edit-contest-page', action: 'contest.save' },
});

/** Change event: moves a contest in Set up to another start of its contest type. What it covers shows on the contest, its league's lists and each contest's starts. */
export const changeContestStartWrite = apiWrite(setContestCoverageMutation, {
  invalidates: (_answer, { path: { contestId, id } }) => [
    ...contestStartReads(id),
    ...leagueContestReads(id),
    ...contestReads(contestId),
    ...managedContestReads(contestId),
  ],
  saved: () => ({ title: displayString('page.contests.changeEventDone'), tone: 'success' }),
  refused: { context: ['contestEvents', 'contestSetup'], fallback: displayString('page.contests.changeEventFailed') },
  log: { feature: 'change-contest-event-dialog', action: 'contest.event.change' },
});

/** Change boxes per team: an open squares contest's box limit. The board carries it, so the board is read again with the contest. */
export const changeBoxLimitWrite = apiWrite(updateContestConfigurationMutation, {
  invalidates: (_answer, { path: { contestId } }) => [
    ...contestReads(contestId),
    ...managedContestReads(contestId),
    readsOf(getSquaresBoardQueryKey, { path: { contestId } }),
  ],
  refused: { fallback: displayString('page.contests.boxLimitFailed') },
  log: { feature: 'squares-box-limit-dialog', action: 'contest.boxLimit' },
});
