import { AdminEntryReach } from '@poolmaster/shared/domain';
/**
 * A Season's stated schedule (#2644): a root admin states it complete as a fill, under the
 * Season's lock, and every change of it queues the crowning run over the Season's all-slots cups.
 */
import { expect } from '@jest/globals';
import {
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideLockScope,
  AdminOverrideSubject,
  BackgroundJobType,
  SeasonScheduleState,
  type AdminOverrideKey,
  type AdminOverrideScope,
  type BackgroundJobRequest,
  type FactSource,
  type StandingAdminOverride,
} from '@poolmaster/shared/domain';
import type { SeasonScheduleStateFacts, SeasonScheduleStateWrite } from '@poolmaster/shared/db';
import { AdminOverrideEntries } from '../../../packages/core-api/src/modules/admin-overrides/admin-entry';
import { SeasonScheduleStateService } from '../../../packages/core-api/src/modules/sport-catalog/season-schedule-state-service';
import { testDomainEvents } from '../../support/domain-events';
import { calledVia, viaAdmin } from '../../support/in-memory-background-jobs';
import { standingOverrideOn } from '../../support/standing-overrides';

const LEAGUE = 'league-1';
const SEASON = 'season-1';
const NOW = new Date('2027-05-01T12:00:00.000Z');
const ADMIN: Extract<FactSource, { kind: 'ADMIN' }> = { kind: 'ADMIN', userId: 'admin-1', note: 'The tour published its last event.' };
const SEASON_WHERE = { subject: AdminOverrideSubject.SEASON, sportLeagueId: LEAGUE, sportLeagueSeasonId: SEASON } as const;

/**
 * The service over one league's Season holding `scheduleState`, with `unfinishedSlotCount` real
 * slots still to finish and `openCupCount` open all-slots cups; `standing` when a root admin's
 * entry already holds it. `league: false` makes the league unknown.
 */
function build({ scheduleState = null, standing = false, league = true }: { scheduleState?: SeasonScheduleState | null; standing?: boolean; league?: boolean } = {}) {
  let state = scheduleState;
  const written: Array<{ write: SeasonScheduleStateWrite; jobs: readonly BackgroundJobRequest[] }> = [];
  const opened: Array<{ subject: AdminOverrideKey; kind: AdminOverrideKind; note: string }> = [];
  // Each lock taken, and how many reads came before it: the entry reads under the Season's lock (#3501).
  const locked: Array<{ scope: AdminOverrideScope; readsBefore: number }> = [];
  let reads = 0;
  const seasons = {
    findScheduleStateFacts: async (sportLeagueId: string, sportLeagueSeasonId: string): Promise<SeasonScheduleStateFacts | null> => {
      reads += 1;
      if (!league || sportLeagueId !== LEAGUE) return null;
      return { season: sportLeagueSeasonId === SEASON ? { name: '2027', scheduleState: state, unfinishedSlotCount: 3 } : null };
    },
    findScheduleStates: async (ids: readonly string[]) => new Map(ids.filter((id) => id === SEASON).map((id) => [id, state] as const)),
    writeScheduleState: async (write: SeasonScheduleStateWrite, jobs: readonly BackgroundJobRequest[]) => { written.push({ write, jobs }); state = write.scheduleState; },
  };
  const overrides = {
    standingOverride: async (subject: AdminOverrideKey): Promise<StandingAdminOverride | null> => {
      reads += 1;
      return standing ? standingOverrideOn(subject.subjectId, { id: 'standing', fact: AdminOverrideFact.SEASON_SCHEDULE_STATE, where: SEASON_WHERE }) : null;
    },
    open: async (opening: (typeof opened)[number]) => {
      opened.push({ subject: opening.subject, kind: opening.kind, note: opening.note });
      return standingOverrideOn(opening.subject.subjectId, { id: 'opened', kind: opening.kind, fact: AdminOverrideFact.SEASON_SCHEDULE_STATE, where: SEASON_WHERE });
    },
    closeByAdmin: async () => true,
  };
  const service = calledVia(new SeasonScheduleStateService({
    seasons,
    cups: { countOpenAllSlotsCupsOfSeason: async () => 2 },
    overrides,
    entries: new AdminOverrideEntries({ overrides, scopeLocks: { lock: async (scope: AdminOverrideScope) => { locked.push({ scope, readsBefore: reads }); } } }),
    domainEvents: testDomainEvents(),
    now: () => NOW,
  }), viaAdmin());
  return { service, written, opened, locked };
}

describe('SeasonScheduleStateService.read', () => {
  it('answers an unstated Season with no override and what stating it complete would do: its open all-slots cups and its unfinished slots', async () => {
    const { service } = build();

    await expect(service.read(LEAGUE, SEASON)).resolves.toEqual({ scheduleState: null, adminOverrideId: null, completeConsequence: { openCupCount: 2, unfinishedSlotCount: 3 } });
  });

  it('offers no statement for a Season stated complete, naming the admin\'s override, nor for one the feed states incomplete', async () => {
    await expect(build({ scheduleState: SeasonScheduleState.COMPLETE, standing: true }).service.read(LEAGUE, SEASON))
      .resolves.toEqual({ scheduleState: SeasonScheduleState.COMPLETE, adminOverrideId: 'standing', completeConsequence: null });
    await expect(build({ scheduleState: SeasonScheduleState.INCOMPLETE }).service.read(LEAGUE, SEASON))
      .resolves.toEqual({ scheduleState: SeasonScheduleState.INCOMPLETE, adminOverrideId: null, completeConsequence: null });
  });

  it('refuses an unknown sport league with 404 SPORT_LEAGUE_NOT_FOUND and a Season not of the league with 404 SPORT_LEAGUE_SEASON_NOT_FOUND', async () => {
    await expect(build({ league: false }).service.read(LEAGUE, SEASON)).rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_FOUND', statusCode: 404 });
    await expect(build().service.read(LEAGUE, 'season-elsewhere')).rejects.toMatchObject({ code: 'SPORT_LEAGUE_SEASON_NOT_FOUND', statusCode: 404 });
  });
});

describe('SeasonScheduleStateService.enterComplete', () => {
  it('states the Season complete as a fill with the admin\'s note, queueing the crowning run over its all-slots cups in the same write, and answers the consequence read offered', async () => {
    const { service, written, opened } = build();
    const offered = await service.read(LEAGUE, SEASON);

    const entry = await service.enterComplete(LEAGUE, SEASON, ADMIN);

    expect(entry).toEqual({ scheduleState: SeasonScheduleState.COMPLETE, adminOverrideId: 'opened', entry: { reach: AdminEntryReach.SEASON_SCHEDULE, ...offered.completeConsequence } });
    expect(written.map(({ write, jobs }) => [write.sportLeagueSeasonId, write.scheduleState, write.enterableFacts.source, jobs.map((job) => [job.type, job.payload, job.dedupeKey])])).toEqual([
      [SEASON, SeasonScheduleState.COMPLETE, ADMIN, [[BackgroundJobType.CROWN_DUE_CUPS, { of: 'SEASON', sportLeagueId: LEAGUE, sportLeagueSeasonId: SEASON }, 'CROWN_DUE_CUPS:SEASON:season-1']]],
    ]);
    expect(opened).toEqual([{ subject: { fact: AdminOverrideFact.SEASON_SCHEDULE_STATE, subjectId: SEASON }, kind: AdminOverrideKind.FILL, note: ADMIN.note }]);
  });

  it('takes the Season\'s lock once, before it reads the Season or its override (#3501), so the feed\'s write of it cannot come between', async () => {
    const { service, locked } = build();

    await service.enterComplete(LEAGUE, SEASON, ADMIN);

    expect(locked).toEqual([{ scope: { kind: AdminOverrideLockScope.SEASON, sportLeagueSeasonId: SEASON }, readsBefore: 0 }]);
  });

  it('refuses a Season already complete with 409 ADMIN_OVERRIDE_SAME_AS_FEED and one the feed states incomplete with 409 SEASON_SCHEDULE_STATE_FED, writing nothing', async () => {
    const complete = build({ scheduleState: SeasonScheduleState.COMPLETE });
    const fed = build({ scheduleState: SeasonScheduleState.INCOMPLETE });

    await expect(complete.service.enterComplete(LEAGUE, SEASON, ADMIN)).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_SAME_AS_FEED', statusCode: 409 });
    await expect(fed.service.enterComplete(LEAGUE, SEASON, ADMIN)).rejects.toMatchObject({ code: 'SEASON_SCHEDULE_STATE_FED', statusCode: 409 });
    expect([complete.written, complete.opened, fed.written, fed.opened]).toEqual([[], [], [], []]);
  });
});

describe('SeasonScheduleStateService.writeByAdmin', () => {
  it('clears a stated schedule, as a removed fill does, queueing no crowning run, and writes nothing when the value is already that', async () => {
    const { service, written } = build({ scheduleState: SeasonScheduleState.COMPLETE, standing: true });

    await service.writeByAdmin(SEASON_WHERE, null, ADMIN, NOW);
    await service.writeByAdmin(SEASON_WHERE, null, ADMIN, NOW);

    expect(written.map(({ write, jobs }) => [write.scheduleState, jobs])).toEqual([[null, []]]);
  });

  it('refuses a Season that is gone with 404 SPORT_LEAGUE_SEASON_NOT_FOUND', async () => {
    const { service } = build();

    await expect(service.writeByAdmin({ ...SEASON_WHERE, sportLeagueSeasonId: 'season-gone' }, null, ADMIN, NOW)).rejects.toMatchObject({ code: 'SPORT_LEAGUE_SEASON_NOT_FOUND', statusCode: 404 });
  });
});
