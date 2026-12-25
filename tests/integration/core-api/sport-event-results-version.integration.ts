/**
 * An event's results version (#3113): one more on every write that changes the event's results,
 * written in the writer's own unit of work with its board rebuild, and taken under the event's
 * lock, so two writers of one event's results come one after the other with a version each.
 * A root admin's writers of a match's results are run here as their routes run them; the feed's
 * batch of results, and the other writers, are tested with their own (game scores, player scores,
 * slot tiebreakers, settlement, pick voids, the field sync, test series games, golf and races).
 */
import { ADMIN_SOURCE } from '../../support/fed-facts';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { BackgroundJobType, MATCH_INITIAL_STATUS, MatchStatus, PeriodKind, SportEventStatus } from '@poolmaster/shared/domain';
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
    { enterGameStatus: viaRootAdminWriteRoute, saveSideLine: viaRootAdminWriteRoute },
  );
}

/** A week of two games under way, as the app reads it: a result in one moves no event status. */
async function week() {
  const { event } = await underWay(await seedFootballWeek({ games: 2, startDate: new Date(Date.now() - 60 * 60 * 1000), status: SportEventStatus.IN_PROGRESS }));
  const [game] = await new PrismaSportEventRoundMatchRepository(getAppPrisma()).findBySportEvent(event.id);
  return { event, game: expectDefined(game) };
}

/** The week with its games kicked off, as the feed's status sends them: a final is taken only from a Game under way. */
async function underWay<T extends { event: { id: string } }>(week: T): Promise<T> {
  await getPrisma().sportEventRoundMatchGame.updateMany({ where: { sportEventId: week.event.id }, data: { status: MatchStatus.IN_PROGRESS } });
  return week;
}

/** A root admin's final for each side of the game's Game 1, each saved as the side's line, in the order given. */
async function enterFinals(sportEventId: string, game: { games: ReadonlyArray<{ id: string }> }, finals: ReadonlyArray<{ sideNumber: number; score: number }>) {
  const gameId = expectDefined(game.games[0]).id;
  for (const { sideNumber, score } of finals) await matchResults().saveSideLine(sportEventId, gameId, sideNumber, { final: { score, shootoutScore: null } }, ADMIN_SOURCE);
}

/** The home side's win, 20 to 17. */
const homeWins = [{ sideNumber: HOME_SIDE, score: 20 }, { sideNumber: AWAY_SIDE, score: 17 }];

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
  it('moves the version with each side\'s final a root admin saves, again with a corrected score, and not with the same score saved again', async () => {
    const { event, game } = await week();
    const since = await resultsVersionsSince([event.id]);
    const moved = async () => (await since())[0];

    await enterFinals(event.id, game, homeWins);
    const entered = await moved();
    await enterFinals(event.id, game, [{ sideNumber: HOME_SIDE, score: 21 }]);
    const corrected = await moved();
    await enterFinals(event.id, game, [{ sideNumber: HOME_SIDE, score: 21 }]);

    // Each side's final is its own write, so the two finals move it twice and the correction once more.
    expect([entered, corrected, await moved()]).toEqual([2, 3, 3]);
  });

  it('moves the version with a cancelled game, and not when the game is cancelled again', async () => {
    const { event, game } = await week();
    const since = await resultsVersionsSince([event.id]);
    const moved = async () => (await since())[0];

    const { id: gameOneId } = await getPrisma().sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: game.id, gameNumber: 1 }, select: { id: true } });
    const bracket = () => new PrismaSportEventRoundMatchRepository(getAppPrisma()).findBySportEvent(event.id);
    await matchResults().enterGameStatus(event.id, gameOneId, MatchStatus.CANCELLED, await bracket());
    const cancelled = await moved();
    await matchResults().enterGameStatus(event.id, gameOneId, MatchStatus.CANCELLED, await bracket());

    expect(cancelled).toBeGreaterThan(0);
    expect(await moved()).toBe(cancelled);
  });

  it('moves the version with a side\'s quarter score, and not with the same quarter saved again', async () => {
    const { event, game } = await week();
    const since = await resultsVersionsSince([event.id]);
    const moved = async () => (await since())[0];
    const gameId = expectDefined(game.games[0]).id;
    const line = { periodScores: [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 7 }] };

    await matchResults().saveSideLine(event.id, gameId, HOME_SIDE, line, ADMIN_SOURCE);
    await matchResults().saveSideLine(event.id, gameId, HOME_SIDE, line, ADMIN_SOURCE);

    expect(await moved()).toBe(1);
  });

  it('makes a root admin\'s final wait while another writer holds the event, then writes it with a version of its own after that writer\'s', async () => {
    const { event, game } = await week();
    const since = await resultsVersionsSince([event.id]);
    const moved = async () => (await since())[0];
    const other = holdSportEventLock(getPrisma(), event.id);
    const pid = await other.ready;

    const entered = enterFinals(event.id, game, homeWins.slice(0, 1));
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

});

describe('a cancelled game clears the event pages (#3913)', () => {
  it('queues one clear for a root admin\'s cancelled game, which a pick\'em or survivor offer counts, in a week the cancellation does not finish', async () => {
    // Three games, so the cancellation finishes no slot, whose status a page shows too.
    const { event } = await underWay(await seedFootballWeek({ games: 3, startDate: new Date(Date.now() - 60 * 60 * 1000), status: SportEventStatus.IN_PROGRESS }));
    const bracket = () => new PrismaSportEventRoundMatchRepository(getAppPrisma()).findBySportEvent(event.id);
    const gameOne = expectDefined(expectDefined((await bracket())[0]).games[0]).id;
    await getPrisma().backgroundJob.deleteMany({ where: { type: BackgroundJobType.CLEAR_EVENT_PAGES } });

    await matchResults().enterGameStatus(event.id, gameOne, MatchStatus.CANCELLED, await bracket());

    expect(await getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.CLEAR_EVENT_PAGES } })).toBe(1);
  });

  it('queues one clear for a cancelled game a root admin puts back on the schedule, the other direction of the same change', async () => {
    const { event } = await underWay(await seedFootballWeek({ games: 3, startDate: new Date(Date.now() - 60 * 60 * 1000), status: SportEventStatus.IN_PROGRESS }));
    const bracket = () => new PrismaSportEventRoundMatchRepository(getAppPrisma()).findBySportEvent(event.id);
    const gameOne = expectDefined(expectDefined((await bracket())[0]).games[0]).id;
    await matchResults().enterGameStatus(event.id, gameOne, MatchStatus.CANCELLED, await bracket());
    await getPrisma().backgroundJob.deleteMany({ where: { type: BackgroundJobType.CLEAR_EVENT_PAGES } });

    await matchResults().enterGameStatus(event.id, gameOne, MATCH_INITIAL_STATUS, await bracket());

    expect(await getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.CLEAR_EVENT_PAGES } })).toBe(1);
  });
});
