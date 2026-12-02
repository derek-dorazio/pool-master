/**
 * A seated event's playoff seed lives only on its Season seat (#2182, 10h.2c.5, migration 037600).
 * In real Postgres the seat table is put back as it was before, made-up postseasons are set up on
 * it, the migration's own statements run from its file, and everything is rolled back. No mocks.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { SlotKind, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { migrationStatements, SEATS_AS_BEFORE_SEED_ON_SEAT, uncachedStatement } from '../../support/put-back-sql';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportPlay } from '../../support/sport-play';
import { eventRoundSlots, fixtureSeasonId } from '../../support/event-edition';
import { deleteTestSportLeagues } from '../../support/test-slots';

const MIGRATION = join(__dirname, '../../../packages/core-api/prisma/migrations/20271218037600_seed_on_seat/migration.sql');

const leagues: string[] = [];
beforeAll(() => setupIntegrationTests());
// A test's released postseason would stop the next test's run of the migration's guard.
afterEach(async () => {
  await getPrisma().sportEvent.updateMany({ where: { sportLeagueId: { in: leagues } }, data: { status: SportEventStatus.DRAFT } });
});
afterAll(async () => {
  await cleanupTestData();
  await deleteTestSportLeagues(getPrisma(), leagues);
  await teardownIntegrationTests();
});

/**
 * A made-up league's two-team postseason on one semifinal slot with seats 1 and 2, team A seated
 * on seat 1 and team B on none, both on the field with old seed copies 5 and 6; and an event on
 * the league's final slot, which has no seats, with team A's old seed 4.
 */
async function postseason(status: SportEventStatus, isTestData: boolean) {
  const prisma = getPrisma();
  const sport = await prisma.sport.findUniqueOrThrow({ where: { sport: Sport.BASKETBALL }, select: { id: true } });
  const league = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.BASKETBALL), sportId: sport.id, name: `Seed Seat League ${randomUUID().slice(0, 8)}` },
  });
  leagues.push(league.id);
  const sportLeagueSeasonId = await fixtureSeasonId(prisma, league.id, 2026);
  const startDate = new Date('2026-05-01T00:00:00.000Z');
  const event = (name: string) => prisma.sportEvent.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId, name, startDate, status }, select: { id: true } });
  const seated = await event('Seated Playoffs');
  const unseated = await event('Unseated Final');
  await eventRoundSlots(prisma, seated.id, [{ slotKind: SlotKind.SEMIFINAL }], { isTestData });
  await eventRoundSlots(prisma, unseated.id, [{ slotKind: SlotKind.FINAL }], { isTestData });
  const slot = await prisma.sportLeagueSeasonCompetitionSlot.findFirstOrThrow({
    where: { eventSlot: { sportEventId: seated.id } },
    select: { id: true, sportLeagueCompetitionSlotId: true, sportLeagueSeasonCompetitionId: true, isTestData: true, definition: { select: { sportLeagueCompetitionId: true } } },
  });
  const competitionId = slot.definition.sportLeagueCompetitionId;
  const conference = await prisma.sportLeagueConference.create({ data: { sportLeagueId: league.id, code: 'ALL', name: 'All teams', description: 'Every team of the test league.', displayOrder: 1 } });
  const group = await prisma.sportLeagueCompetitionSeedGroup.create({
    data: { sportLeagueId: league.id, sportLeagueCompetitionId: competitionId, code: 'LEAGUE', name: 'Seed Seat League', description: 'The whole league, seeded as one.', orderIndex: 1, namedPerSeason: false },
  });
  const team = async (name: string) => {
    const participant = await prisma.participant.create({ data: { sportLeagueId: league.id, name: `${name} ${randomUUID().slice(0, 6)}`, participantType: 'TEAM' }, select: { id: true } });
    const row = await prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId, participantId: participant.id, conferenceId: conference.id }, select: { id: true } });
    return { participantId: participant.id, seasonTeamId: row.id };
  };
  const teamA = await team('Team A');
  const teamB = await team('Team B');
  const seatIds: string[] = [];
  for (const seed of [1, 2]) {
    const definitionSeat = await prisma.sportLeagueCompetitionSlotBracketSeat.create({
      data: { sportLeagueCompetitionId: competitionId, sportLeagueCompetitionSlotId: slot.sportLeagueCompetitionSlotId, seedGroupId: group.id, seed, matchNumber: 1, startingSideNumber: seed },
    });
    const seat = await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.create({
      data: {
        sportLeagueId: league.id, sportLeagueCompetitionId: competitionId, sportLeagueCompetitionSlotId: slot.sportLeagueCompetitionSlotId, sportLeagueSeasonCompetitionSlotId: slot.id, sportLeagueSeasonId,
        sportLeagueSeasonCompetitionId: slot.sportLeagueSeasonCompetitionId, isTestData: slot.isTestData,
        definitionSeatId: definitionSeat.id, seedGroupId: group.id, seed, matchNumber: 1, startingSideNumber: seed,
        ...(seed === 1 && { seasonTeamId: teamA.seasonTeamId }),
      },
      select: { id: true },
    });
    seatIds.push(seat.id);
  }
  const fieldRow = (sportEventId: string, participantId: string, seedNumber: number) => prisma.sportEventParticipant.create({ data: { sportEventId, participantId, seedNumber }, select: { id: true } });
  const rows = {
    seatedA: (await fieldRow(seated.id, teamA.participantId, 5)).id,
    seatedB: (await fieldRow(seated.id, teamB.participantId, 6)).id,
    unseatedA: (await fieldRow(unseated.id, teamA.participantId, 4)).id,
  };
  return { rows, seatIds, seasonCompetitionId: slot.sportLeagueSeasonCompetitionId, isTestData: slot.isTestData };
}

class Rollback extends Error {}

interface Migrated {
  seeds: Record<string, number | null>;
  seats: Array<{ seasonCompetitionId: string; isTestData: boolean }>;
}

/** Runs the migration on the put-back seat table and rolls it back: what it wrote, or the error it raised. */
async function migrate(fixture: Awaited<ReturnType<typeof postseason>>): Promise<Migrated> {
  const rowIds = Object.values(fixture.rows);
  return getPrisma().$transaction(async (tx) => {
    for (const statement of [...SEATS_AS_BEFORE_SEED_ON_SEAT, ...migrationStatements(MIGRATION)]) {
      // poolmaster-allow-query-in-loop: the put-back statements, then the migration's own, in order
      await tx.$executeRawUnsafe(statement);
    }
    const seeds = await tx.$queryRaw<{ id: string; seed_number: number | null }[]>`${uncachedStatement()} SELECT "id", "seed_number" FROM "sport_event_participants" WHERE "id" = ANY(${rowIds}::uuid[])`;
    const seats = await tx.$queryRaw<{ sport_league_season_competition_id: string; is_test_data: boolean }[]>`${uncachedStatement()} SELECT "sport_league_season_competition_id", "is_test_data" FROM "sport_league_season_competition_slot_bracket_seats" WHERE "id" = ANY(${fixture.seatIds}::uuid[])`;
    const result: Migrated = {
      seeds: Object.fromEntries(seeds.map((row) => [row.id, row.seed_number])),
      seats: seats.map((seat) => ({ seasonCompetitionId: seat.sport_league_season_competition_id, isTestData: seat.is_test_data })),
    };
    throw new Rollback(JSON.stringify(result));
  }, { timeout: 30_000 }).catch((error: unknown) => {
    if (error instanceof Rollback) return JSON.parse(error.message) as Migrated;
    throw error;
  });
}

describe('the seed on seat migration', () => {
  it('drops a seated draft event\'s seed copies, keeps an unseated event\'s seed, and gives each seat its Season slot\'s Season competition and test flag', async () => {
    const fixture = await postseason(SportEventStatus.DRAFT, false);

    const migrated = await migrate(fixture);

    expect(migrated.seeds).toEqual({ [fixture.rows.seatedA]: null, [fixture.rows.seatedB]: null, [fixture.rows.unseatedA]: 4 });
    expect(migrated.seats).toEqual([
      { seasonCompetitionId: fixture.seasonCompetitionId, isTestData: false },
      { seasonCompetitionId: fixture.seasonCompetitionId, isTestData: false },
    ]);
  });

  it('stops when a released real seated event has a seeded team no seat holds, so a locked seed is never lost', async () => {
    const fixture = await postseason(SportEventStatus.SCHEDULED, false);

    await expect(migrate(fixture)).rejects.toThrow(/1 seeded team\(s\) of released seated events hold no seat/);
  });

  it('runs on a released test event\'s rows, test data a reload rebuilds, and copies its seats\' test flag', async () => {
    const fixture = await postseason(SportEventStatus.SCHEDULED, true);

    const migrated = await migrate(fixture);

    expect(migrated.seeds[fixture.rows.seatedB]).toBeNull();
    expect(migrated.seats.every((seat) => seat.isTestData)).toBe(true);
  });
});
