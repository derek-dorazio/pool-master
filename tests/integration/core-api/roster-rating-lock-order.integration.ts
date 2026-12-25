import { ProviderCode } from '@poolmaster/shared/domain';
/**
 * #3302 — the roster sync and the player rating job write the same Season roster rows. Each takes
 * the rows it writes in one order (id order), so the two running at once on one Season wait for
 * each other instead of deadlocking. Real Postgres, real repositories; no mocks.
 */
import { randomUUID } from 'node:crypto';
import { ParticipantType, Sport } from '@poolmaster/shared/domain';
import { PrismaPlayerRatingRepository } from '../../../packages/core-api/src/adapters/prisma-player-rating-repository';
import { PrismaSportLeagueRosterRepository } from '../../../packages/core-api/src/adapters/prisma-sport-league-roster-repository';
import { cleanupTestData, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests, asJobUnit } from '../helpers';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportPlay } from '../../support/sport-play';
import { fixtureSeasonId } from '../../support/event-edition';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { deleteTestSportLeagues } from '../../support/test-slots';
import { rowLocksOver } from '../../support/lock-code';

/** A roster write that met no standing override of a player's name (#3285). */
const FEED_NAMES_NO_OVERRIDES = { source: { kind: 'FEED', providerCode: ProviderCode.BALLDONTLIE }, at: new Date('2026-10-05T00:00:00Z'), overrideEffects: [] } as const;

const leagues: string[] = [];
beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  const prisma = getPrisma();
  await prisma.sportLeagueSeasonTeamRosterPlayer.deleteMany({ where: { sportLeagueId: { in: leagues } } });
  await prisma.sportLeagueSeasonTeam.deleteMany({ where: { sportLeagueId: { in: leagues } } });
  await prisma.sportLeagueParticipantProviderMapping.deleteMany({ where: { sportLeagueId: { in: leagues } } });
  await prisma.sportLeagueParticipant.deleteMany({ where: { sportLeagueId: { in: leagues } } });
  await deleteTestSportLeagues(prisma, leagues);
  await cleanupTestData();
  await teardownIntegrationTests();
});

const SEEN_BEFORE = new Date('2026-10-01T00:00:00Z');
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A Season with two rostered players, each fed by the test provider; the rows in id order. */
async function twoPlayerSeason() {
  const prisma = getPrisma();
  const sport = await prisma.sport.findUniqueOrThrow({ where: { sport: Sport.BASKETBALL }, select: { id: true } });
  const league = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.BASKETBALL), sportId: sport.id, name: `Roster Lock ${randomUUID().slice(0, 8)}` },
  });
  leagues.push(league.id);
  const sportLeagueId = league.id;
  const sportLeagueSeasonId = await fixtureSeasonId(prisma, sportLeagueId, 2026);
  const team = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId, name: 'Lock Team', participantType: ParticipantType.TEAM } });
  const seasonTeam = await prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId, sportLeagueSeasonId, participantId: team.id } });
  const [guard, forward] = await Promise.all([['G', 1], ['F', 2]].map(([code, displayOrder]) => prisma.sportLeaguePosition.create({
    data: { sportLeagueId, code: code as string, displayOrder: displayOrder as number, isFieldEligible: true },
  })));
  for (const [name, externalId] of [['Player One', '9101'], ['Player Two', '9102']]) {
    const player = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId, name, participantType: ParticipantType.INDIVIDUAL } });
    await prisma.sportLeagueParticipantProviderMapping.create({
      data: { participantId: player.id, sportLeagueId, participantType: ParticipantType.INDIVIDUAL, providerId: BALLDONTLIE_TEST_PROVIDER_ID, externalId },
    });
    await prisma.sportLeagueSeasonTeamRosterPlayer.create({
      data: { sportLeagueId, sportLeagueSeasonId, participantId: player.id, seasonTeamId: seasonTeam.id, sportLeaguePositionId: guard.id, lastSeenAt: SEEN_BEFORE },
    });
  }
  const [low, high] = await prisma.sportLeagueSeasonTeamRosterPlayer.findMany({
    where: { sportLeagueSeasonId },
    orderBy: { id: 'asc' },
    select: { id: true, participantId: true },
  });
  return { sportLeagueId, sportLeagueSeasonId, seasonTeamId: seasonTeam.id, forwardId: forward.id, low, high };
}

describe('roster sync and player rating on one Season (#3302)', () => {
  it('lets a roster sync and a rating write of the same rows both finish, one waiting for the other, where each used to lock them in its own order and deadlock', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, sportLeagueSeasonId, seasonTeamId, forwardId, low, high } = await twoPlayerSeason();

    // Holds the lower row's player's feed mapping, which the roster sync marks seen after it moves
    // that player's row and before it marks the rows seen, so the sync pauses between the two.
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => { release = resolve; });
    let held: () => void = () => undefined;
    const holding = new Promise<void>((resolve) => { held = resolve; });
    const mappingHolder = prisma.$transaction(async (tx) => {
      await tx.sportLeagueParticipantProviderMapping.updateMany({ where: { participantId: low.participantId }, data: { lastSeenAt: new Date() } });
      held();
      await released;
    }, { timeout: 20_000 });
    await holding;

    // The sync moves the lower row's player (to forward) and marks both players seen.
    const rosterSync = asJobUnit(() => new PrismaSportLeagueRosterRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).applyRoster({
      sportLeagueId, sportLeagueSeasonId, providerId: BALLDONTLIE_TEST_PROVIDER_ID,
      newPlayers: [], renamedPlayers: [], enterableFacts: FEED_NAMES_NO_OVERRIDES, newRows: [],
      movedRows: [{ participantId: low.participantId, seasonTeamId, sportLeaguePositionId: forwardId }],
      seenPlayerIds: [low.participantId, high.participantId], seenAt: new Date(), jobs: [],
    }));
    await pause(500);
    // The rating job writes the higher row's rating first: one statement per distinct rating.
    const ratingWrite = asJobUnit(() => new PrismaPlayerRatingRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).writeRatings({
      writes: [{ rosterRowId: high.id, rating: 1.5 }, { rosterRowId: low.id, rating: 2.5 }],
      ratingAsOfSeasonSlotId: null,
      ratedAt: new Date(),
      jobs: [],
    }));
    await pause(500);
    release();

    const results = await Promise.allSettled([rosterSync, ratingWrite, mappingHolder]);

    expect(results.map((result) => (result.status === 'rejected' ? String(result.reason) : result.status))).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
    const rows = await prisma.sportLeagueSeasonTeamRosterPlayer.findMany({
      where: { sportLeagueSeasonId },
      orderBy: { id: 'asc' },
      select: { sportLeaguePositionId: true, rating: true, lastSeenAt: true },
    });
    expect(rows.map((row) => [row.rating, row.lastSeenAt > SEEN_BEFORE])).toEqual([[2.5, true], [1.5, true]]);
    expect(rows[0]?.sportLeaguePositionId).toBe(forwardId);
  }, 30_000);
});
