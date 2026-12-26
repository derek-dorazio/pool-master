/**
 * The jobs that send one league's commissioner notices (#2850, #3069): their payloads and requests.
 * The commissioner notices sweep queues one LEAGUE_COMMISSIONER_NOTICES job per league due a
 * notice; that job (`CommissionerNotices.noticeLeague`) works out the league's C1, C2, digest and
 * C4 again when it runs and queues one LEAGUE_COMMISSIONER_NOTICE job per notice still due
 * (`CommissionerNotices.sendNotice`), which works it out once more and sends it, so a notice told
 * since sends nothing.
 */

import { z } from 'zod';
import { BackgroundJobType, emailSlotSet, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { JobRequests } from '../background-jobs/background-job-queue';
import { slotSetKey } from '../contest-management/slot-set';
import type { NoticesPageDue } from './commissioner-notices-due';

export const CommissionerNoticesJobPayloadSchema = z.object({
  leagueId: z.string().min(1),
});
export type CommissionerNoticesJobPayload = z.infer<typeof CommissionerNoticesJobPayloadSchema>;

/**
 * The job for one league due a notice. Its dedupe key holds one such job per league still waiting
 * for its first try, so a sweep that finds the league again before it runs queues nothing more.
 */
function commissionerNoticesJob(jobs: JobRequests, leagueId: string): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.LEAGUE_COMMISSIONER_NOTICES, { leagueId }, {
    dedupeKey: `${BackgroundJobType.LEAGUE_COMMISSIONER_NOTICES}:${leagueId}`,
  });
}

/**
 * The most leagues one sweep page reads, active or not (#2825): each page is one unit and one job,
 * and its C1, C2 and digest reads are a fixed handful of statements over at most this many leagues,
 * so a sweep's unit never grows with the number of leagues. 200 keeps each page's told reads small
 * while a platform of a few thousand leagues needs only a few pages.
 */
export const COMMISSIONER_NOTICES_PAGE_SIZE = 200;

export const CommissionerNoticesPageJobPayloadSchema = z.object({
  /** When the sweep that began the chain ran: every page decides what is due at that moment, never a later one. */
  at: z.iso.datetime(),
  /** The page starts after this league, in id order: the last league of the page before. */
  afterLeagueId: z.string().min(1),
});
export type CommissionerNoticesPageJobPayload = z.infer<typeof CommissionerNoticesPageJobPayloadSchema>;

/**
 * The job for the next page of the sweep's active leagues (#2825). Its dedupe key names the sweep's
 * moment and the page's start, so a page run twice queues its next page once.
 */
function commissionerNoticesPageJob(jobs: JobRequests, payload: CommissionerNoticesPageJobPayload): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.COMMISSIONER_NOTICES_PAGE, payload, {
    dedupeKey: `${BackgroundJobType.COMMISSIONER_NOTICES_PAGE}:${payload.at}:${payload.afterLeagueId}`,
  });
}

/**
 * The jobs one sweep page queues (#2825): one LEAGUE_COMMISSIONER_NOTICES job per league due a
 * notice (with `alsoDue`, the leagues due C4 the sweep's first page adds), and the next page's job
 * when this page was full.
 */
export function noticesPageRequests(jobs: JobRequests, at: Date, page: NoticesPageDue, alsoDue: readonly string[] = []): BackgroundJobRequest[] {
  return [
    ...[...new Set([...page.leagueIds, ...alsoDue])].map((leagueId) => commissionerNoticesJob(jobs, leagueId)),
    ...(page.nextAfterLeagueId === null ? [] : [commissionerNoticesPageJob(jobs, { at: at.toISOString(), afterLeagueId: page.nextAfterLeagueId })]),
  ];
}

/** Which notice one LEAGUE_COMMISSIONER_NOTICE job sends (#3069). */
export const CommissionerNoticeOf = {
  /** C1 or C2 on a set of Season slots: which one is worked out as the job runs. */
  SLOT_SET: 'SLOT_SET',
  /** This Monday's weekly digest. */
  WEEKLY_DIGEST: 'WEEKLY_DIGEST',
  /** C4 on one draft contest. */
  CONTEST_NOT_OPEN: 'CONTEST_NOT_OPEN',
} as const;

/**
 * One notice due to one league (#3069): ids only. The league's job queues one per notice, so a
 * notice that fails is sent, and fails, alone.
 */
export const CommissionerNoticeJobPayloadSchema = z.discriminatedUnion('of', [
  z.object({ of: z.literal(CommissionerNoticeOf.SLOT_SET), leagueId: z.string().min(1), seasonSlotIds: z.array(z.string().min(1)).min(1) }),
  z.object({ of: z.literal(CommissionerNoticeOf.WEEKLY_DIGEST), leagueId: z.string().min(1) }),
  z.object({ of: z.literal(CommissionerNoticeOf.CONTEST_NOT_OPEN), leagueId: z.string().min(1), contestId: z.string().min(1) }),
]);
export type CommissionerNoticeJobPayload = z.infer<typeof CommissionerNoticeJobPayloadSchema>;

/**
 * The notice's own subject within its league, for its dedupe key. A slot set has no bound on its
 * slots (a whole season's weeks), so it is named by a digest of the set as its email names it
 * (`emailSlotSet`: sorted, each once), never by the ids themselves, which overran the key's 200
 * characters at four slots and failed the league's job with every notice in it. The same set listed
 * in another order is the same notice (`slotSetKey`, the key the notices group slot sets by).
 */
function noticeKeyOf(notice: CommissionerNoticeJobPayload): string {
  switch (notice.of) {
    case CommissionerNoticeOf.SLOT_SET: return slotSetKey(emailSlotSet(notice.seasonSlotIds));
    case CommissionerNoticeOf.WEEKLY_DIGEST: return notice.of;
    case CommissionerNoticeOf.CONTEST_NOT_OPEN: return notice.contestId;
  }
}

/**
 * The job for one notice due to one league, due as soon as its league's job queued it. Its dedupe
 * key holds one waiting per league and notice, so the next sweep's league job queues nothing more
 * while it waits.
 */
export function commissionerNoticeJob(jobs: JobRequests, notice: CommissionerNoticeJobPayload): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.LEAGUE_COMMISSIONER_NOTICE, notice, {
    dedupeKey: `${BackgroundJobType.LEAGUE_COMMISSIONER_NOTICE}:${notice.leagueId}:${notice.of}:${noticeKeyOf(notice)}`,
  });
}
