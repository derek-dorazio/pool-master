/**
 * A match holds its seed group's id in place of a copied region label (10h.2f.1). In real Postgres
 * the bracket tables are put back as they were before, a made-up league's matches are labelled as
 * stored data was, the migration's own statements run from its file, and everything is rolled
 * back. The backfill matches a label to its own competition's group by name or code, ignoring
 * case, where exactly one group matches, and leaves every other label without a group. No mocks.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { HomeAway, SlotKind, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { PrismaSportEventRoundMatchRepository } from '../../../packages/core-api/src/adapters/prisma-match-repositories';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { MATCHES_AS_BEFORE_SEED_GROUP_NAMES, migrationStatements, uncachedStatement } from '../../support/put-back-sql';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportPlay } from '../../support/sport-play';
import { eventRoundSlots, fixtureSeasonId } from '../../support/event-edition';
import { deleteTestSportLeagues } from '../../support/test-slots';
import { competitionFor } from '../../support/competitions';

const MIGRATION = join(__dirname, '../../../packages/core-api/prisma/migrations/20271218040700_seed_group_names/migration.sql');

const leagues: string[] = [];
beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await deleteTestSportLeagues(getPrisma(), leagues);
  await teardownIntegrationTests();
});

/** The labels stored on the made-up postseason's first-round matches, by match number. */
const LABELS: Record<number, string | null> = {
  1: 'eastern conference', // a group's name in other case
  2: 'west', // a group's code in other case
  3: 'North', // one group's name and another's code: ambiguous
  4: 'Elsewhere', // only another competition's group
  5: 'Nowhere', // no group at all
  6: null,
};

/**
 * A made-up league's postseason of six first-round matches on one semifinal slot, its competition
 * holding EAST ("Eastern Conference"), WEST ("Western Conference"), N1 ("North") and NORTH
 * ("Upper"), and its regular season's competition holding ELSEWHERE.
 */
async function postseason() {
  const prisma = getPrisma();
  const sport = await prisma.sport.findUniqueOrThrow({ where: { sport: Sport.BASKETBALL }, select: { id: true } });
  const league = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.BASKETBALL), sportId: sport.id, name: `Seed Group League ${randomUUID().slice(0, 8)}` },
  });
  leagues.push(league.id);
  const sportLeagueSeasonId = await fixtureSeasonId(prisma, league.id, 2026);
  const startDate = new Date('2026-05-01T00:00:00.000Z');
  const event = await prisma.sportEvent.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId, name: 'Grouped Playoffs', startDate, status: SportEventStatus.DRAFT }, select: { id: true } });
  const [sportEventSlotId] = await eventRoundSlots(prisma, event.id, [{ slotKind: SlotKind.SEMIFINAL }], { isTestData: false });
  await prisma.sportEventRound.create({ data: { sportEventId: event.id, sportEventSlotId, roundNumber: 1, scheduledDate: startDate } });
  const postseasonId = (await prisma.sportLeagueSeasonCompetitionSlot.findFirstOrThrow({
    where: { eventSlot: { sportEventId: event.id } }, select: { definition: { select: { sportLeagueCompetitionId: true } } },
  })).definition.sportLeagueCompetitionId;
  const { competitionId: regularId } = await competitionFor(prisma, { sportLeagueId: league.id, phase: 'REGULAR' });
  const group = async (sportLeagueCompetitionId: string, code: string, name: string, orderIndex: number) => (await prisma.sportLeagueCompetitionSeedGroup.create({
    data: { sportLeagueId: league.id, sportLeagueCompetitionId, code, name, description: `The test league's ${name}.`, orderIndex, namedPerSeason: false },
    select: { id: true },
  })).id;
  const groups = {
    east: await group(postseasonId, 'EAST', 'Eastern Conference', 1),
    west: await group(postseasonId, 'WEST', 'Western Conference', 2),
    north: await group(postseasonId, 'N1', 'North', 3),
    upper: await group(postseasonId, 'NORTH', 'Upper', 4),
    elsewhere: await group(regularId, 'ELSEWHERE', 'Elsewhere', 1),
  };
  await new PrismaSportEventRoundMatchRepository(prisma).replaceBracket(event.id, Object.keys(LABELS).map((matchNumber) => ({
    id: randomUUID(), roundNumber: 1, matchNumber: Number(matchNumber), isNeutralSite: true, scheduledDate: null, advancesToMatchId: null, advancesToSideNumber: null, loserAdvancesToMatchId: null, loserAdvancesToSideNumber: null, seedGroupId: null,
    sides: [{ sideNumber: 1, sportEventParticipantId: null, homeAway: HomeAway.NONE }, { sideNumber: 2, sportEventParticipantId: null, homeAway: HomeAway.NONE }],
  })));
  return { eventId: event.id, groups };
}

class Rollback extends Error {}

/** Runs the migration on the put-back tables with the matches labelled, and rolls it back: each match's group by match number. */
async function migrate(eventId: string): Promise<Record<number, string | null>> {
  return getPrisma().$transaction(async (tx) => {
    for (const statement of MATCHES_AS_BEFORE_SEED_GROUP_NAMES) {
      // poolmaster-allow-query-in-loop: the put-back statements, in order
      await tx.$executeRawUnsafe(statement);
    }
    for (const [matchNumber, label] of Object.entries(LABELS)) {
      // poolmaster-allow-query-in-loop: one stored label per made-up match
      await tx.$executeRaw`UPDATE "sport_event_round_matches" SET "region_label" = ${label} WHERE "sport_event_id" = ${eventId}::uuid AND "match_number" = ${Number(matchNumber)}`;
    }
    for (const statement of migrationStatements(MIGRATION)) {
      // poolmaster-allow-query-in-loop: the migration's own statements, in order
      await tx.$executeRawUnsafe(statement);
    }
    const rows = await tx.$queryRaw<{ match_number: number; seed_group_id: string | null }[]>`${uncachedStatement()} SELECT "match_number", "seed_group_id" FROM "sport_event_round_matches" WHERE "sport_event_id" = ${eventId}::uuid ORDER BY "match_number"`;
    throw new Rollback(JSON.stringify(Object.fromEntries(rows.map((row) => [row.match_number, row.seed_group_id]))));
  }, { timeout: 30_000 }).catch((error: unknown) => {
    if (error instanceof Rollback) return JSON.parse(error.message) as Record<number, string | null>;
    throw error;
  });
}

describe('the seed group names migration', () => {
  it('gives a labelled match the one group of its own competition whose name or code the label is, ignoring case, and leaves an ambiguous label, another competition\'s group, an unknown label and no label without a group', async () => {
    const { eventId, groups } = await postseason();

    await expect(migrate(eventId)).resolves.toEqual({ 1: groups.east, 2: groups.west, 3: null, 4: null, 5: null, 6: null });
  });
});
