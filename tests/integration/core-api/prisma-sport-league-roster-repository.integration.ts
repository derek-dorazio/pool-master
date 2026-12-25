import { ProviderCode } from '@poolmaster/shared/domain';
/**
 * The roster sync's write (#2025) against real Postgres: a traded player's Season row moves to their
 * new team and position, and another player's row is left as it was. No mocks.
 */
import { randomUUID } from 'node:crypto';
import { ParticipantType, Sport } from '@poolmaster/shared/domain';
import { PrismaSportLeagueRosterRepository } from '../../../packages/core-api/src/adapters/prisma-sport-league-roster-repository';
import { cleanupTestData, eachCallAsWriteRoute, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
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
  await prisma.sportLeagueParticipant.deleteMany({ where: { sportLeagueId: { in: leagues } } });
  await deleteTestSportLeagues(prisma, leagues);
  await cleanupTestData();
  await teardownIntegrationTests();
});

describe('PrismaSportLeagueRosterRepository.applyRoster', () => {
  it('[leaves-others] moves a traded player\'s Season row to the new team and position and marks the listed players seen, leaving another player\'s row on its team', async () => {
    const prisma = getPrisma();
    const sport = await prisma.sport.findUniqueOrThrow({ where: { sport: Sport.BASKETBALL }, select: { id: true } });
    const league = await prisma.sportLeague.create({
      data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.BASKETBALL), sportId: sport.id, name: `Roster Write ${randomUUID().slice(0, 8)}` },
    });
    leagues.push(league.id);
    const sportLeagueId = league.id;
    const sportLeagueSeasonId = await fixtureSeasonId(prisma, sportLeagueId, 2026);
    const team = (name: string) => prisma.sportLeagueParticipant.create({ data: { sportLeagueId, name, participantType: ParticipantType.TEAM } });
    const [from, to] = [await team('From Team'), await team('To Team')];
    const [fromRow, toRow] = await Promise.all([from, to].map((row) => prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId, sportLeagueSeasonId, participantId: row.id } })));
    const [guard, forward] = await Promise.all([['G', 1], ['F', 2]].map(([code, displayOrder]) => prisma.sportLeaguePosition.create({
      data: { sportLeagueId, code: code as string, displayOrder: displayOrder as number, isFieldEligible: true },
    })));
    const player = (name: string) => prisma.sportLeagueParticipant.create({ data: { sportLeagueId, name, participantType: ParticipantType.INDIVIDUAL } });
    const [traded, stays] = [await player('Traded Player'), await player('Staying Player')];
    const before = new Date('2026-10-01T00:00:00Z');
    await prisma.sportLeagueSeasonTeamRosterPlayer.createMany({
      data: [traded, stays].map((row) => ({ sportLeagueId, sportLeagueSeasonId, participantId: row.id, seasonTeamId: fromRow.id, sportLeaguePositionId: guard.id, lastSeenAt: before })),
    });
    const seenAt = new Date('2026-10-05T00:00:00Z');

    await eachCallAsWriteRoute(new PrismaSportLeagueRosterRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['applyRoster']).applyRoster({
      sportLeagueId, sportLeagueSeasonId, providerId: BALLDONTLIE_TEST_PROVIDER_ID,
      newPlayers: [], renamedPlayers: [], enterableFacts: FEED_NAMES_NO_OVERRIDES, newRows: [],
      movedRows: [{ participantId: traded.id, seasonTeamId: toRow.id, sportLeaguePositionId: forward.id }],
      seenPlayerIds: [traded.id], seenAt, jobs: [],
    });

    const rows = await prisma.sportLeagueSeasonTeamRosterPlayer.findMany({ where: { sportLeagueSeasonId }, select: { participantId: true, seasonTeamId: true, sportLeaguePositionId: true, lastSeenAt: true } });
    expect(rows.find((row) => row.participantId === traded.id)).toEqual({ participantId: traded.id, seasonTeamId: toRow.id, sportLeaguePositionId: forward.id, lastSeenAt: seenAt });
    expect(rows.find((row) => row.participantId === stays.id)).toEqual({ participantId: stays.id, seasonTeamId: fromRow.id, sportLeaguePositionId: guard.id, lastSeenAt: before });
  });
});
