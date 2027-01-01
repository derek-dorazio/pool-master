import { expect } from '@jest/globals';
import { BackgroundJobTypeOrder, compareByEnumOrder } from '@poolmaster/contract';
import {
  activityAttention,
  BackgroundJobKind,
  BackgroundJobStatus,
  BackgroundJobType,
  backgroundJobTypesNeedingAdmin,
  backgroundJobTypesReplacedByNextRun,
  JobTrigger,
  providerSyncJobTypes,
  type BackgroundJobTypeNeedingAdmin,
} from '@poolmaster/shared/domain';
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

  it('opens Activity on failed jobs, every type of the SYNC kind and the jobs a person started', () => {
    const attention = activityAttention(DEFINITIONS);

    expect(attention.statuses).toEqual([BackgroundJobStatus.FAILED]);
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
