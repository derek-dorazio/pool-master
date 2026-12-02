/**
 * The sync tick's reads and writes against real Postgres (#2009): the slots each synced league
 * plays next, the linked events whose Games are due or in play, each subject's latest job, and the
 * tick's one write, at a fixed few statements however many leagues and events there are. The
 * migration retiring the old event sync jobs is run from its file. No mocks.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SyncedLeagueRef } from '@poolmaster/shared/db';
import { BackgroundJobType, ContestStatus, ContestType, fieldWindowEventIds, JobTrigger, MatchStatus, OVERDUE_AFTER_MS, POSTPONED_NO_DATE_AFTER_MS, ProviderCode, ProviderSyncFindingKind, ProviderSyncFindingStatus, SeasonSlotStatus, Sport, SyncSeasonState, syncSeasonStateOf } from '@poolmaster/shared/domain';
import { PrismaBackgroundJobRepository, PrismaSportLeagueRepository } from '../../../packages/core-api/src/adapters';
import { PrismaSyncDueWorkReader } from '../../../packages/core-api/src/adapters/prisma-sync-due-work-reader';
import { PrismaProviderSyncFindingRepository } from '../../../packages/core-api/src/adapters/prisma-provider-sync-finding-repository';
import { PrismaSlotNamePatternRepository } from '../../../packages/core-api/src/adapters/prisma-slot-name-pattern-repository';
import { PrismaParticipantProviderMappingRepository, PrismaParticipantRepository } from '../../../packages/core-api/src/adapters';
import { ProviderSyncFindingService } from '../../../packages/core-api/src/modules/ingestion/findings/provider-sync-finding-service';
import { ParticipantService } from '../../../packages/core-api/src/modules/participants/service';
import { testDomainEvents, testJobQueue } from '../../support/domain-events';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import { SyncTick } from '../../../packages/core-api/src/modules/ingestion/sync-tick';
import { INGESTION_SCHEDULE_SETTINGS } from '../../../packages/core-api/src/modules/platform/ingestion-config-service';
import { cleanupTestData, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { findUnindexedScans } from '../index-check';
import { expectSameStatementCount } from '../query-scaling';
import { recordStatements } from '../statement-log';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { linkedProviderEvent } from '../../support/event-edition';
import { fakeSportDataProvider, registryWith } from '../../support/fake-sport-data-provider';
import { heldHere } from '../../support/job-locks';
import { testCurrentJobStart } from '../../support/in-memory-background-jobs';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { syncLeagueTo } from '../../support/league-sync';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { uncachedStatement } from '../../support/put-back-sql';
import { createContestRow } from '../../support/contest-rows';
import { playerPickTemplate } from '../../support/player-pick-template';
import { PrismaContestRepository } from '../../../packages/core-api/src/adapters';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const HOUR = 60 * 60 * 1000;
/** Every provider league's typical game length in these tests. */
const TYPICAL_GAME_MINUTES = 180;
const NOW = new Date('2027-05-01T18:00:00.000Z');
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

/** An active golf league synced from BALLDONTLIE's PGA TOUR, as the tick names it. */
async function syncedLeague(): Promise<SyncedLeagueRef> {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({ where: { sport: Sport.GOLF }, create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) }, update: {} });
  const league = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Tick Tour ${randomUUID().slice(0, 8)}`, isActive: true },
  });
  const sportLeagueProviderMappingId = await syncLeagueTo(prisma, league.id, 'pga');
  return { sportLeagueId: league.id, sportLeagueProviderMappingId };
}

/** An event of the league linked to the provider, its one synced slot starting at `startsAt`. */
async function linkedEventStarting(league: SyncedLeagueRef, startsAt: Date) {
  const prisma = getPrisma();
  const event = await linkedProviderEvent(prisma, {
    providerId: 'balldontlie', externalId: `tick-${randomUUID()}`, name: 'Tick Open', startDate: startsAt, sportLeagueId: league.sportLeagueId,
  });
  const slot = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { id: true, sportLeagueSeasonCompetitionSlotId: true } });
  await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: slot.sportLeagueSeasonCompetitionSlotId }, data: { startsAt } });
  return { ...event, sportEventSlotId: slot.id };
}

/** A Game of the event's first round, in the status and at the start given. */
async function gameOf(event: { id: string; sportEventSlotId: string }, game: { status: MatchStatus; scheduledDate: Date | null; lastProviderNotificationAt?: Date | null }) {
  const prisma = getPrisma();
  const round = await prisma.sportEventRound.findFirstOrThrow({ where: { sportEventId: event.id, roundNumber: 1 }, select: { id: true } });
  const match = await prisma.sportEventRoundMatch.create({ data: { sportEventId: event.id, sportEventRoundId: round.id, matchNumber: await prisma.sportEventRoundMatch.count({ where: { sportEventId: event.id } }) + 1 } });
  return prisma.sportEventRoundMatchGame.create({
    data: { sportEventId: event.id, sportEventRoundMatchId: match.id, sportEventSlotId: event.sportEventSlotId, gameNumber: 1, ...game },
  });
}

describe("whether each synced league is in season", () => {
  it("reads each named league's Seasons that have not ended, one under way and one ahead, leaving out one that ended and another league's", async () => {
    const league = await syncedLeague();
    const other = await syncedLeague();
    const prisma = getPrisma();
    const season = (sportLeagueId: string, championshipYear: number, startsAt: Date, endsAt: Date) => prisma.sportLeagueSeason.create({
      data: { sportLeagueId, name: String(championshipYear), championshipYear, startsAt, endsAt },
    });
    await season(league.sportLeagueId, 2091, at(-400 * 24 * HOUR), at(-30 * 24 * HOUR));
    const underWay = await season(league.sportLeagueId, 2092, at(-24 * HOUR), at(90 * 24 * HOUR));
    const ahead = await season(league.sportLeagueId, 2093, at(200 * 24 * HOUR), at(300 * 24 * HOUR));
    await season(other.sportLeagueId, 2092, at(-24 * HOUR), at(90 * 24 * HOUR));

    const spans = await new PrismaSyncDueWorkReader(getAppPrisma()).findSeasonSpans({ leagues: [league], now: NOW });

    expect(spans.every((span) => span.sportLeagueId === league.sportLeagueId && span.endsAt >= NOW)).toBe(true);
    expect(spans).toEqual(expect.arrayContaining([
      { sportLeagueId: league.sportLeagueId, startsAt: underWay.startsAt, endsAt: underWay.endsAt },
      { sportLeagueId: league.sportLeagueId, startsAt: ahead.startsAt, endsAt: ahead.endsAt },
    ]));
    expect(syncSeasonStateOf(spans, NOW)).toBe(SyncSeasonState.IN_SEASON);
  });
});

describe('the slots each synced league plays next', () => {
  it("names the events of the league's earliest unstarted synced slot, judged by its start, one found by its slots with no id of its own among them: not a started slot, a later one or a test slot", async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    const started = await linkedEventStarting(league, at(-HOUR));
    const next = await linkedEventStarting(league, at(24 * HOUR));
    // A Season slate's event, found by its slots, holds no provider id of its own and is still synced.
    const slotFound = await linkedEventStarting(league, at(24 * HOUR));
    await prisma.sportEventProviderMapping.deleteMany({ where: { sportEventId: slotFound.id } });
    const later = await linkedEventStarting(league, at(7 * 24 * HOUR));
    // A test slot starting sooner.
    const testSlotEvent = await linkedEventStarting(league, at(2 * HOUR));
    await prisma.sportLeagueSeasonCompetitionSlot.updateMany({ where: { eventSlot: { sportEventId: testSlotEvent.id } }, data: { isTestData: true, label: 'a test slot' } });

    const slots = await new PrismaSyncDueWorkReader(getAppPrisma()).findNextSlots({ leagues: [league], now: NOW });

    expect(new Set(fieldWindowEventIds(slots, NOW))).toEqual(new Set([next.id, slotFound.id]));
    expect(slots.map((slot) => slot.sportEventId)).toEqual(expect.not.arrayContaining([started.id, later.id, testSlotEvent.id]));
  });

  it('reads no slot of a league the tick did not name', async () => {
    const league = await syncedLeague();
    const other = await syncedLeague();
    await linkedEventStarting(other, at(HOUR));

    await expect(new PrismaSyncDueWorkReader(getAppPrisma()).findNextSlots({ leagues: [league], now: NOW })).resolves.toEqual([]);
  });
});

describe('the synced events whose Games are due or in play', () => {
  it('reads an event with a Game in play or one whose start has come, with each such Game, and none with only Games yet to start, finished, or long overdue', async () => {
    const league = await syncedLeague();
    const live = await linkedEventStarting(league, at(-2 * HOUR));
    await gameOf(live, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-2 * HOUR) });
    await gameOf(live, { status: MatchStatus.SCHEDULED, scheduledDate: at(-10 * 60_000) });
    await gameOf(live, { status: MatchStatus.SCHEDULED, scheduledDate: at(HOUR) });
    const finished = await linkedEventStarting(league, at(-5 * HOUR));
    await gameOf(finished, { status: MatchStatus.COMPLETED, scheduledDate: at(-5 * HOUR) });
    const overdue = await linkedEventStarting(league, at(-30 * 24 * HOUR));
    await gameOf(overdue, { status: MatchStatus.SCHEDULED, scheduledDate: at(-30 * 24 * HOUR) });

    const events = await new PrismaSyncDueWorkReader(getAppPrisma()).findLiveEvents({ leagues: [league], now: NOW });

    expect(events).toEqual([{
      sportEventId: live.id,
      sportLeagueId: league.sportLeagueId,
      games: expect.arrayContaining([
        { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-2 * HOUR), playedAsField: expect.any(Boolean) },
        { status: MatchStatus.SCHEDULED, scheduledDate: at(-10 * 60_000), playedAsField: expect.any(Boolean) },
      ]),
      lastHeardAt: null,
      lastScoresChangedAt: null,
    }]);
    expect(events[0]?.games).toHaveLength(2);
  });

  it('hears an event last when the provider last notified about any of its due Games, the latest of them', async () => {
    const league = await syncedLeague();
    const live = await linkedEventStarting(league, at(-HOUR));
    await gameOf(live, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR), lastProviderNotificationAt: at(-40 * 60_000) });
    await gameOf(live, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR), lastProviderNotificationAt: at(-5 * 60_000) });
    const never = await linkedEventStarting(league, at(-HOUR));
    await gameOf(never, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR), lastProviderNotificationAt: null });

    const events = await new PrismaSyncDueWorkReader(getAppPrisma()).findLiveEvents({ leagues: [league], now: NOW });

    const heard = new Map(events.map((event) => [event.sportEventId, event.lastHeardAt]));
    expect(heard.get(live.id)).toEqual(at(-5 * 60_000));
    expect(heard.get(never.id)).toBeNull();
  });

  it('reads nothing, sending no statement, when the tick names no league', async () => {
    const reader = new PrismaSyncDueWorkReader(getAppPrisma());

    await expect(reader.findLiveEvents({ leagues: [], now: NOW })).resolves.toEqual([]);
    await expect(reader.findNextSlots({ leagues: [], now: NOW })).resolves.toEqual([]);
    await expect(reader.findSeasonSpans({ leagues: [], now: NOW })).resolves.toEqual([]);
  });
});

describe('when a live event\'s scores last changed (#2094)', () => {
  it('is its latest completed scores run that changed something, not a run that changed nothing, a failed one or a field run', async () => {
    const league = await syncedLeague();
    const live = await linkedEventStarting(league, at(-HOUR));
    await gameOf(live, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR) });
    const run = (kind: 'FIELD' | 'SCORES', status: 'COMPLETED' | 'FAILED', changedCount: number | null, createdAt: Date) => ({
      kind, status, changedCount, createdAt, trigger: JobTrigger.SCHEDULE, providerId: BALLDONTLIE_TEST_PROVIDER_ID, sportLeagueId: league.sportLeagueId, sportEventId: live.id, summary: '',
    });
    await getPrisma().providerSyncRun.createMany({
      data: [
        run('SCORES', 'COMPLETED', 2, at(-40 * 60_000)),
        run('SCORES', 'COMPLETED', 0, at(-10 * 60_000)),
        run('SCORES', 'FAILED', null, at(-5 * 60_000)),
        run('FIELD', 'COMPLETED', 3, at(-2 * 60_000)),
      ],
    });

    const { result: events, statements } = await recordStatements(() => new PrismaSyncDueWorkReader(getAppPrisma()).findLiveEvents({ leagues: [league], now: NOW }));

    expect(events.at(0)?.lastScoresChangedAt).toEqual(at(-40 * 60_000));
    // The Games with their slots and events, then one grouped read of the runs.
    expect(statements).toHaveLength(6);
    await expect(findUnindexedScans(getPrisma(), statements.map(({ sql }) => ({ sql, test: 'PrismaSyncDueWorkReader.findLiveEvents' })))).resolves.toEqual([]);
  });
});

describe("each subject's latest job", () => {
  it("answers each event's latest run time due by now for one job type, leaving out a job due later, another type's jobs and an event with none", async () => {
    const prisma = getPrisma();
    const [first, second, none] = [randomUUID(), randomUUID(), randomUUID()];
    const job = (type: BackgroundJobType, sportEventId: string, runAt: Date) => ({ type, sportEventId, runAt, trigger: JobTrigger.SCHEDULE, payload: { sportEventId } });
    await prisma.backgroundJob.createMany({
      data: [
        job(BackgroundJobType.SYNC_EVENT_SCORES, first, at(-10 * 60_000)),
        job(BackgroundJobType.SYNC_EVENT_SCORES, first, at(-2 * 60_000)),
        job(BackgroundJobType.SYNC_EVENT_SCORES, first, at(10 * 60_000)),
        job(BackgroundJobType.SYNC_EVENT_SCORES, second, at(-HOUR)),
        job(BackgroundJobType.SYNC_EVENT_FIELD, second, at(-60_000)),
      ],
    });

    const latest = await new PrismaBackgroundJobRepository(getAppPrisma()).findLatestRunAt({
      type: BackgroundJobType.SYNC_EVENT_SCORES, by: 'sportEventId', ids: [first, second, none], dueBy: at(0),
    });

    expect(latest).toEqual(new Map([[first, at(-2 * 60_000)], [second, at(-HOUR)]]));
  });
});

/** A Clutch Card contest, a contest type picking players, covering the event's slot, in its own league. */
async function playerPickContestOn(sportEventId: string, status: ContestStatus) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `BOX${suffix.toUpperCase()}`, name: `Box ${suffix}` } });
  return createContestRow(prisma, new PrismaContestRepository(prisma), {
    leagueId: league.id, sportEventIds: [sportEventId], name: `Clutch ${suffix}`, status, contestType: ContestType.CLUTCH_CARD,
  });
}

describe('the Games whose box scores the tick reads (#2026)', () => {
  it('names only the synced leagues with an active template picking players', async () => {
    const offering = await syncedLeague();
    await playerPickTemplate(getPrisma(), offering.sportLeagueId);
    const switchedOff = await syncedLeague();
    await playerPickTemplate(getPrisma(), switchedOff.sportLeagueId, false);
    const none = await syncedLeague();

    const ids = await new PrismaSyncDueWorkReader(getAppPrisma()).findPlayerPickLeagueIds({ leagues: [offering, switchedOff, none] });

    expect([...ids]).toEqual([offering.sportLeagueId]);
  });

  it('reads a Game in play or final of a slot an open or live player-pick contest covers, and none due later, of a contest\'s slot settled before the correction window, of an uncovered slot or of a league with no such template', async () => {
    const league = await syncedLeague();
    await playerPickTemplate(getPrisma(), league.sportLeagueId);
    const covered = await linkedEventStarting(league, at(-2 * HOUR));
    const inPlay = await gameOf(covered, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-2 * HOUR) });
    const final = await gameOf(covered, { status: MatchStatus.COMPLETED, scheduledDate: at(-3 * HOUR) });
    await gameOf(covered, { status: MatchStatus.SCHEDULED, scheduledDate: at(5 * HOUR) });
    await playerPickContestOn(covered.id, ContestStatus.ACTIVE);
    const settled = await linkedEventStarting(league, at(-26 * HOUR));
    await gameOf(settled, { status: MatchStatus.COMPLETED, scheduledDate: at(-26 * HOUR) });
    const settledContest = await playerPickContestOn(settled.id, ContestStatus.COMPLETED);
    await getPrisma().contest.update({ where: { id: settledContest.id }, data: { endsAt: at(-25 * HOUR) } });
    const uncovered = await linkedEventStarting(league, at(-HOUR));
    await gameOf(uncovered, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR) });
    const other = await syncedLeague();
    const otherEvent = await linkedEventStarting(other, at(-HOUR));
    await gameOf(otherEvent, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR) });

    const games = await new PrismaSyncDueWorkReader(getAppPrisma()).findBoxScoreGames({ leagues: [league, other].map((each) => ({ ...each, correctionsSince: at(-24 * HOUR) })), now: NOW });

    expect(games).toEqual([inPlay.id, final.id].sort().map((sportEventRoundMatchGameId) => ({ sportLeagueId: league.sportLeagueId, sportEventId: covered.id, sportEventRoundMatchGameId })));
  });

  it("reads a final Game of a slot whose only covering player-pick contest settled inside its league's correction window, and not once the window has passed", async () => {
    const league = await syncedLeague();
    await playerPickTemplate(getPrisma(), league.sportLeagueId);
    const event = await linkedEventStarting(league, at(-30 * HOUR));
    const final = await gameOf(event, { status: MatchStatus.COMPLETED, scheduledDate: at(-30 * HOUR) });
    const contest = await playerPickContestOn(event.id, ContestStatus.COMPLETED);
    await getPrisma().contest.update({ where: { id: contest.id }, data: { endsAt: at(-20 * HOUR) } });
    const reader = new PrismaSyncDueWorkReader(getAppPrisma());

    const inside = await reader.findBoxScoreGames({ leagues: [{ ...league, correctionsSince: at(-24 * HOUR) }], now: NOW });
    const past = await reader.findBoxScoreGames({ leagues: [{ ...league, correctionsSince: at(-12 * HOUR) }], now: NOW });

    expect(inside).toEqual([{ sportLeagueId: league.sportLeagueId, sportEventId: event.id, sportEventRoundMatchGameId: final.id }]);
    expect(past).toEqual([]);
  });

  it('reads nothing, sending no statement, when the tick names no league', async () => {
    const reader = new PrismaSyncDueWorkReader(getAppPrisma());

    await expect(reader.findPlayerPickLeagueIds({ leagues: [] })).resolves.toEqual(new Set());
    await expect(reader.findBoxScoreGames({ leagues: [], now: NOW })).resolves.toEqual([]);
  });
});

describe('one sync tick', () => {
  function tick() {
    const jobs = new PrismaBackgroundJobRepository(getAppPrisma());
    return new SyncTick({
      sportLeagues: new PrismaSportLeagueRepository(getAppPrisma()),
      dueWork: new PrismaSyncDueWorkReader(getAppPrisma()),
      jobHistory: jobs,
      jobs: new BackgroundJobQueue({ jobs, currentStart: testCurrentJobStart }),
      registry: registryWith(fakeSportDataProvider()),
      schedule: { getConfig: () => Promise.resolve(INGESTION_SCHEDULE_SETTINGS.defaults({})) },
      notifiedProviderCadence: () => undefined,
      // No provider league is quiet-checked here: the quiet live scores finding has its own tests.
      quietAfterMs: () => 0,
      leagueSendsNotifications: () => true,
      typicalGameMinutes: () => TYPICAL_GAME_MINUTES,
      statCorrectionHours: () => undefined,
      providerHasPlayerStats: () => true,
      findings: { raiseOfSource: () => Promise.resolve(), resolveGameFindingsNoLongerHeld: () => Promise.resolve(0), resolveSlotsWithoutGamesNoLongerHeld: () => Promise.resolve(0) },
      jobLock: heldHere(),
      now: () => NOW,
    });
  }

  it("queues each synced league's events sync, its next slot's field and its live event's scores, and nothing again a tick later", async () => {
    const league = await syncedLeague();
    const next = await linkedEventStarting(league, at(24 * HOUR));
    const live = await linkedEventStarting(league, at(-HOUR));
    await gameOf(live, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR) });

    await expect(tick().tick()).resolves.toBe(3);

    const queued = await getPrisma().backgroundJob.findMany({ select: { type: true, sportLeagueId: true, sportEventId: true, trigger: true } });
    expect(queued).toEqual(expect.arrayContaining([
      { type: BackgroundJobType.SYNC_LEAGUE_EVENTS, sportLeagueId: league.sportLeagueId, sportEventId: null, trigger: JobTrigger.SCHEDULE },
      { type: BackgroundJobType.SYNC_EVENT_FIELD, sportLeagueId: null, sportEventId: next.id, trigger: JobTrigger.SCHEDULE },
      { type: BackgroundJobType.SYNC_EVENT_SCORES, sportLeagueId: null, sportEventId: live.id, trigger: JobTrigger.SCHEDULE },
    ]));
    expect(queued).toHaveLength(3);
    // The jobs just queued pace the next tick: none is due again yet.
    await expect(tick().tick()).resolves.toBe(0);
  });

  it("queues one box score job per event naming its player-pick contest's Games in play, and none for a league offering no player-pick contest", async () => {
    const league = await syncedLeague();
    await playerPickTemplate(getPrisma(), league.sportLeagueId);
    const live = await linkedEventStarting(league, at(-HOUR));
    const game = await gameOf(live, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR) });
    await playerPickContestOn(live.id, ContestStatus.ACTIVE);
    const plain = await syncedLeague();
    const plainLive = await linkedEventStarting(plain, at(-HOUR));
    await gameOf(plainLive, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR) });

    await tick().tick();

    const boxScoreJobs = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.SYNC_EVENT_BOX_SCORES }, select: { sportLeagueId: true, sportEventId: true, payload: true } });
    expect(boxScoreJobs).toEqual([{
      sportLeagueId: league.sportLeagueId, sportEventId: live.id,
      payload: { sportLeagueId: league.sportLeagueId, sportEventId: live.id, sportEventRoundMatchGameIds: [game.id] },
    }]);
    await tick().tick();
    await expect(getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.SYNC_EVENT_BOX_SCORES } })).resolves.toBe(1);
  });

  it('reads and writes in the same statements however many player-pick leagues and covered events are due', async () => {
    await expectSameStatementCount({
      seed: async (leagues) => {
        for (let index = 0; index < leagues; index += 1) {
          // poolmaster-allow-query-in-loop: test setup, one player-pick league with a covered live event per row
          const league = await syncedLeague();
          // poolmaster-allow-query-in-loop: test setup
          await playerPickTemplate(getPrisma(), league.sportLeagueId);
          // poolmaster-allow-query-in-loop: test setup
          const live = await linkedEventStarting(league, at(-HOUR));
          // poolmaster-allow-query-in-loop: test setup
          await gameOf(live, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR) });
          // poolmaster-allow-query-in-loop: test setup
          await playerPickContestOn(live.id, ContestStatus.ACTIVE);
        }
        return tick();
      },
      call: (syncTick) => syncTick.tick(),
      rowsShown: (queued) => queued,
    });
  });

  it('reads and writes in the same statements however many synced leagues and events are due', async () => {
    await expectSameStatementCount({
      seed: async (leagues) => {
        for (let index = 0; index < leagues; index += 1) {
          // poolmaster-allow-query-in-loop: test setup, one synced league with its next and live events per row
          const league = await syncedLeague();
          await linkedEventStarting(league, at(24 * HOUR));
          const live = await linkedEventStarting(league, at(-HOUR));
          await gameOf(live, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR) });
        }
        return tick();
      },
      call: (syncTick) => syncTick.tick(),
      rowsShown: (queued) => queued,
    });
  });
});

/** A start that puts the Game's expected end (its start plus the typical length) `endedAgoMs` before NOW. */
const startEnding = (endedAgoMs: number) => at(-endedAgoMs - TYPICAL_GAME_MINUTES * 60_000);

/** The Game's id at BALLDONTLIE. */
async function mapGame(gameId: string, externalId: string): Promise<void> {
  const provider = await getPrisma().provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true } });
  await getPrisma().sportEventRoundMatchGameProviderMapping.create({ data: { sportEventRoundMatchGameId: gameId, providerId: provider.id, externalId } });
}

describe('the Games that may be overdue (#2013)', () => {
  it('reads a synced event\'s Game still scheduled, in progress or postponed that started before the overdue wait, with its provider id, though the event is found by its slots, and none finished, moved, recent or of a test event', async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    const event = await linkedEventStarting(league, at(-30 * HOUR));
    const late = await gameOf(event, { status: MatchStatus.SCHEDULED, scheduledDate: startEnding(OVERDUE_AFTER_MS + HOUR) });
    await mapGame(late.id, 'bdl-late');
    const playing = await gameOf(event, { status: MatchStatus.IN_PROGRESS, scheduledDate: startEnding(OVERDUE_AFTER_MS + HOUR) });
    const postponed = await gameOf(event, { status: MatchStatus.POSTPONED, scheduledDate: at(-POSTPONED_NO_DATE_AFTER_MS - HOUR) });
    await gameOf(event, { status: MatchStatus.COMPLETED, scheduledDate: startEnding(OVERDUE_AFTER_MS + HOUR) });
    await gameOf(event, { status: MatchStatus.SCHEDULED, scheduledDate: at(-HOUR) });
    const moved = await gameOf(event, { status: MatchStatus.SCHEDULED, scheduledDate: startEnding(OVERDUE_AFTER_MS + HOUR) });
    await prisma.sportEventRoundMatchGame.update({ where: { id: moved.id }, data: { movedToGameId: late.id } });
    await prisma.sportEventProviderMapping.deleteMany({ where: { sportEventId: event.id } });
    const testEvent = await linkedEventStarting(league, at(-30 * HOUR));
    await gameOf(testEvent, { status: MatchStatus.SCHEDULED, scheduledDate: startEnding(OVERDUE_AFTER_MS + HOUR) });
    await prisma.sportLeagueSeasonCompetitionSlot.updateMany({ where: { eventSlot: { sportEventId: testEvent.id } }, data: { isTestData: true, label: 'a test slot' } });

    const { result: games, statements } = await recordStatements(() => new PrismaSyncDueWorkReader(getAppPrisma()).findOverdueGames({ leagues: [league], now: NOW }));

    expect(games).toEqual(expect.arrayContaining([
      { sportEventId: event.id, sportLeagueId: league.sportLeagueId, status: MatchStatus.SCHEDULED, scheduledDate: late.scheduledDate, providerGameIds: [{ providerCode: ProviderCode.BALLDONTLIE, externalId: 'bdl-late' }] },
      { sportEventId: event.id, sportLeagueId: league.sportLeagueId, status: MatchStatus.IN_PROGRESS, scheduledDate: playing.scheduledDate, providerGameIds: [] },
      { sportEventId: event.id, sportLeagueId: league.sportLeagueId, status: MatchStatus.POSTPONED, scheduledDate: postponed.scheduledDate, providerGameIds: [] },
    ]));
    expect(games).toHaveLength(3);
    await expect(findUnindexedScans(getPrisma(), statements.map(({ sql }) => ({ sql, test: 'PrismaSyncDueWorkReader.findOverdueGames' })))).resolves.toEqual([]);
  });

  it('reads nothing, sending no statement, when the tick names no league', async () => {
    const { result, statements } = await recordStatements(() => new PrismaSyncDueWorkReader(getAppPrisma()).findOverdueGames({ leagues: [], now: NOW }));

    expect(result).toEqual([]);
    expect(statements).toHaveLength(0);
  });

  /** A sync tick over the real reader and findings, its clock moved by `advance`. */
  async function realTick() {
    const provider = await getPrisma().provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE } });
    let now = NOW;
    const findings = new ProviderSyncFindingService({
      jobs: testJobQueue(),
      repository: new PrismaProviderSyncFindingRepository(getAppPrisma()),
      providers: { all: () => [{ ...provider, leagues: [] }] },
      participants: new ParticipantService(new PrismaParticipantRepository(getAppPrisma()), new PrismaParticipantProviderMappingRepository(getAppPrisma()), testDomainEvents()),
      slotNamePatterns: new PrismaSlotNamePatternRepository(getAppPrisma()),
      now: () => now,
    });
    const jobs = new PrismaBackgroundJobRepository(getAppPrisma());
    const syncTick = new SyncTick({
      sportLeagues: new PrismaSportLeagueRepository(getAppPrisma()),
      dueWork: new PrismaSyncDueWorkReader(getAppPrisma()),
      jobHistory: jobs,
      jobs: new BackgroundJobQueue({ jobs, currentStart: testCurrentJobStart }),
      registry: registryWith(fakeSportDataProvider()),
      schedule: { getConfig: () => Promise.resolve(INGESTION_SCHEDULE_SETTINGS.defaults({})) },
      notifiedProviderCadence: () => undefined,
      quietAfterMs: () => 0,
      leagueSendsNotifications: () => true,
      typicalGameMinutes: () => TYPICAL_GAME_MINUTES,
      statCorrectionHours: () => undefined,
      providerHasPlayerStats: () => true,
      findings,
      jobLock: heldHere(),
      now: () => now,
    });
    return { provider, syncTick, advance: (ms: number) => { now = new Date(now.getTime() + ms); } };
  }

  const findingsOf = (kind: ProviderSyncFindingKind, sportLeagueId: string) => getPrisma().providerSyncFinding.findMany({
    where: { kind, sportLeagueId },
    select: { status: true, severity: true, sportEventId: true, providerId: true, providerValue: true },
  });

  it('raises GAME_OVERDUE on the Game under its provider id on the tick its wait runs out, and resolves it on a tick after the Game completes', async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    const event = await linkedEventStarting(league, at(-30 * HOUR));
    const game = await gameOf(event, { status: MatchStatus.IN_PROGRESS, scheduledDate: startEnding(OVERDUE_AFTER_MS + 30_000) });
    await mapGame(game.id, 'bdl-overdue');
    const { provider, syncTick, advance } = await realTick();

    await syncTick.tick();
    expect(await findingsOf(ProviderSyncFindingKind.GAME_OVERDUE, league.sportLeagueId)).toEqual([{ status: ProviderSyncFindingStatus.OPEN, severity: 'WARNING', sportEventId: event.id, providerId: provider.id, providerValue: 'bdl-overdue' }]);

    await prisma.sportEventRoundMatchGame.update({ where: { id: game.id }, data: { status: MatchStatus.COMPLETED, completedAt: NOW } });
    advance(60_000);
    await syncTick.tick();
    expect(await findingsOf(ProviderSyncFindingKind.GAME_OVERDUE, league.sportLeagueId)).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.RESOLVED, providerValue: 'bdl-overdue' })]);
  });

  it('raises GAME_POSTPONED_NO_DATE, and no GAME_OVERDUE, on a Game the feed postponed a whole postponed wait ago, and resolves it once the feed moves the Game to a new date', async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    const event = await linkedEventStarting(league, at(-30 * HOUR));
    const game = await gameOf(event, { status: MatchStatus.POSTPONED, scheduledDate: at(-POSTPONED_NO_DATE_AFTER_MS - 30_000) });
    await mapGame(game.id, 'bdl-postponed');
    const { provider, syncTick, advance } = await realTick();

    await syncTick.tick();
    expect(await findingsOf(ProviderSyncFindingKind.GAME_POSTPONED_NO_DATE, league.sportLeagueId)).toEqual([{ status: ProviderSyncFindingStatus.OPEN, severity: 'WARNING', sportEventId: event.id, providerId: provider.id, providerValue: 'bdl-postponed' }]);
    expect(await findingsOf(ProviderSyncFindingKind.GAME_OVERDUE, league.sportLeagueId)).toEqual([]);

    const newDate = await gameOf(event, { status: MatchStatus.SCHEDULED, scheduledDate: at(2 * 24 * HOUR) });
    await prisma.sportEventRoundMatchGame.update({ where: { id: game.id }, data: { movedToGameId: newDate.id } });
    advance(60_000);
    await syncTick.tick();
    expect(await findingsOf(ProviderSyncFindingKind.GAME_POSTPONED_NO_DATE, league.sportLeagueId)).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.RESOLVED, providerValue: 'bdl-postponed' })]);
  });
  it('raises SLOT_HAS_NO_GAMES on a covered slot a whole overdue wait past its end with no Game, and resolves it once a Game is placed in it, or a root admin cancels it', async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    const unfilled = await coveredSlotEnded(league, OVERDUE_AFTER_MS + 30_000);
    const abandoned = await coveredSlotEnded(league, OVERDUE_AFTER_MS + 30_000);
    const { provider, syncTick, advance } = await realTick();
    const slotFindings = () => prisma.providerSyncFinding.findMany({
      where: { kind: ProviderSyncFindingKind.SLOT_HAS_NO_GAMES, sportLeagueId: league.sportLeagueId },
      select: { status: true, severity: true, providerId: true, seasonSlotId: true },
      orderBy: { seasonSlotId: 'asc' },
    });
    const finding = (seasonSlotId: string, status: ProviderSyncFindingStatus) => ({ status, severity: 'WARNING', providerId: provider.id, seasonSlotId });
    const bySlot = (rows: Array<{ seasonSlotId: string | null }>) => [...rows].sort((left, right) => String(left.seasonSlotId).localeCompare(String(right.seasonSlotId)));

    await syncTick.tick();
    expect(await slotFindings()).toEqual(bySlot([finding(unfilled.seasonSlotId, ProviderSyncFindingStatus.OPEN), finding(abandoned.seasonSlotId, ProviderSyncFindingStatus.OPEN)]));

    await gameOf(unfilled.event, { status: MatchStatus.SCHEDULED, scheduledDate: at(HOUR) });
    await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: abandoned.seasonSlotId }, data: { status: SeasonSlotStatus.CANCELLED } });
    advance(60_000);
    await syncTick.tick();
    expect(await slotFindings()).toEqual(bySlot([finding(unfilled.seasonSlotId, ProviderSyncFindingStatus.RESOLVED), finding(abandoned.seasonSlotId, ProviderSyncFindingStatus.RESOLVED)]));
  });
});

/**
 * A linked event of the league whose one Season slot ended `endedAgoMs` before NOW, covered by a
 * contest in `status`; the event's slot and its Season slot.
 */
async function coveredSlotEnded(league: SyncedLeagueRef, endedAgoMs: number, status: ContestStatus = ContestStatus.ACTIVE) {
  const event = await linkedEventStarting(league, at(-endedAgoMs - 3 * HOUR));
  const { sportLeagueSeasonCompetitionSlotId: seasonSlotId } = await getPrisma().sportEventSlot.findUniqueOrThrow({ where: { id: event.sportEventSlotId }, select: { sportLeagueSeasonCompetitionSlotId: true } });
  await getPrisma().sportLeagueSeasonCompetitionSlot.update({ where: { id: seasonSlotId }, data: { endsAt: at(-endedAgoMs) } });
  await playerPickContestOn(event.id, status);
  return { event, seasonSlotId };
}

describe('the covered Season slots past their end with no Games (#2383)', () => {
  it('reads a slot a live or open contest covers, still scheduled or in progress, ended, with no Game, and none with a Game, completed, cancelled, not yet ended, covered only by a settled contest, or a test slot', async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    const empty = await coveredSlotEnded(league, HOUR);
    const open = await coveredSlotEnded(league, 2 * HOUR, ContestStatus.OPEN);
    await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: open.seasonSlotId }, data: { status: SeasonSlotStatus.IN_PROGRESS } });
    const played = await coveredSlotEnded(league, HOUR);
    await gameOf(played.event, { status: MatchStatus.COMPLETED, scheduledDate: at(-2 * HOUR) });
    const completed = await coveredSlotEnded(league, HOUR);
    await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: completed.seasonSlotId }, data: { status: SeasonSlotStatus.COMPLETED } });
    const cancelled = await coveredSlotEnded(league, HOUR);
    await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: cancelled.seasonSlotId }, data: { status: SeasonSlotStatus.CANCELLED } });
    await coveredSlotEnded(league, -HOUR);
    await coveredSlotEnded(league, HOUR, ContestStatus.COMPLETED);
    const testSlot = await coveredSlotEnded(league, HOUR);
    await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: testSlot.seasonSlotId }, data: { isTestData: true, label: 'a test slot' } });

    const { result: slots, statements } = await recordStatements(() => new PrismaSyncDueWorkReader(getAppPrisma()).findCoveredSlotsWithoutGames({ leagues: [league], now: NOW }));

    expect(slots).toEqual(expect.arrayContaining([
      { sportLeagueId: league.sportLeagueId, seasonSlotId: empty.seasonSlotId, endsAt: at(-HOUR) },
      { sportLeagueId: league.sportLeagueId, seasonSlotId: open.seasonSlotId, endsAt: at(-2 * HOUR) },
    ]));
    expect(slots).toHaveLength(2);
    expect(statements).toHaveLength(1);
    await expect(findUnindexedScans(getPrisma(), statements.map(({ sql }) => ({ sql, test: 'PrismaSyncDueWorkReader.findCoveredSlotsWithoutGames' })))).resolves.toEqual([]);
  });

  it('reads nothing, sending no statement, when the tick names no league', async () => {
    const { result, statements } = await recordStatements(() => new PrismaSyncDueWorkReader(getAppPrisma()).findCoveredSlotsWithoutGames({ leagues: [], now: NOW }));

    expect(result).toEqual([]);
    expect(statements).toHaveLength(0);
  });

  it('reads in the same statements however many leagues have covered slots with no Games', async () => {
    const leagues: SyncedLeagueRef[] = [];
    await expectSameStatementCount({
      seed: async (count) => {
        for (let index = 0; index < count; index += 1) {
          // poolmaster-allow-query-in-loop: test setup, one synced league with one covered slot past its end per row
          const league = await syncedLeague();
          leagues.push(league);
          // poolmaster-allow-query-in-loop: test setup
          await coveredSlotEnded(league, HOUR);
        }
        return new PrismaSyncDueWorkReader(getAppPrisma());
      },
      call: (reader) => reader.findCoveredSlotsWithoutGames({ leagues, now: NOW }),
      rowsShown: (slots) => slots.length,
    });
  });
});

describe('the migration retiring the old event sync jobs', () => {
  const MIGRATION = join(__dirname, '../../../packages/core-api/prisma/migrations/20271218029600_event_sync_jobs/migration.sql');
  const OLD_TYPES = [
    'MANUAL_EVENT_SYNC', 'PROVIDER_EVENT_SYNC', 'CONTEST_STARTED_EMAILS', 'CONTEST_SETTLED_EMAILS', 'CONTEST_EVENT_CHANGED_EMAILS',
    'SETTLE_SPORT_EVENT_CONTESTS', 'SETTLE_GAME_CONTESTS', 'REBUILD_LEADERBOARDS', 'CONTEST_REOPENED_EMAILS', 'SYNC_LEAGUE_EVENTS',
    'RELEASE_SPORT_EVENT', 'SYNC_EVENT_GAMES_AND_TIERS', 'ACTIVATE_EVENT_CONTESTS', 'FOLLOW_POSTPONED_EVENT_CONTESTS',
    'RESOLVE_MAPPED_PARTICIPANT_FINDINGS', 'REFRESH_SLOT_TIEBREAKERS',
  ];
  class Rollback extends Error {}

  function migrationStatements(): string[] {
    return readFileSync(MIGRATION, 'utf8')
      .split(/;\s*\n/)
      .map((statement) => statement.replace(/^\s*--.*$/gm, '').trim())
      .filter((statement) => statement.length > 0);
  }

  it("deletes the retired types' jobs, queued or finished, and keeps every other job", async () => {
    let kept: string[] = [];
    await expect(getPrisma().$transaction(async (tx) => {
      // The job type as it was before the migration.
      await tx.$executeRawUnsafe('ALTER TYPE "PrismaBackgroundJobType" RENAME TO "PrismaBackgroundJobType_current"');
      await tx.$executeRawUnsafe(`CREATE TYPE "PrismaBackgroundJobType" AS ENUM (${OLD_TYPES.map((type) => `'${type}'`).join(', ')})`);
      await tx.$executeRawUnsafe('ALTER TABLE "background_jobs" ALTER COLUMN "type" TYPE "PrismaBackgroundJobType" USING ("type"::text::"PrismaBackgroundJobType")');
      await tx.$executeRawUnsafe('DROP TYPE "PrismaBackgroundJobType_current"');
      for (const [type, status] of [['MANUAL_EVENT_SYNC', 'QUEUED'], ['PROVIDER_EVENT_SYNC', 'SUCCEEDED'], ['SYNC_LEAGUE_EVENTS', 'QUEUED']] as const) {
        // poolmaster-allow-query-in-loop: three fixture jobs, one of each kind the migration tells apart
        await tx.$executeRaw`${uncachedStatement()} INSERT INTO "background_jobs" ("type", "payload", "status", "trigger", "completed_at") VALUES (${type}::"PrismaBackgroundJobType", '{}'::jsonb, ${status}::"PrismaBackgroundJobStatus", 'SYSTEM'::"PrismaJobTrigger", ${status === 'SUCCEEDED' ? NOW : null})`;
      }
      for (const statement of migrationStatements()) {
        // poolmaster-allow-query-in-loop: the migration's own statements, in order
        await tx.$executeRawUnsafe(statement);
      }
      kept = (await tx.$queryRaw<Array<{ type: string }>>`${uncachedStatement()} SELECT "type"::text AS "type" FROM "background_jobs"`).map((row) => row.type);
      throw new Rollback();
    })).rejects.toBeInstanceOf(Rollback);

    expect(kept).toEqual(['SYNC_LEAGUE_EVENTS']);
  });
});

describe('the migration giving each sync kind an interval per Season state', () => {
  const MIGRATION = join(__dirname, '../../../packages/core-api/prisma/migrations/20271218030000_sync_intervals_by_season_state/migration.sql');
  class Rollback extends Error {}

  it("makes a saved schedule's intervals the in-season ones, keeps each switch, runs the events and field syncs daily off season, keeps live scores' interval, and drops the field's look-ahead days", async () => {
    let migrated: unknown;
    await expect(getPrisma().$transaction(async (tx) => {
      await tx.platformRuntimeConfig.deleteMany({ where: { configKey: 'INGESTION_SCHEDULE_CONFIG' } });
      await tx.platformRuntimeConfig.create({
        data: {
          configKey: 'INGESTION_SCHEDULE_CONFIG',
          configJson: {
            EVENTS: { enabled: false, intervalMinutes: 120 },
            FIELD: { intervalMinutes: 360, lookaheadDays: 14 },
            SCORES: { enabled: true, intervalSeconds: 60 },
          },
        },
      });
      await tx.$executeRawUnsafe(readFileSync(MIGRATION, 'utf8'));
      migrated = (await tx.platformRuntimeConfig.findUniqueOrThrow({ where: { configKey: 'INGESTION_SCHEDULE_CONFIG' } })).configJson;
      throw new Rollback();
    })).rejects.toBeInstanceOf(Rollback);

    expect(migrated).toEqual({
      EVENTS: { enabled: false, intervals: { IN_SEASON: { intervalMinutes: 120 }, OFFSEASON: { intervalMinutes: 1440 } } },
      FIELD: { intervals: { IN_SEASON: { intervalMinutes: 360 }, OFFSEASON: { intervalMinutes: 1440 } } },
      SCORES: { enabled: true, intervals: { IN_SEASON: { intervalSeconds: 60 }, OFFSEASON: { intervalSeconds: 60 } } },
    });
  });
});
