/**
 * An event's results version (#3113): one more on every write that changes the event's results,
 * written in the writer's own unit of work with its board rebuild, and taken under the event's
 * lock, so two writers of one event's results come one after the other with a version each.
 * A root admin's writers of a match's results are run here as their routes run them; the feed's
 * batch of results, and the other writers, are tested with their own (game scores, player scores,
 * slot tiebreakers, settlement, pick voids, the field sync, test series games, golf and races).
 */
import { TEST_DATA_SOURCE } from '../../support/fed-facts';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { BackgroundJobType, MatchStatus, PeriodKind, SportEventStatus, matchPlaceOf } from '@poolmaster/shared/domain';
import { PrismaSportEventRepository, PrismaSportEventRoundMatchRepository } from '../../../packages/core-api/src/adapters';
import { createMatchResultService } from '../../../packages/core-api/src/modules/events/wiring';
import { expectDefined } from '../../support/expect-defined';
import { testDomainEvents } from '../../support/domain-events';
import { AWAY_SIDE, HOME_SIDE } from '../../support/match-sides';
import { cleanupTestData, createTestUser, eachCallAsWriteRoute, getApp, getAppPrisma, getPrisma, integrationAdapters, integrationBackgroundJobs, integrationEventDerivations, integrationSyncFindings, setupIntegrationTests, teardownIntegrationTests, viaRootAdminWriteRoute } from '../helpers';
import { calledVia, SYSTEM_START } from '../../support/in-memory-background-jobs';
import { eventLiveStandingsJob } from '../../support/live-standings-jobs';
import { seedFootballWeek } from '../list-route-seeds';
import { holdSportEventLock, waitUntilBlockedBy } from '../contest-lock';
import { resultsVersionsSince } from '../results-version';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** The app's match result writer, as a root admin's routes call it. */
function matchResults() {
  return calledVia(
    createMatchResultService(integrationAdapters(), testDomainEvents({ queue: integrationBackgroundJobs().queue }), integrationSyncFindings(), integrationEventDerivations(), () => new Date()),
    { enterResult: viaRootAdminWriteRoute, enterGameStatus: viaRootAdminWriteRoute, saveSideLine: viaRootAdminWriteRoute },
  );
}

/** A week of two games under way, as the app reads it: a result in one moves no event status. */
async function week() {
  const { event } = await seedFootballWeek({ games: 2, startDate: new Date(Date.now() - 60 * 60 * 1000), status: SportEventStatus.IN_PROGRESS });
  const [game] = await new PrismaSportEventRoundMatchRepository(getAppPrisma()).findBySportEvent(event.id);
  return { event, game: expectDefined(game) };
}

const homeWins = { winnerSideNumber: HOME_SIDE, sides: [{ sideNumber: AWAY_SIDE, score: 17 }, { sideNumber: HOME_SIDE, score: 20 }] };

/** The event's live standings jobs on the job table. */
function rebuildJobs(sportEventId: string) {
  return getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS, sportEventId } });
}

describe('PrismaSportEventRepository.markResultsChanged (#3113)', () => {
  it('[leaves-others] gives each event named one more results version with the jobs written alongside, leaving another event\'s version as it was', async () => {
    const [mine, also, other] = await Promise.all([week(), week(), week()]);
    const repository = eachCallAsWriteRoute(new PrismaSportEventRepository(getAppPrisma()), ['markResultsChanged']);
    const moved = await resultsVersionsSince([mine.event.id, also.event.id, other.event.id]);

    await repository.markResultsChanged([mine.event.id, also.event.id], [eventLiveStandingsJob(mine.event.id, SYSTEM_START)]);
    await repository.markResultsChanged([mine.event.id], []);

    expect(await moved()).toEqual([2, 1, 0]);
    expect(await rebuildJobs(mine.event.id)).toBe(1);
  });

  it('writes nothing when asked about no event and given no job, and names no event that does not exist', async () => {
    const { event } = await week();
    const repository = eachCallAsWriteRoute(new PrismaSportEventRepository(getAppPrisma()), ['markResultsChanged']);
    const moved = await resultsVersionsSince([event.id]);

    await repository.markResultsChanged([], []);
    await repository.markResultsChanged([randomUUID()], []);

    expect(await moved()).toEqual([0]);
  });
});

describe('a match\'s results writers give its event a new results version (#3113)', () => {
  it('moves the version with a root admin\'s result, again with a corrected score, and not with the same result entered again', async () => {
    const { event, game } = await week();
    const since = await resultsVersionsSince([event.id]);
    const moved = async () => (await since())[0];

    await matchResults().enterResult(event.id, matchPlaceOf(game), homeWins, TEST_DATA_SOURCE);
    await matchResults().enterResult(event.id, matchPlaceOf(game), { ...homeWins, sides: [{ sideNumber: AWAY_SIDE, score: 17 }, { sideNumber: HOME_SIDE, score: 21 }] }, TEST_DATA_SOURCE);
    const corrected = await moved();
    await matchResults().enterResult(event.id, matchPlaceOf(game), { ...homeWins, sides: [{ sideNumber: AWAY_SIDE, score: 17 }, { sideNumber: HOME_SIDE, score: 21 }] }, TEST_DATA_SOURCE);

    expect(corrected).toBe(2);
    expect(await moved()).toBe(2);
  });

  it('moves the version with a cancelled game, and not when the game is cancelled again', async () => {
    const { event, game } = await week();
    const since = await resultsVersionsSince([event.id]);
    const moved = async () => (await since())[0];

    const { id: gameOneId } = await getPrisma().sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: game.id, gameNumber: 1 }, select: { id: true } });
    await matchResults().enterGameStatus(event.id, gameOneId, MatchStatus.CANCELLED);
    const cancelled = await moved();
    await matchResults().enterGameStatus(event.id, gameOneId, MatchStatus.CANCELLED);

    expect(cancelled).toBeGreaterThan(0);
    expect(await moved()).toBe(cancelled);
  });

  it('moves the version with a side\'s quarter score, and not with the same quarter saved again', async () => {
    const { event, game } = await week();
    const since = await resultsVersionsSince([event.id]);
    const moved = async () => (await since())[0];
    const gameId = expectDefined(game.games[0]).id;
    const line = { periodScores: [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 7 }] };

    await matchResults().saveSideLine(event.id, gameId, HOME_SIDE, line, TEST_DATA_SOURCE);
    await matchResults().saveSideLine(event.id, gameId, HOME_SIDE, line, TEST_DATA_SOURCE);

    expect(await moved()).toBe(1);
  });

  it('makes a root admin\'s result wait while another writer holds the event, then writes it with a version of its own after that writer\'s', async () => {
    const { event, game } = await week();
    const since = await resultsVersionsSince([event.id]);
    const moved = async () => (await since())[0];
    const other = holdSportEventLock(getPrisma(), event.id);
    const pid = await other.ready;

    const entered = matchResults().enterResult(event.id, matchPlaceOf(game), homeWins, TEST_DATA_SOURCE);
    await waitUntilBlockedBy(getPrisma(), pid);
    // The other writer's results, committed while the entry waits.
    await other.release((tx) => tx.sportEvent.update({ where: { id: event.id }, data: { resultsVersion: { increment: 1 } } }));
    await entered;

    expect(await moved()).toBe(2);
  });
});

describe('an event\'s own writes give it a new results version (#3113)', () => {
  it('moves the version once with a root admin\'s edit of the event, and not when the same values are sent again', async () => {
    const { event } = await week();
    const admin = await createTestUser({ isRootAdmin: true });
    const edit = () => getApp().inject({ method: 'PATCH', url: `/api/v1/events/${event.id}`, headers: admin.headers, payload: { autoLifecycleEnabled: false } });
    const moved = await resultsVersionsSince([event.id]);

    expect((await edit()).statusCode).toBe(200);
    await expect(moved()).resolves.toEqual([1]);
    expect((await edit()).statusCode).toBe(200);
    await expect(moved()).resolves.toEqual([1]);
  });

  it('moves the version with the event\'s status move in the same write, beside the result that made it', async () => {
    const { event } = await seedFootballWeek({ games: 1, startDate: new Date(Date.now() - 60 * 60 * 1000), status: SportEventStatus.IN_PROGRESS });
    const game = expectDefined((await new PrismaSportEventRoundMatchRepository(getAppPrisma()).findBySportEvent(event.id))[0]);
    const moved = await resultsVersionsSince([event.id]);

    await matchResults().enterResult(event.id, matchPlaceOf(game), homeWins, TEST_DATA_SOURCE);

    // The week's only game decided moves the event out of IN_PROGRESS: one version for the status move, one for the result.
    const { status } = await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: event.id }, select: { status: true } });
    expect(status).not.toBe(SportEventStatus.IN_PROGRESS);
    await expect(moved()).resolves.toEqual([2]);
  });
});
