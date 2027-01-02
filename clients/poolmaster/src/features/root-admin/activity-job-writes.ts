import { displayString } from '@poolmaster/contract/display-strings';
import { closeActivityJobMutation, retryActivityJobMutation } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { syncFindingReads } from './sync-finding-reads';
import { sportLeagueOverviewReads } from './use-sport-league-overviews';
import { activityReads } from './use-activity';

/** What the question about a job calls it: its name, which the request does not carry. */
type ShownJob = { job: string };

/** What a failed job's retry or close makes stale: Activity, Findings, and the Sports page's count of what needs action. */
const failedJobReads = () => [...activityReads(), ...syncFindingReads(), ...sportLeagueOverviewReads()];

/**
 * Runs a failed job again after a yes (#2432), from its row on Findings and its dialog on Activity.
 * The job keeps its own input and gets its automatic tries again.
 */
export const retryJobWrite = apiWrite(retryActivityJobMutation, {
  invalidates: failedJobReads,
  saved: () => ({ title: displayString('page.rootAdmin.jobRetryQueued'), tone: 'success' }),
  refused: { fallback: displayString('page.rootAdmin.jobNotRetried') },
  asks: {
    title: (_request, { job }: ShownJob) => displayString('page.rootAdmin.jobRetryTitle', { job }),
    sentence: () => displayString('page.rootAdmin.jobRetrySentence'),
    confirmLabel: displayString('page.rootAdmin.jobRetry'),
  },
  log: { feature: 'root-admin-jobs', action: 'job.retry' },
});

/** Closes a failed job without running it again (#3309), which takes it off Findings for good. */
export const closeJobWrite = apiWrite(closeActivityJobMutation, {
  invalidates: failedJobReads,
  saved: () => ({ title: displayString('page.rootAdmin.jobClosed'), tone: 'success' }),
  refused: { fallback: displayString('page.rootAdmin.jobNotClosed') },
  asks: {
    title: (_request, { job }: ShownJob) => displayString('page.rootAdmin.jobCloseTitle', { job }),
    sentence: () => displayString('page.rootAdmin.jobCloseSentence'),
    confirmLabel: displayString('page.rootAdmin.jobClose'),
  },
  log: { feature: 'root-admin-jobs', action: 'job.close' },
});
