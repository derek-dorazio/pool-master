/**
 * Static data: the job schedule definitions (#4529). What each schedule IS, one entry per
 * `JobSchedule`, loaded by the static adapter (`staticDefinitionReader`) and read through
 * `JobScheduleDefinitionReader`. Read `README.md` beside this file before changing it.
 *
 * - Belongs here: which job types a schedule queues on its runs, its chain's jobs included.
 * - Does not belong here: how often a schedule runs, which is system tuning (`SystemConfig`), and
 *   the sweep itself, which is code.
 * - To add a schedule: add the member to `JobSchedule`, its entry here, and give the sweep its
 *   door at the composition root (`scheduleJobs`). A sweep that queues a type its entry does not
 *   list is refused by that door when it runs.
 *
 * `as const`, so a job type's definition can only name a schedule that lists it
 * (`JobScheduleQueueing`).
 *
 * Do not import this list's value. Only the composition root does, to hand it to the adapter.
 */
import { BackgroundJobType, JobSchedule } from '@poolmaster/contract';
import type { JobScheduleDefinition } from '../job-schedule-definition';

export const JOB_SCHEDULE_DEFINITIONS = {
  [JobSchedule.SYNC_TICK]: {
    code: JobSchedule.SYNC_TICK,
    description: "The sync tick: each minute it queues the provider syncs that are due and each provider's findings check.",
    queues: [BackgroundJobType.SYNC_LEAGUE_EVENTS, BackgroundJobType.SYNC_EVENT_FIELD, BackgroundJobType.SYNC_EVENT_SCORES, BackgroundJobType.SYNC_LEAGUE_ROSTER, BackgroundJobType.SYNC_EVENT_BOX_SCORES, BackgroundJobType.CHECK_PROVIDER_FINDINGS],
  },
  [JobSchedule.SQUARES_AUTO_DRAW]: {
    code: JobSchedule.SQUARES_AUTO_DRAW,
    description: 'The squares automatic draw sweep: it queues a draw for every board past its lock and still undrawn.',
    queues: [BackgroundJobType.DRAW_SQUARES_BOARD],
  },
  [JobSchedule.SWEEPSTAKES_AUTO_DRAW]: {
    code: JobSchedule.SWEEPSTAKES_AUTO_DRAW,
    description: 'The Sweepstakes automatic draw sweep: it queues a draw for every Sweepstakes past its lock and still undrawn.',
    queues: [BackgroundJobType.DRAW_SWEEPSTAKES],
  },
  [JobSchedule.CHAMPIONSHIP_YEAR_CHECK]: {
    code: JobSchedule.CHAMPIONSHIP_YEAR_CHECK,
    description: 'The championship year check: it queues a check of every year past its settle date.',
    queues: [BackgroundJobType.CHECK_CHAMPIONSHIP_YEAR],
  },
  [JobSchedule.EVENT_LIFECYCLE]: {
    code: JobSchedule.EVENT_LIFECYCLE,
    description: 'The event lifecycle sweep: it queues the go-live of each event whose start has come.',
    queues: [BackgroundJobType.ACTIVATE_EVENT_CONTESTS],
  },
  [JobSchedule.SPORT_EVENT_AUTO_RELEASE]: {
    code: JobSchedule.SPORT_EVENT_AUTO_RELEASE,
    description: 'The automatic release sweep: it queues the release of each synced draft event that is ready.',
    queues: [BackgroundJobType.RELEASE_SPORT_EVENT],
  },
  [JobSchedule.ENTRY_REMINDERS]: {
    code: JobSchedule.ENTRY_REMINDERS,
    description: 'The entry reminder sweep: it queues a check of each contest whose next reminder check has come.',
    queues: [BackgroundJobType.CONTEST_ENTRY_REMINDERS],
  },
  [JobSchedule.DRAFT_EVENT_NOTICES]: {
    code: JobSchedule.DRAFT_EVENT_NOTICES,
    description: "The draft event notices sweep: it queues today's warning for each draft event close to its start.",
    queues: [BackgroundJobType.SPORT_EVENT_STILL_DRAFT_EMAILS],
  },
  [JobSchedule.PLAN_PREVIEW_NOTICES]: {
    code: JobSchedule.PLAN_PREVIEW_NOTICES,
    description: "The Premium preview notices sweep: it queues each league's reminder, and the move to Free while a preview has ended.",
    queues: [BackgroundJobType.LEAGUE_PLAN_PREVIEW_ENDING_EMAILS, BackgroundJobType.MOVE_ENDED_PLANS_TO_FREE],
  },
  [JobSchedule.COMMISSIONER_NOTICES]: {
    code: JobSchedule.COMMISSIONER_NOTICES,
    description: "The commissioner notices sweep, and the jobs of its chain: each league's notices, the next page of leagues, and each notice.",
    queues: [BackgroundJobType.LEAGUE_COMMISSIONER_NOTICES, BackgroundJobType.COMMISSIONER_NOTICES_PAGE, BackgroundJobType.LEAGUE_COMMISSIONER_NOTICE],
  },
  [JobSchedule.MEMBER_JOINED_NOTICES]: {
    code: JobSchedule.MEMBER_JOINED_NOTICES,
    description: "The member joined notices sweep: it queues each league's next-day email of who joined.",
    queues: [BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAILS],
  },
  [JobSchedule.FINAL_BOX_SCORE_WAIT]: {
    code: JobSchedule.FINAL_BOX_SCORE_WAIT,
    description: "The final box score wait: a job that waits on its Games' final box scores asks for their read on every look, until they are in or it stops waiting.",
    queues: [BackgroundJobType.SYNC_EVENT_BOX_SCORES],
  },
} as const satisfies Record<JobSchedule, JobScheduleDefinition>;
