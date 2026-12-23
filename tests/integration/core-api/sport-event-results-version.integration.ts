/**
 * An event's results version (#3113): one more on every write that changes the event's results,
 * written in the writer's own unit of work with its board rebuild, and taken under the event's
 * lock, so two writers of one event's results come one after the other with a version each.
 * Each writer of a match's results is run here as its route or job runs it; the other writers'
 * tests sit with their own (game player scores, slot tiebreakers, settlement, pick voids, the
 * field sync, test series games, the stroke-play and race results).
 */
import { TEST_DATA_SOURCE, FED_FACTS } from '../../support/fed-facts';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { BackgroundJobType, PeriodKind, SportEventStatus, matchPlaceOf } from '@poolmaster/shared/domain';
import { PrismaSportEventRepository, PrismaSportEventRoundMatchRepository } from '../../../packages/core-api/src/adapters';
import { createMatchResultService } from '../../../packages/core-api/src/modules/events/wiring';
import { expectDefined } from '../../support/expect-defined';
import { testDomainEvents } from '../../support/domain-events';
import { AWAY_SIDE, HOME_SIDE } from '../../support/match-sides';
import { cleanupTestData, getAppPrisma, getPrisma, integrationAdapters, integrationBackgroundJobs, integrationEventDerivations, integrationSyncFindings, setupIntegrationTests, teardownIntegrationTests, viaJobUnit, viaRootAdminWriteRoute } from '../helpers';
import { calledVia, SYSTEM_START } from '../../support/in-memory-background-jobs';
import { eventRebuildJob } from '../../support/recording-leaderboard-rebuilds';
import { seedFootballWeek } from '../list-route-seeds';
import { holdSportEventLock, waitUntilBlockedBy } from '../contest-lock';
import { resultsVersionsSince } from '../results-version';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** The app's match result writer: the feed's results as its sync job records them, a root admin's through their routes. */
function matchResults() {
  return calledVia(
    createMatchResultService(integrationAdapters(), testDomainEvents({ queue: integrationBackgroundJobs().queue }), integrationSyncFindings(), integrationEventDerivations(), () => new Date()),
    { recordResult: viaJobUnit, enterResult: viaRootAdminWriteRoute, cancelMatch: viaRootAdminWriteRoute, saveSideLine: viaRootAdminWriteRoute },
  );
}

/** A week of two games under way, as the app reads it: a result in one moves no event status. */
async function week() {
  const { event } = await seedFootballWeek({ games: 2, startDate: new Date(Date.now() - 60 * 60 * 1000), status: SportEventStatus.IN_PROGRESS });
  const [game] = await new PrismaSportEventRoundMatchRepository(getAppPrisma()).findBySportEvent(event.id);
  return { event, game: expectDefined(game) };
}

const homeWins = { winnerSideNumber: HOME_SIDE, sides: [{ sideNumber: AWAY_SIDE, score: 17 }, { sideNumber: HOME_SIDE, score: 20 }] };

/** The event's board rebuild jobs on the job table. */
function rebuildJobs(sportEventId: string) {
  return getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.REBUILD_LEADERBOARDS, sportEventId } });
}

describe('PrismaSportEventRepository.markResultsChanged (#3113)', () => {
  it('[leaves-others] gives each event named one more results version with the jobs written alongside, leaving another event\'s version as it was', async () => {
    const [mine, also, other] = await Promise.all([week(), week(), week()]);
    const repository = new PrismaSportEventRepository(getAppPrisma());
    const moved = await resultsVersionsSince([mine.event.id, also.event.id, other.event.id]);

    await repository.markResultsChanged([mine.event.id, also.event.id], [eventRebuildJob(mine.event.id, SYSTEM_START)]);
    await repository.markResultsChanged([mine.event.id], []);

    expect(await moved()).toEqual([2, 1, 0]);
    expect(await rebuildJobs(mine.event.id)).toBe(1);
  });

  it('writes nothing when asked about no event and given no job, and names no event that does not exist', async () => {
    const { event } = await week();
    const repository = new PrismaSportEventRepository(getAppPrisma());
    const moved = await resultsVersionsSince([event.id]);

    await repository.markResultsChanged([], []);
    await repository.markResultsChanged([randomUUID()], []);

    expect(await moved()).toEqual([0]);
  });
});

describe('a match\'s results writers give its event a new results version (#3113)', () => {
  it('moves the version once with a result the feed records, with the board rebuild in the same unit of work, and not again when the feed sends the same result on its next tick [run-twice]', async () => {
    const { event, game } = await week();
    const since = await resultsVersionsSince([event.id]);
    const moved = async () => (await since())[0];

    await matchResults().recordResult(event.id, matchPlaceOf(game), homeWins, FED_FACTS);
    expect(await moved()).toBe(1);
    expect(await rebuildJobs(event.id)).toBe(1);

    await matchResults().recordResult(event.id, matchPlaceOf(game), homeWins, FED_FACTS);
    expect(await moved()).toBe(1);
  });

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

    await matchResults().cancelMatch(event.id, matchPlaceOf(game));
    const cancelled = await moved();
    await matchResults().cancelMatch(event.id, matchPlaceOf(game));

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
