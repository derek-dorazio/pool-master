import { expect } from '@jest/globals';
import { BackgroundJobTypeOrder, compareByEnumOrder } from '@poolmaster/contract';
import {
  activityAttention,
  BackgroundJobFinalFailure,
  JobItemKind,
  JobItemsRun,
  BackgroundJobKind,
  BackgroundJobStep,
  initialBackgroundJobStep,
  BackgroundJobRerunBy,
  BackgroundJobStatus,
  BackgroundJobType,
  backgroundJobTypesNeedingAdmin,
  backgroundJobTypesReplacedByNextRun,
  JobSchedule,
  JobStartedAs,
  JobTrigger,
  providerSyncJobTypes,
  whoRerunsFailedJob,
  type BackgroundJobOutcome,
  type BackgroundJobOutcomeWithItems,
  type BackgroundJobTypeCommittingMoreThanOnce,
  type BackgroundJobTypeDefinition,
  type BackgroundJobTypeDefinitionOf,
  type BackgroundJobTypeWithClaimedItems,
  type BackgroundJobTypeNeedingAdmin,
  type BackgroundJobTypeWithItems,
} from '@poolmaster/shared/domain';
import type { BackgroundJobPayload } from '../../../packages/core-api/src/modules/background-jobs/background-job-payloads';
import type { BackgroundJobHandlers, BackgroundJobOutcomeOf, InParts, OneCommitJobHandler } from '../../../packages/core-api/src/modules/background-jobs/background-job-runner';
import type { WithItems } from '../../../packages/core-api/src/modules/background-jobs/job-with-items';
import { backgroundJobTypeDefinitions } from '../../support/background-job-type-definitions';
import { jobScheduleDefinitions } from '../../../packages/core-api/src/composition/definitions';

const DEFINITIONS = backgroundJobTypeDefinitions.allDefinitions();

/** Compiles only while `Actual` is `true`. */
type Holds<Actual extends true> = Actual;

describe('the background job type definitions, read through their reader (#4422)', () => {
  it('answers one definition for every job type, in the job types\' declared order', () => {
    expect(DEFINITIONS.map((definition) => definition.code)).toEqual(Object.values(BackgroundJobType).sort(compareByEnumOrder(BackgroundJobTypeOrder)));
  });

  it('answers each job type with the definition carrying that type\'s own code and a description', () => {
    for (const type of Object.values(BackgroundJobType)) {
      const definition = backgroundJobTypeDefinitions.definitionOf(type);
      expect(definition.code).toBe(type);
      expect(definition.description.length).toBeGreaterThan(0);
    }
  });

  it('has the five feed syncs, and no other type, record provider sync runs, so a rating backfill gives way to them and a given-up one fails its runs', () => {
    expect([...providerSyncJobTypes(DEFINITIONS)].sort()).toEqual([
      BackgroundJobType.SYNC_EVENT_BOX_SCORES,
      BackgroundJobType.SYNC_EVENT_FIELD,
      BackgroundJobType.SYNC_EVENT_SCORES,
      BackgroundJobType.SYNC_LEAGUE_EVENTS,
      BackgroundJobType.SYNC_LEAGUE_ROSTER,
    ]);
  });

  it('calls every type that records sync runs a SYNC on Activity', () => {
    expect(DEFINITIONS.filter((definition) => definition.recordsSyncRuns).map((definition) => definition.kind)).toEqual(Array<BackgroundJobKind>(5).fill(BackgroundJobKind.SYNC));
  });

  it('puts a settle that failed for good on Findings and a feed sync not, and every type under exactly one of the two', () => {
    const needingAdmin = backgroundJobTypesNeedingAdmin(DEFINITIONS);
    const replaced = backgroundJobTypesReplacedByNextRun(DEFINITIONS);

    expect(needingAdmin).toContain(BackgroundJobType.SETTLE_GAME_CONTEST);
    expect(replaced).toContain(BackgroundJobType.SYNC_EVENT_SCORES);
    expect([...needingAdmin, ...replaced].sort()).toEqual(Object.values(BackgroundJobType).sort());
  });

  it('opens Activity on failed jobs and jobs that completed with item errors, every type of the SYNC kind and the jobs a person started', () => {
    const attention = activityAttention(DEFINITIONS);

    expect(attention.statuses).toEqual([BackgroundJobStatus.FAILED, BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS]);
    expect(attention.triggers).toEqual([JobTrigger.ADMIN, JobTrigger.COMMISSIONER]);
    expect([...attention.types].sort()).toEqual([
      BackgroundJobType.BACKFILL_RATING_BOX_SCORES,
      BackgroundJobType.CHECK_PROVIDER_FINDINGS,
      BackgroundJobType.REMAP_PROVIDER,
      BackgroundJobType.RESOLVE_MAPPED_PARTICIPANT_FINDINGS,
      BackgroundJobType.SYNC_EVENT_BOX_SCORES,
      BackgroundJobType.SYNC_EVENT_FIELD,
      BackgroundJobType.SYNC_EVENT_SCORES,
      BackgroundJobType.SYNC_LEAGUE_EVENTS,
      BackgroundJobType.SYNC_LEAGUE_ROSTER,
      BackgroundJobType.VALUE_SYNCED_FIELD,
    ]);
  });

  it('knows at compile time which types need a root admin, so a type\'s subject follows its definition', () => {
    // Each line stops compiling when the list loses its literal facts (`as const`).
    const settles: Holds<typeof BackgroundJobType.SETTLE_GAME_CONTEST extends BackgroundJobTypeNeedingAdmin ? true : false> = true;
    const syncsDoNot: Holds<typeof BackgroundJobType.SYNC_EVENT_SCORES extends BackgroundJobTypeNeedingAdmin ? false : true> = true;

    expect([settles, syncsDoNot]).toEqual([true, true]);
  });
});

describe('what each job type says of its items and of running it again (#4476)', () => {
  const codes = (where: (definition: BackgroundJobTypeDefinition) => boolean) => DEFINITIONS.filter(where).map((definition) => definition.code).sort();

  it('says every job type is safe to run again', () => {
    expect(DEFINITIONS.map((definition) => definition.safeToRerun)).toEqual(Array<true>(DEFINITIONS.length).fill(true));
  });

  it('gives items to a league\'s events sync, whose parts each answer for a Season, and to a slot\'s settle, whose contests are each a claimed item, and to no other type yet', () => {
    expect(codes((definition) => definition.items !== JobItemKind.NONE)).toEqual([BackgroundJobType.SETTLE_SLOT_CONTESTS, BackgroundJobType.SYNC_LEAGUE_EVENTS]);
    expect(codes((definition) => definition.itemsRun !== null)).toEqual([BackgroundJobType.SETTLE_SLOT_CONTESTS]);
  });

  it('has the three types that run in parts and the one with claimed items, and no other, commit more than once', () => {
    expect(codes((definition) => definition.commitsMoreThanOnce)).toEqual([
      BackgroundJobType.CHECK_PROVIDER_FINDINGS,
      BackgroundJobType.REMAP_PROVIDER,
      BackgroundJobType.SETTLE_SLOT_CONTESTS,
      BackgroundJobType.SYNC_LEAGUE_EVENTS,
    ]);
  });

  it('gives every type with items more than one commit, so an item that failed leaves the others saved', () => {
    expect(DEFINITIONS.filter((definition) => definition.items !== JobItemKind.NONE && !definition.commitsMoreThanOnce)).toEqual([]);
  });

  it('has a person run a failed remap again, a schedule run again the work its next pass still finds, and the queue retry the rest', () => {
    expect(codes((definition) => definition.rerunBy === BackgroundJobRerunBy.STARTER)).toEqual([BackgroundJobType.REMAP_PROVIDER]);
    expect(codes((definition) => definition.rerunBy === BackgroundJobRerunBy.SCHEDULE)).toEqual([
      BackgroundJobType.CHECK_CHAMPIONSHIP_YEAR,
      BackgroundJobType.CHECK_PROVIDER_FINDINGS,
      BackgroundJobType.COMMISSIONER_NOTICES_PAGE,
      BackgroundJobType.CONTEST_ENTRY_REMINDERS,
      BackgroundJobType.DRAW_SQUARES_BOARD,
      BackgroundJobType.DRAW_SWEEPSTAKES,
      BackgroundJobType.LEAGUE_COMMISSIONER_NOTICE,
      BackgroundJobType.LEAGUE_COMMISSIONER_NOTICES,
      BackgroundJobType.LEAGUE_PLAN_PREVIEW_ENDING_EMAILS,
      BackgroundJobType.MOVE_ENDED_PLANS_TO_FREE,
      BackgroundJobType.SPORT_EVENT_STILL_DRAFT_EMAILS,
      BackgroundJobType.SYNC_EVENT_BOX_SCORES,
      BackgroundJobType.SYNC_EVENT_FIELD,
      BackgroundJobType.SYNC_EVENT_SCORES,
      BackgroundJobType.SYNC_LEAGUE_EVENTS,
      BackgroundJobType.SYNC_LEAGUE_ROSTER,
    ].sort());
    expect(codes((definition) => definition.rerunBy === BackgroundJobRerunBy.QUEUE)).toHaveLength(DEFINITIONS.length - 17);
  });

  it('has a later run replace the final failure of every type its schedule runs again, so none of them waits on Findings for a root admin', () => {
    const replaced = codes((definition) => definition.finalFailure === BackgroundJobFinalFailure.NEXT_RUN_REPLACES);
    const scheduled = codes((definition) => definition.rerunBy === BackgroundJobRerunBy.SCHEDULE);

    expect(scheduled.filter((code) => !replaced.includes(code))).toEqual([]);
  });

  it('has the sync tick run all five feed syncs again', () => {
    const rerunBy = Object.fromEntries(DEFINITIONS.filter((definition) => definition.recordsSyncRuns).map((definition) => [definition.code, [definition.rerunBy, definition.schedules]]));

    expect(rerunBy).toEqual({
      [BackgroundJobType.SYNC_EVENT_FIELD]: [BackgroundJobRerunBy.SCHEDULE, [JobSchedule.SYNC_TICK]],
      [BackgroundJobType.SYNC_EVENT_SCORES]: [BackgroundJobRerunBy.SCHEDULE, [JobSchedule.SYNC_TICK]],
      [BackgroundJobType.SYNC_LEAGUE_EVENTS]: [BackgroundJobRerunBy.SCHEDULE, [JobSchedule.SYNC_TICK]],
      [BackgroundJobType.SYNC_EVENT_BOX_SCORES]: [BackgroundJobRerunBy.SCHEDULE, [JobSchedule.SYNC_TICK, JobSchedule.FINAL_BOX_SCORE_WAIT]],
      [BackgroundJobType.SYNC_LEAGUE_ROSTER]: [BackgroundJobRerunBy.SCHEDULE, [JobSchedule.SYNC_TICK]],
    });
  });

  it('has every type a schedule runs again name every schedule that queues it, and every other type name none', () => {
    const queueing = (type: BackgroundJobType) => jobScheduleDefinitions.allDefinitions().filter((schedule) => schedule.queues.includes(type)).map((schedule) => schedule.code);
    const named = Object.fromEntries(DEFINITIONS.map((definition) => [definition.code, [...definition.schedules].sort()]));

    expect(named).toEqual(Object.fromEntries(DEFINITIONS.map((definition) => [definition.code, definition.rerunBy === BackgroundJobRerunBy.SCHEDULE ? queueing(definition.code).sort() : []])));
    expect(DEFINITIONS.filter((definition) => definition.rerunBy === BackgroundJobRerunBy.SCHEDULE && definition.schedules.length === 0).map((definition) => definition.code)).toEqual([]);
  });

  it('has only the box score read queued by a second schedule, the wait of a job for its final box scores', () => {
    const twice = DEFINITIONS.filter((definition) => definition.schedules.length > 1).map((definition) => [definition.code, definition.schedules]);

    expect(twice).toEqual([[BackgroundJobType.SYNC_EVENT_BOX_SCORES, [JobSchedule.SYNC_TICK, JobSchedule.FINAL_BOX_SCORE_WAIT]]]);
  });

  it.each([
    [BackgroundJobType.SYNC_EVENT_FIELD],
    [BackgroundJobType.SYNC_EVENT_SCORES],
    [BackgroundJobType.SYNC_LEAGUE_EVENTS],
  ] as const)('leaves a failed %s to the sync tick when the tick queued it, to the person who asked for it now, and to the queue when it followed a change', (type) => {
    const definition = backgroundJobTypeDefinitions.definitionOf(type);

    expect(Object.values(JobStartedAs).map((startedAs) => [startedAs, whoRerunsFailedJob(definition, startedAs)])).toEqual([
      [JobStartedAs.SCHEDULE_RUN, BackgroundJobRerunBy.SCHEDULE],
      [JobStartedAs.OWN_REQUEST, BackgroundJobRerunBy.STARTER],
      [JobStartedAs.FOLLOW_UP, BackgroundJobRerunBy.QUEUE],
    ]);
  });

  it.each([
    [BackgroundJobRerunBy.QUEUE, JobStartedAs.SCHEDULE_RUN, BackgroundJobRerunBy.QUEUE],
    [BackgroundJobRerunBy.QUEUE, JobStartedAs.OWN_REQUEST, BackgroundJobRerunBy.QUEUE],
    [BackgroundJobRerunBy.QUEUE, JobStartedAs.FOLLOW_UP, BackgroundJobRerunBy.QUEUE],
    [BackgroundJobRerunBy.SCHEDULE, JobStartedAs.SCHEDULE_RUN, BackgroundJobRerunBy.SCHEDULE],
    [BackgroundJobRerunBy.SCHEDULE, JobStartedAs.OWN_REQUEST, BackgroundJobRerunBy.STARTER],
    [BackgroundJobRerunBy.SCHEDULE, JobStartedAs.FOLLOW_UP, BackgroundJobRerunBy.QUEUE],
    [BackgroundJobRerunBy.STARTER, JobStartedAs.SCHEDULE_RUN, BackgroundJobRerunBy.STARTER],
    [BackgroundJobRerunBy.STARTER, JobStartedAs.OWN_REQUEST, BackgroundJobRerunBy.STARTER],
    [BackgroundJobRerunBy.STARTER, JobStartedAs.FOLLOW_UP, BackgroundJobRerunBy.STARTER],
  ] as const)('has a failed job of a type rerun by %s, started as %s, run again by %s', (rerunBy, startedAs, expected) => {
    expect(whoRerunsFailedJob({ rerunBy }, startedAs)).toBe(expected);
  });

  it('knows at compile time which types have items and which commit more than once, so a handler\'s shape follows its definition', () => {
    // Each line stops compiling when the definitions lose their literal facts, or the handler registry stops reading them.
    const leagueEventsHasItems: Holds<typeof BackgroundJobType.SYNC_LEAGUE_EVENTS extends BackgroundJobTypeWithItems ? true : false> = true;
    const settleHasNone: Holds<typeof BackgroundJobType.SETTLE_GAME_CONTEST extends BackgroundJobTypeWithItems ? false : true> = true;
    const remapCommitsMoreThanOnce: Holds<typeof BackgroundJobType.REMAP_PROVIDER extends BackgroundJobTypeCommittingMoreThanOnce ? true : false> = true;
    const settleCommitsOnce: Holds<typeof BackgroundJobType.SETTLE_GAME_CONTEST extends BackgroundJobTypeCommittingMoreThanOnce ? false : true> = true;
    const itemsAnswerOnlyWhereTheTypeHasThem: Holds<BackgroundJobOutcomeOf<typeof BackgroundJobType.SYNC_LEAGUE_EVENTS> extends BackgroundJobOutcomeWithItems ? true : false> = true;
    const noItemsAnswerElsewhere: Holds<BackgroundJobOutcomeOf<typeof BackgroundJobType.SETTLE_GAME_CONTEST> extends BackgroundJobOutcome ? true : false> = true;
    const aTypeWithoutItemsCannotAnswerThem: Holds<BackgroundJobOutcomeWithItems extends BackgroundJobOutcomeOf<typeof BackgroundJobType.SETTLE_GAME_CONTEST> ? false : true> = true;
    const partsExactlyWhereItCommitsMoreThanOnce: Holds<BackgroundJobHandlers[typeof BackgroundJobType.REMAP_PROVIDER] extends InParts<BackgroundJobPayload<typeof BackgroundJobType.REMAP_PROVIDER>> ? true : false> = true;
    const oneCommitElsewhere: Holds<BackgroundJobHandlers[typeof BackgroundJobType.SETTLE_GAME_CONTEST] extends OneCommitJobHandler<BackgroundJobPayload<typeof BackgroundJobType.SETTLE_GAME_CONTEST>> ? true : false> = true;

    expect([leagueEventsHasItems, settleHasNone, remapCommitsMoreThanOnce, settleCommitsOnce, itemsAnswerOnlyWhereTheTypeHasThem, noItemsAnswerElsewhere, aTypeWithoutItemsCannotAnswerThem, partsExactlyWhereItCommitsMoreThanOnce, oneCommitElsewhere]).toHaveLength(9);
  });

  it('knows at compile time which types have claimed items, so such a type takes a list, item and close handler and no other type can', () => {
    const slotSettleHasClaimedItems: Holds<typeof BackgroundJobType.SETTLE_SLOT_CONTESTS extends BackgroundJobTypeWithClaimedItems ? true : false> = true;
    const leagueEventsHasNone: Holds<typeof BackgroundJobType.SYNC_LEAGUE_EVENTS extends BackgroundJobTypeWithClaimedItems ? false : true> = true;
    const listItemCloseWhereTheTypeHasThem: Holds<BackgroundJobHandlers[typeof BackgroundJobType.SETTLE_SLOT_CONTESTS] extends WithItems<BackgroundJobPayload<typeof BackgroundJobType.SETTLE_SLOT_CONTESTS>> ? true : false> = true;
    const noOneCommitHandlerThere: Holds<OneCommitJobHandler<BackgroundJobPayload<typeof BackgroundJobType.SETTLE_SLOT_CONTESTS>> extends BackgroundJobHandlers[typeof BackgroundJobType.SETTLE_SLOT_CONTESTS] ? false : true> = true;
    const noPartsThere: Holds<typeof BackgroundJobType.SETTLE_SLOT_CONTESTS extends BackgroundJobTypeCommittingMoreThanOnce ? false : true> = true;
    const noListItemCloseElsewhere: Holds<WithItems<BackgroundJobPayload<typeof BackgroundJobType.SETTLE_GAME_CONTEST>> extends BackgroundJobHandlers[typeof BackgroundJobType.SETTLE_GAME_CONTEST] ? false : true> = true;

    expect([slotSettleHasClaimedItems, leagueEventsHasNone, listItemCloseWhereTheTypeHasThem, noOneCommitHandlerThere, noPartsThere, noListItemCloseElsewhere]).toHaveLength(6);
  });

  it('does not compile a definition whose claimed items run in turn, or one that names claimed items and one commit: neither path is built', () => {
    const together: BackgroundJobTypeDefinitionOf<typeof BackgroundJobType.SETTLE_SLOT_CONTESTS>['itemsRun'] = JobItemsRun.TOGETHER;
    // @ts-expect-error items that run in turn are a stated exception the runner has no path for yet (#4493).
    const inTurn: BackgroundJobTypeDefinitionOf<typeof BackgroundJobType.SETTLE_SLOT_CONTESTS>['itemsRun'] = JobItemsRun.IN_TURN;
    const oneCommitRefused: Holds<Extract<BackgroundJobTypeDefinitionOf<typeof BackgroundJobType.SETTLE_SLOT_CONTESTS>, { itemsRun: typeof JobItemsRun.TOGETHER }>['commitsMoreThanOnce'] extends true ? true : false> = true;

    expect([together, inTurn, oneCommitRefused]).toEqual([JobItemsRun.TOGETHER, JobItemsRun.IN_TURN, true]);
  });

  it('gives every type with claimed items a first step of LIST and every other type none', () => {
    expect(DEFINITIONS.filter((definition) => initialBackgroundJobStep(definition) !== null).map((definition) => [definition.code, initialBackgroundJobStep(definition)]))
      .toEqual([[BackgroundJobType.SETTLE_SLOT_CONTESTS, BackgroundJobStep.LIST]]);
  });

  it('does not compile a definition that is not safe to run again: the path for one is not built', () => {
    const safe: BackgroundJobTypeDefinition['safeToRerun'] = true;
    // @ts-expect-error a type that is not safe to run again is a stated exception the runner has no path for yet (#4476).
    const notSafe: BackgroundJobTypeDefinition['safeToRerun'] = false;

    expect([safe, notSafe]).toEqual([true, false]);
  });
});
