/**
 * The jobs that tell live contests their standings (#877, #2849), and the domain event handlers
 * that queue them. A write of an event's results (a round's scores, a settled event or week, a
 * decided game) queues SPORT_EVENT_LIVE_STANDINGS for the event; that job only fans out, queueing
 * one CONTEST_LIVE_STANDINGS per live contest on the event, so no job works across contests or
 * leagues; that job queues one CONTEST_STANDINGS_MOMENT per standings email due and untold (#3069),
 * so each email is sent, and retried, alone. Their handlers are `LiveStandings.queueEventContests`,
 * `LiveStandings.tellContest` and `LiveStandings.tellMoment`, through `live-standings-job-handler.ts`.
 */

import { z } from 'zod';
import { BackgroundJobType, EmailSubjectKind, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { JobRequests } from '../background-jobs/background-job-queue';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';
import type { EmailSubjectByTemplate } from '../email/email-subjects';

export const SportEventLiveStandingsJobPayloadSchema = z.object({
  sportEventId: z.string().min(1),
});
export type SportEventLiveStandingsJobPayload = z.infer<typeof SportEventLiveStandingsJobPayloadSchema>;

export const ContestLiveStandingsJobPayloadSchema = z.object({
  contestId: z.string().min(1),
});
export type ContestLiveStandingsJobPayload = z.infer<typeof ContestLiveStandingsJobPayloadSchema>;

/**
 * One standings email of one contest (#3069): the moment it reports on, as the email is about it
 * (#2418): a round, an event or a week (a contest's Season slot).
 */
export const ContestStandingsMomentJobPayloadSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal(EmailSubjectKind.CONTEST_ROUND), contestId: z.string().min(1), sportEventRoundId: z.string().min(1) }),
  z.object({ kind: z.literal(EmailSubjectKind.CONTEST_EVENT), contestId: z.string().min(1), sportEventId: z.string().min(1) }),
  z.object({ kind: z.literal(EmailSubjectKind.CONTEST_SLOT), contestId: z.string().min(1), contestSeasonSlotId: z.string().min(1) }),
]);
/** What a standings email is about, and the CONTEST_STANDINGS_MOMENT job's payload. */
export type ContestStandingsAbout = z.infer<typeof ContestStandingsMomentJobPayloadSchema>;

/** The moment's own id, whichever kind it is. */
function momentIdOf(about: ContestStandingsAbout): string {
  switch (about.kind) {
    case EmailSubjectKind.CONTEST_ROUND: return about.sportEventRoundId;
    case EmailSubjectKind.CONTEST_EVENT: return about.sportEventId;
    case EmailSubjectKind.CONTEST_SLOT: return about.contestSeasonSlotId;
  }
}

/** The job's payload for a standings email's subject: its ids, and nothing the subject may add. */
function momentPayloadOf(subject: EmailSubjectByTemplate['CONTEST_STANDINGS']): ContestStandingsAbout {
  switch (subject.kind) {
    case EmailSubjectKind.CONTEST_ROUND: return { kind: subject.kind, contestId: subject.contestId, sportEventRoundId: subject.sportEventRoundId };
    case EmailSubjectKind.CONTEST_EVENT: return { kind: subject.kind, contestId: subject.contestId, sportEventId: subject.sportEventId };
    case EmailSubjectKind.CONTEST_SLOT: return { kind: subject.kind, contestId: subject.contestId, contestSeasonSlotId: subject.contestSeasonSlotId };
  }
}

/** Whether two standings emails are about the same moment of the same contest. */
export function sameStandingsAbout(left: ContestStandingsAbout, right: ContestStandingsAbout): boolean {
  return left.kind === right.kind && left.contestId === right.contestId && momentIdOf(left) === momentIdOf(right);
}

/**
 * The job for one event whose results were written. Its dedupe key holds one waiting per event, so
 * a burst of score writes queues one: it reads the event's contests when it runs.
 */
function sportEventLiveStandingsJob(jobs: JobRequests, sportEventId: string): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS, { sportEventId }, {
    dedupeKey: `${BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS}:${sportEventId}`,
  });
}

/**
 * The job for one live contest, due at `runAt`: a buffer after the write that made a moment, when
 * that moment is due. Its dedupe key holds one waiting per contest and minute, so a burst of writes
 * queues one, while a later write (another week settled in the same sitting, which holds the email
 * back to tell both) queues its own, due when that moment is.
 *
 * The minute is rounded up, never down: a moment made mid-minute is due a buffer after it, and a
 * job run before that finds nothing due and, with no sweep to look again, would never send (#2849).
 */
export function contestLiveStandingsJob(jobs: JobRequests, contestId: string, runAt: Date): BackgroundJobRequest {
  const minute = new Date(Math.ceil(runAt.getTime() / 60_000) * 60_000);
  return jobs.request(BackgroundJobType.CONTEST_LIVE_STANDINGS, { contestId }, {
    runAt: minute,
    dedupeKey: `${BackgroundJobType.CONTEST_LIVE_STANDINGS}:${contestId}:${minute.toISOString()}`,
  });
}

/**
 * The job for one standings email, due as soon as its contest's check queued it (#3069). Its
 * dedupe key holds one waiting per contest and moment, so a second check before it ran queues
 * nothing new.
 */
export function contestStandingsMomentJob(jobs: JobRequests, subject: EmailSubjectByTemplate['CONTEST_STANDINGS']): BackgroundJobRequest {
  const about = momentPayloadOf(subject);
  return jobs.request(BackgroundJobType.CONTEST_STANDINGS_MOMENT, about, {
    dedupeKey: `${BackgroundJobType.CONTEST_STANDINGS_MOMENT}:${about.contestId}:${about.kind}:${momentIdOf(about)}`,
  });
}

/**
 * A write of an event's results can finish a round, so it tells the event's live contests their
 * standings once due. A settle says so on its own (`CONTEST_EVENT_STANDINGS_FROZEN`).
 */
export const tellLiveStandingsOnResultsChangedHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_RESULTS_CHANGED> = {
  key: 'tell-live-standings-for-changed-results',
  queues: [BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS],
  jobs: (event, { queue }) => [sportEventLiveStandingsJob(queue, event.sportEventId)],
};

/** A settle froze a contest's standings for an event: a week or an event settled, so the event's live contests hear their standings once due (#2849, #3113). */
export const tellLiveStandingsOnStandingsFrozenHandler: DomainEventHandler<typeof DomainEventType.CONTEST_EVENT_STANDINGS_FROZEN> = {
  key: 'tell-live-standings-for-frozen-standings',
  queues: [BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS],
  jobs: (event, { queue }) => [sportEventLiveStandingsJob(queue, event.sportEventId)],
};

/** A decided game can finish a bracket round, so it tells the event's live contests their standings once due. */
export const tellLiveStandingsOnGameDecidedHandler: DomainEventHandler<typeof DomainEventType.GAME_DECIDED> = {
  key: 'tell-live-standings-for-decided-game',
  queues: [BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS],
  jobs: (event, { queue }) => [sportEventLiveStandingsJob(queue, event.sportEventId)],
};
