/**
 * One Season team row per team, its conference optional (#2336, migration 041000). In real Postgres
 * the Season team list is put back as it was before, with a conference league's row and a
 * no-conference league's event field, the migration's own statements run from its file, and
 * everything is rolled back. No mocks.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ParticipantType, ProviderCode, Sport } from '@poolmaster/shared/domain';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { linkedProviderEvent } from '../../support/event-edition';
import { syncLeagueTo } from '../../support/league-sync';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { uncachedStatement } from '../../support/put-back-sql';

beforeAll(async () => {
  await setupIntegrationTests();
  await cleanupTestData();
});
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const MIGRATION = join(__dirname, '../../../packages/core-api/prisma/migrations/20271218041000_season_team_conference_optional/migration.sql');

/** The migration's statements in order. */
function migrationStatements(): string[] {
  return readFileSync(MIGRATION, 'utf8')
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/^\s*--.*$/gm, '').trim())
    .filter((statement) => statement.length > 0);
}

/** The Season team list as it was before the migration. */
const PUT_BACK = [
  'ALTER TABLE "sport_league_season_teams" DROP CONSTRAINT "sport_league_season_teams_division_needs_conference_check"',
  'ALTER TABLE "sport_league_season_teams" ALTER COLUMN "conference_id" SET NOT NULL',
  // A roster row named its team by participant, which a later migration (#2337) moved onto its Season team row.
  'ALTER TABLE "sport_league_season_participant_teams" ADD COLUMN "team_participant_id" UUID',
];

class Rollback extends Error {}

interface SeasonTeamRow { id: string; sport_league_season_id: string; participant_id: string; conference_id: string | null; division_id: string | null }

/** A league's team, with a feed id at BALLDONTLIE when `mapped`. */
async function team(sportLeagueId: string, name: string, mapped: boolean): Promise<string> {
  const prisma = getPrisma();
  const row = await prisma.participant.create({ data: { sportLeagueId, name: `${name} ${randomUUID().slice(0, 8)}`, participantType: ParticipantType.TEAM }, select: { id: true } });
  if (mapped) {
    const provider = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true } });
    await prisma.participantProviderMapping.create({ data: { participantId: row.id, sportLeagueId, participantType: ParticipantType.TEAM, providerId: provider.id, externalId: randomUUID() } });
  }
  return row.id;
}

async function migrate() {
  const prisma = getPrisma();
  // A synced league with no conferences, whose event field lists a team with a feed id and one without.
  const clubs = await insertTestSportLeague(prisma, { sport: Sport.SOCCER, name: `Clubs ${randomUUID().slice(0, 8)}`, championshipYear: 2026 });
  await syncLeagueTo(prisma, clubs.id, 'epl');
  const event = await linkedProviderEvent(prisma, { providerId: 'balldontlie', externalId: `club-event-${randomUUID().slice(0, 8)}`, name: 'Club Matchday', startDate: new Date('2026-10-04T17:00:00.000Z'), sportLeagueId: clubs.id });
  const listed = await team(clubs.id, 'Listed Club', true);
  const unlisted = await team(clubs.id, 'Unmapped Club', false);
  await prisma.sportEventParticipant.createMany({ data: [{ sportEventId: event.id, participantId: listed }, { sportEventId: event.id, participantId: unlisted }] });
  // A league with conferences whose team has its row already, and a field team with no row.
  const football = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Conferences ${randomUUID().slice(0, 8)}`, championshipYear: 2026 });
  await syncLeagueTo(prisma, football.id, 'nfl');
  const conference = await prisma.sportLeagueConference.create({ data: { sportLeagueId: football.id, code: 'AFC', name: 'AFC name', description: 'A test conference.', displayOrder: 1 }, select: { id: true } });
  const footballEvent = await linkedProviderEvent(prisma, { providerId: 'balldontlie', externalId: `football-event-${randomUUID().slice(0, 8)}`, name: 'Football Week', startDate: new Date('2026-10-04T17:00:00.000Z'), sportLeagueId: football.id });
  const placed = await team(football.id, 'Placed Team', true);
  const unplaced = await team(football.id, 'Unplaced Team', true);
  await prisma.sportEventParticipant.createMany({ data: [{ sportEventId: footballEvent.id, participantId: placed }, { sportEventId: footballEvent.id, participantId: unplaced }] });
  const existing = await prisma.sportLeagueSeasonTeam.create({
    data: { sportLeagueId: football.id, sportLeagueSeasonId: footballEvent.sportLeagueSeasonId, participantId: placed, conferenceId: conference.id },
    select: { id: true },
  });
  const before = await prisma.sportLeagueSeasonTeam.findMany({ select: { id: true, sportLeagueSeasonId: true, participantId: true, conferenceId: true, divisionId: true }, orderBy: { id: 'asc' } });

  const rows = await prisma.$transaction(async (tx) => {
    for (const statement of PUT_BACK) {
      // poolmaster-allow-query-in-loop: the statements putting the old table back, in order
      await tx.$executeRawUnsafe(statement);
    }
    for (const statement of migrationStatements()) {
      // poolmaster-allow-query-in-loop: the migration's own statements, in order
      await tx.$executeRawUnsafe(statement);
    }
    const after = await tx.$queryRaw<SeasonTeamRow[]>`${uncachedStatement()} SELECT "id", "sport_league_season_id", "participant_id", "conference_id", "division_id" FROM "sport_league_season_teams" ORDER BY "id"`;
    throw new Rollback(JSON.stringify(after));
  }, { timeout: 30_000 }).catch((error: unknown) => {
    if (error instanceof Rollback) return JSON.parse(error.message) as SeasonTeamRow[];
    throw error;
  });
  return { rows, before, clubSeasonId: event.sportLeagueSeasonId, listed, unlisted, unplaced, existing: existing.id };
}

describe('the optional Season team conference migration', () => {
  it('keeps every existing Season team row and id, and gives a no-conference league\'s Season a row with no conference for each field team with a feed id only', async () => {
    const { rows, before, clubSeasonId, listed, unlisted, unplaced, existing } = await migrate();

    const kept = rows.filter((row) => before.some((old) => old.id === row.id));
    expect(kept.map((row) => ({ id: row.id, sportLeagueSeasonId: row.sport_league_season_id, participantId: row.participant_id, conferenceId: row.conference_id, divisionId: row.division_id })))
      .toEqual(before);
    expect(kept.map((row) => row.id)).toContain(existing);
    const added = rows.filter((row) => !before.some((old) => old.id === row.id));
    expect(added.map((row) => ({ season: row.sport_league_season_id, participant: row.participant_id, conference: row.conference_id, division: row.division_id })))
      .toEqual([{ season: clubSeasonId, participant: listed, conference: null, division: null }]);
    expect(added.map((row) => row.participant_id)).not.toContain(unlisted);
    expect(added.map((row) => row.participant_id)).not.toContain(unplaced);
  });

  it('refuses a Season team row with a division and no conference once migrated', async () => {
    const prisma = getPrisma();
    const football = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Checks ${randomUUID().slice(0, 8)}`, championshipYear: 2026 });
    const { currentSeasonId } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: football.id }, select: { currentSeasonId: true } });
    if (currentSeasonId === null) throw new Error('the test league has no current Season');
    const conference = await prisma.sportLeagueConference.create({ data: { sportLeagueId: football.id, code: 'NFC', name: 'NFC name', description: 'A test conference.', displayOrder: 1 }, select: { id: true } });
    const division = await prisma.sportLeagueConferenceDivision.create({ data: { sportLeagueId: football.id, conferenceId: conference.id, code: 'EAST', name: 'NFC East', description: 'A test division.', displayOrder: 1 }, select: { id: true } });
    const participantId = await team(football.id, 'Divided Team', false);

    await expect(prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId: football.id, sportLeagueSeasonId: currentSeasonId, participantId, divisionId: division.id } })).rejects.toThrow(/division_needs_conference_check/);
    await expect(prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId: football.id, sportLeagueSeasonId: currentSeasonId, participantId }, select: { conferenceId: true } })).resolves.toEqual({ conferenceId: null });
  });
});
