import { expect } from '@jest/globals';
import { BackgroundJobTypeOrder, compareByEnumOrder } from '@poolmaster/contract';
import {
  activityAttention,
  BackgroundJobFinalFailure,
  BackgroundJobItemKind,
  BackgroundJobKind,
  BackgroundJobRerunBy,
  BackgroundJobStatus,
  BackgroundJobType,
  backgroundJobTypesNeedingAdmin,
  backgroundJobTypesReplacedByNextRun,
  JobTrigger,
  providerSyncJobTypes,
  whoRerunsFailedJob,
  type BackgroundJobOutcome,
  type BackgroundJobOutcomeWithItems,
  type BackgroundJobTypeCommittingMoreThanOnce,
  type BackgroundJobTypeDefinition,
  type BackgroundJobTypeNeedingAdmin,
  type BackgroundJobTypeWithItems,
} from '@poolmaster/shared/domain';
import type { BackgroundJobPayload } from '../../../packages/core-api/src/modules/background-jobs/background-job-payloads';
import type { BackgroundJobHandlers, BackgroundJobOutcomeOf, InParts, OneCommitJobHandler } from '../../../packages/core-api/src/modules/background-jobs/background-job-runner';
import { backgroundJobTypeDefinitions } from '../../support/background-job-type-definitions';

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

    expect(needingAdmin).toContain(BackgroundJobType.SETTLE_CONTEST);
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
    const settles: Holds<typeof BackgroundJobType.SETTLE_CONTEST extends BackgroundJobTypeNeedingAdmin ? true : false> = true;
    const syncsDoNot: Holds<typeof BackgroundJobType.SYNC_EVENT_SCORES extends BackgroundJobTypeNeedingAdmin ? false : true> = true;

    expect([settles, syncsDoNot]).toEqual([true, true]);
  });
});

describe('what each job type says of its items and of running it again (#4476)', () => {
  const codes = (where: (definition: BackgroundJobTypeDefinition) => boolean) => DEFINITIONS.filter(where).map((definition) => definition.code).sort();

  it('says every job type is safe to run again', () => {
    expect(DEFINITIONS.map((definition) => definition.safeToRerun)).toEqual(Array<true>(DEFINITIONS.length).fill(true));
  });

  it('gives items to a league\'s events sync, whose parts each answer for a Season, and to no other type yet', () => {
    expect(codes((definition) => definition.items !== BackgroundJobItemKind.NONE)).toEqual([BackgroundJobType.SYNC_LEAGUE_EVENTS]);
  });

  it('has the three types that run in parts, and no other, commit more than once', () => {
    expect(codes((definition) => definition.commitsMoreThanOnce)).toEqual([
      BackgroundJobType.CHECK_PROVIDER_FINDINGS,
      BackgroundJobType.REMAP_PROVIDER,
      BackgroundJobType.SYNC_LEAGUE_EVENTS,
    ]);
  });

  it('gives every type with items more than one commit, so an item that failed leaves the others saved', () => {
    expect(DEFINITIONS.filter((definition) => definition.items !== BackgroundJobItemKind.NONE && !definition.commitsMoreThanOnce)).toEqual([]);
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
      BackgroundJobType.SYNC_LEAGUE_ROSTER,
    ].sort());
    expect(codes((definition) => definition.rerunBy === BackgroundJobRerunBy.QUEUE)).toHaveLength(DEFINITIONS.length - 14);
  });

  it('has a later run replace the final failure of every type its schedule runs again, so none of them waits on Findings for a root admin', () => {
    const replaced = codes((definition) => definition.finalFailure === BackgroundJobFinalFailure.NEXT_RUN_REPLACES);
    const scheduled = codes((definition) => definition.rerunBy === BackgroundJobRerunBy.SCHEDULE);

    expect(scheduled.filter((code) => !replaced.includes(code))).toEqual([]);
  });

  it('has the queue retry a feed sync that a change can also queue, and the sync tick run the roster and box score syncs again', () => {
    const rerunBy = Object.fromEntries(DEFINITIONS.filter((definition) => definition.recordsSyncRuns).map((definition) => [definition.code, definition.rerunBy]));

    expect(rerunBy).toEqual({
      [BackgroundJobType.SYNC_EVENT_FIELD]: BackgroundJobRerunBy.QUEUE,
      [BackgroundJobType.SYNC_EVENT_SCORES]: BackgroundJobRerunBy.QUEUE,
      [BackgroundJobType.SYNC_LEAGUE_EVENTS]: BackgroundJobRerunBy.QUEUE,
      [BackgroundJobType.SYNC_EVENT_BOX_SCORES]: BackgroundJobRerunBy.SCHEDULE,
      [BackgroundJobType.SYNC_LEAGUE_ROSTER]: BackgroundJobRerunBy.SCHEDULE,
    });
  });

  it.each([
    [BackgroundJobType.SYNC_EVENT_FIELD, JobTrigger.SYSTEM],
    [BackgroundJobType.SYNC_EVENT_FIELD, JobTrigger.ADMIN],
    [BackgroundJobType.SYNC_EVENT_SCORES, JobTrigger.SYSTEM],
    [BackgroundJobType.SYNC_EVENT_SCORES, JobTrigger.WEBHOOK],
    [BackgroundJobType.SYNC_LEAGUE_EVENTS, JobTrigger.ADMIN],
  ] as const)('has the queue try a failed %s again when a change queued it under a %s start, since no schedule is sure to read its subject', (type, trigger) => {
    const definition = DEFINITIONS.find((candidate) => candidate.code === type);

    expect(definition === undefined ? undefined : whoRerunsFailedJob(definition, trigger)).toBe(BackgroundJobRerunBy.QUEUE);
  });

  it.each([
    [BackgroundJobRerunBy.QUEUE, JobTrigger.SCHEDULE, BackgroundJobRerunBy.QUEUE],
    [BackgroundJobRerunBy.QUEUE, JobTrigger.ADMIN, BackgroundJobRerunBy.QUEUE],
    [BackgroundJobRerunBy.QUEUE, JobTrigger.COMMISSIONER, BackgroundJobRerunBy.QUEUE],
    [BackgroundJobRerunBy.SCHEDULE, JobTrigger.SCHEDULE, BackgroundJobRerunBy.SCHEDULE],
    [BackgroundJobRerunBy.SCHEDULE, JobTrigger.ADMIN, BackgroundJobRerunBy.STARTER],
    [BackgroundJobRerunBy.SCHEDULE, JobTrigger.COMMISSIONER, BackgroundJobRerunBy.STARTER],
    [BackgroundJobRerunBy.STARTER, JobTrigger.SCHEDULE, BackgroundJobRerunBy.STARTER],
    [BackgroundJobRerunBy.STARTER, JobTrigger.ADMIN, BackgroundJobRerunBy.STARTER],
  ] as const)('has a failed job of a type rerun by %s, started by %s, run again by %s', (rerunBy, trigger, expected) => {
    expect(whoRerunsFailedJob({ rerunBy }, trigger)).toBe(expected);
  });

  it('has every other trigger leave a failed job to its type\'s own answer', () => {
    for (const trigger of Object.values(JobTrigger)) {
      if (trigger === JobTrigger.ADMIN || trigger === JobTrigger.COMMISSIONER) continue;
      expect(whoRerunsFailedJob({ rerunBy: BackgroundJobRerunBy.SCHEDULE }, trigger)).toBe(BackgroundJobRerunBy.SCHEDULE);
    }
  });

  it('knows at compile time which types have items and which commit more than once, so a handler\'s shape follows its definition', () => {
    // Each line stops compiling when the definitions lose their literal facts, or the handler registry stops reading them.
    const leagueEventsHasItems: Holds<typeof BackgroundJobType.SYNC_LEAGUE_EVENTS extends BackgroundJobTypeWithItems ? true : false> = true;
    const settleHasNone: Holds<typeof BackgroundJobType.SETTLE_CONTEST extends BackgroundJobTypeWithItems ? false : true> = true;
    const remapCommitsMoreThanOnce: Holds<typeof BackgroundJobType.REMAP_PROVIDER extends BackgroundJobTypeCommittingMoreThanOnce ? true : false> = true;
    const settleCommitsOnce: Holds<typeof BackgroundJobType.SETTLE_CONTEST extends BackgroundJobTypeCommittingMoreThanOnce ? false : true> = true;
    const itemsAnswerOnlyWhereTheTypeHasThem: Holds<BackgroundJobOutcomeOf<typeof BackgroundJobType.SYNC_LEAGUE_EVENTS> extends BackgroundJobOutcomeWithItems ? true : false> = true;
    const noItemsAnswerElsewhere: Holds<BackgroundJobOutcomeOf<typeof BackgroundJobType.SETTLE_CONTEST> extends BackgroundJobOutcome ? true : false> = true;
    const aTypeWithoutItemsCannotAnswerThem: Holds<BackgroundJobOutcomeWithItems extends BackgroundJobOutcomeOf<typeof BackgroundJobType.SETTLE_CONTEST> ? false : true> = true;
    const partsExactlyWhereItCommitsMoreThanOnce: Holds<BackgroundJobHandlers[typeof BackgroundJobType.REMAP_PROVIDER] extends InParts<BackgroundJobPayload<typeof BackgroundJobType.REMAP_PROVIDER>> ? true : false> = true;
    const oneCommitElsewhere: Holds<BackgroundJobHandlers[typeof BackgroundJobType.SETTLE_CONTEST] extends OneCommitJobHandler<BackgroundJobPayload<typeof BackgroundJobType.SETTLE_CONTEST>> ? true : false> = true;

    expect([leagueEventsHasItems, settleHasNone, remapCommitsMoreThanOnce, settleCommitsOnce, itemsAnswerOnlyWhereTheTypeHasThem, noItemsAnswerElsewhere, aTypeWithoutItemsCannotAnswerThem, partsExactlyWhereItCommitsMoreThanOnce, oneCommitElsewhere]).toHaveLength(9);
  });

  it('does not compile a definition that is not safe to run again: the path for one is not built', () => {
    const safe: BackgroundJobTypeDefinition['safeToRerun'] = true;
    // @ts-expect-error a type that is not safe to run again is a stated exception the runner has no path for yet (#4476).
    const notSafe: BackgroundJobTypeDefinition['safeToRerun'] = false;

    expect([safe, notSafe]).toEqual([true, false]);
  });
});
