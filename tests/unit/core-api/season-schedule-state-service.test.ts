import { AdminEntryReach } from '@poolmaster/shared/domain';
/**
 * A Season's stated schedule (#2644): a root admin states it complete as a fill, under the
 * Season's lock, and every change of it queues the crowning run over the Season's all-slots cups.
 */
import { expect } from '@jest/globals';
import {
  AdminOverrideCloseReason,
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideLockScope,
  AdminOverrideSubject,
  BackgroundJobType,
  ProviderCode,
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
import { calledVia, viaAdmin, viaJobHandler } from '../../support/in-memory-background-jobs';
import { standingOverrideOn } from '../../support/standing-overrides';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';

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
function build({ scheduleState = null, standing = false, league = true, kind = AdminOverrideKind.FILL }: { scheduleState?: SeasonScheduleState | null; standing?: boolean; league?: boolean; kind?: AdminOverrideKind } = {}) {
  let state = scheduleState;
  const written: Array<{ write: SeasonScheduleStateWrite; jobs: readonly BackgroundJobRequest[] }> = [];
  const opened: Array<{ subject: AdminOverrideKey; kind: AdminOverrideKind; note: string }> = [];
  // Each lock taken, and how many reads came before it: the entry reads under the Season's lock (#3501).
  const locked: Array<{ scope: AdminOverrideScope; readsBefore: number }> = [];
  let reads = 0;
  let units = 0;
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
      return standing ? standingOverrideOn(subject.subjectId, { id: 'standing', kind, fact: AdminOverrideFact.SEASON_SCHEDULE_STATE, where: SEASON_WHERE }) : null;
    },
    // The feed's write reads the Season's standing overrides under its lock (#3501), in one call.
    standingOverridesToWrite: async (scope: AdminOverrideScope): Promise<StandingAdminOverride[]> => {
      locked.push({ scope, readsBefore: reads });
      reads += 1;
      return standing ? [standingOverrideOn(SEASON, { id: 'standing', kind, fact: AdminOverrideFact.SEASON_SCHEDULE_STATE, where: SEASON_WHERE })] : [];
    },
    open: async (opening: (typeof opened)[number]) => {
      opened.push({ subject: opening.subject, kind: opening.kind, note: opening.note });
      return standingOverrideOn(opening.subject.subjectId, { id: 'opened', kind: opening.kind, fact: AdminOverrideFact.SEASON_SCHEDULE_STATE, where: SEASON_WHERE });
    },
    closeByAdmin: async () => true,
    openMany: async () => undefined,
    closeManyByAdmin: async () => [],
  };
  const service = calledVia(new SeasonScheduleStateService({
    years: OPEN_CHAMPIONSHIP_YEARS,
    seasons,
    cups: { countOpenAllSlotsCupsOfSeason: async () => 2 },
    overrides,
    entries: new AdminOverrideEntries({ years: OPEN_CHAMPIONSHIP_YEARS, overrides, scopeLocks: { lock: async (scope: AdminOverrideScope) => { locked.push({ scope, readsBefore: reads }); } } }),
    unitOfWork: { run: (work) => { units += 1; return work(); } },
    domainEvents: testDomainEvents(),
    now: () => NOW,
  }), viaAdmin(), { fromFeed: viaJobHandler });
  return { service, written, opened, locked, units: () => units };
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

describe('SeasonScheduleStateService.fromFeed', () => {
  const FEED: Extract<FactSource, { kind: 'FEED' }> = { kind: 'FEED', providerCode: ProviderCode.POOLMASTER };
  const crowning = [[BackgroundJobType.CROWN_DUE_CUPS, { of: 'SEASON', sportLeagueId: LEAGUE, sportLeagueSeasonId: SEASON }, 'CROWN_DUE_CUPS:SEASON:season-1']];
  const writes = (written: ReturnType<typeof build>['written']) =>
    written.map(({ write, jobs }) => [write.scheduleState, write.enterableFacts.source.kind, write.enterableFacts.overrideEffects, jobs.map((job) => [job.type, job.payload, job.dedupeKey])]);

  it('writes the feed\'s COMPLETE where no override stands, in one unit of work under the Season\'s lock, queueing the crowning run', async () => {
    const { service, written, locked, units } = build();

    await expect(service.fromFeed({ sportLeagueId: LEAGUE, sportLeagueSeasonId: SEASON }, SeasonScheduleState.COMPLETE, FEED))
      .resolves.toEqual({ from: null, to: SeasonScheduleState.COMPLETE, override: null });

    expect(writes(written)).toEqual([[SeasonScheduleState.COMPLETE, 'FEED', [], crowning]]);
    expect([locked, units()]).toEqual([[{ scope: { kind: AdminOverrideLockScope.SEASON, sportLeagueSeasonId: SEASON }, readsBefore: 0 }], 1]);
  });

  it('writes nothing, takes no lock and opens no unit when the feed does not say, and writes nothing when it states the value stored', async () => {
    const silent = build();
    const same = build({ scheduleState: SeasonScheduleState.INCOMPLETE });

    await expect(silent.service.fromFeed({ sportLeagueId: LEAGUE, sportLeagueSeasonId: SEASON }, null, FEED)).resolves.toBeNull();
    await expect(same.service.fromFeed({ sportLeagueId: LEAGUE, sportLeagueSeasonId: SEASON }, SeasonScheduleState.INCOMPLETE, FEED)).resolves.toEqual({ from: SeasonScheduleState.INCOMPLETE, to: SeasonScheduleState.INCOMPLETE, override: null });

    expect([silent.written, silent.locked, silent.units(), same.written]).toEqual([[], [], 0, []]);
  });

  it('closes a root admin\'s COMPLETE as stated when the feed agrees, writing no value and queueing nothing', async () => {
    const { service, written } = build({ scheduleState: SeasonScheduleState.COMPLETE, standing: true });

    const fed = await service.fromFeed({ sportLeagueId: LEAGUE, sportLeagueSeasonId: SEASON }, SeasonScheduleState.COMPLETE, FEED);

    expect(fed).toMatchObject({ from: SeasonScheduleState.COMPLETE, to: SeasonScheduleState.COMPLETE, override: { id: 'standing', outcome: { decision: 'CLOSE_ENTRY_AGREED', flag: null } } });
    expect(writes(written)).toEqual([[SeasonScheduleState.COMPLETE, 'FEED', [{ overrideId: 'standing', effect: 'CLOSE', reason: AdminOverrideCloseReason.FEED_STATED, closedValue: null }], []]]);
  });

  it('replaces a root admin\'s COMPLETE with the feed\'s INCOMPLETE, closing the fill with the value it held and flagging it, and queues no crowning run for a schedule no longer complete', async () => {
    const { service, written } = build({ scheduleState: SeasonScheduleState.COMPLETE, standing: true });

    const fed = await service.fromFeed({ sportLeagueId: LEAGUE, sportLeagueSeasonId: SEASON }, SeasonScheduleState.INCOMPLETE, FEED);

    expect(fed).toMatchObject({ from: SeasonScheduleState.COMPLETE, to: SeasonScheduleState.INCOMPLETE, override: { id: 'standing', outcome: { decision: 'CLOSE_ENTRY_AND_WRITE', flag: 'FILL_REPLACED' } } });
    expect(writes(written)).toEqual([[SeasonScheduleState.INCOMPLETE, 'FEED', [{ overrideId: 'standing', effect: 'CLOSE', reason: AdminOverrideCloseReason.FEED_STATED, closedValue: SeasonScheduleState.COMPLETE }], []]]);
  });

  it('refuses a Season that is gone with 404 SPORT_LEAGUE_SEASON_NOT_FOUND, writing nothing', async () => {
    const { service, written } = build();

    await expect(service.fromFeed({ sportLeagueId: LEAGUE, sportLeagueSeasonId: 'season-gone' }, SeasonScheduleState.COMPLETE, FEED)).rejects.toMatchObject({ code: 'SPORT_LEAGUE_SEASON_NOT_FOUND', statusCode: 404 });
    expect(written).toEqual([]);
  });
});
