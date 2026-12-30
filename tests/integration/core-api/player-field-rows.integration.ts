/**
 * Player field rows (#2025 part C) against real Postgres: the migration's column and contest type,
 * the composite key that keeps a player row's team row in its own event, the field sync's write of
 * a draft's players from its Season's roster in a league with an active Clutch Card template, the
 * field reads and counts that leave player rows out, and the root admin's player field read. Only
 * the provider is stood in for.
 */
import { calledVia } from '../../support/in-memory-background-jobs';
import { expect, jest } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { ContestType, ParticipantType, Sport, SportEventParticipantStatus, SportEventStatus, ProviderEventIdKind, ProviderCode } from '@poolmaster/shared/domain';
import { SportEventPlayerFieldListResponseSchema } from '@poolmaster/shared/dto';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import type { ProviderParticipant, SportEventDetail } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { IngestionPersistence } from '../../../packages/core-api/src/modules/ingestion/persistence/ingestion-persistence';
import { writePlayerFieldRows } from '../../../packages/core-api/src/modules/ingestion/persistence/player-field-rows';
import { PrismaSportEventParticipantRepository, PrismaSportEventRepository } from '../../../packages/core-api/src/adapters/prisma-sport-catalog-repositories';
import { testDomainEvents } from '../../support/domain-events';
import { feedScopeOf, freshEventEdition, linkedProviderEvent } from '../../support/event-edition';
import { COVERING_TEMPLATE_KEY } from '../../support/sync-slots';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { asWriteRoute, cleanupTestData, createTestUser, getApp, getAppPrisma, getPrisma, integrationAdapters, integrationBackgroundJobs, setupIntegrationTests, teardownIntegrationTests, viaFieldSyncUnit, viaJobUnit, withBackgroundJobsFailing } from '../helpers';
import { get, okBody } from '../list-route-seeds';
import { expectConstantQueries, expectSameStatementCount } from '../query-scaling';
import { seasonTeamIdOf } from '../../support/season-team';
import { newTemplateScoringConfigurationId } from '../../support/scoring-configuration';
import { newTemplateRulesConfigurationId, testRules } from '../../support/rules-configuration';
import { createSlottedEvent } from '../../support/slotted-events';
import { playerRowOfAnotherEventsTeam } from '../../support/unreachable-states';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const SEEN = new Date('2027-01-01T12:00:00.000Z');

/** A football league of the test's own with QB and WR positions, and its own Clutch Card template unless told not to. */
async function playerLeague({ template = true, active = true }: { template?: boolean; active?: boolean } = {}) {
  const prisma = getPrisma();
  const league = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Clutch ${randomUUID().slice(0, 8)}` });
  const position = async (code: string, displayOrder: number) => prisma.sportLeaguePosition.create({ data: { sportLeagueId: league.id, code, displayOrder, isFieldEligible: true } });
  const qb = await position('QB', 1);
  const wr = await position('WR', 2);
  if (template) {
    // The covering key, so the template goes with its league at cleanup.
    await prisma.contestConfigTemplate.create({
      data: {
        scoringConfigurationId: await newTemplateScoringConfigurationId(prisma),
        sportLeagueId: league.id, contestType: ContestType.CLUTCH_CARD, templateKey: COVERING_TEMPLATE_KEY, name: 'Clutch Card',
        description: 'A test Clutch Card setup.', sortOrder: 1, rulesConfigurationId: await newTemplateRulesConfigurationId(prisma, testRules('CLUTCH_CARD')), coverageMode: 'ONE_SLOT', active,
      },
    });
  }
  return { sportLeagueId: league.id, positions: { qb: qb.id, wr: wr.id } };
}

/** A draft event of the league with `teams` field teams, each with `players` rostered players in the event's Season. */
async function eventWithRosters(sportLeagueId: string, positions: { qb: string; wr: string }, { teams = 2, players = 2 } = {}) {
  const prisma = getPrisma();
  const event = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma, { sportLeagueId, championshipYear: 2027 })), name: `Divisional ${randomUUID().slice(0, 8)}`, status: SportEventStatus.DRAFT, slots: [{ startsAt: SEEN }] });
  const teamRows: Array<{ teamId: string; seasonTeamId: string; rowId: string; playerIds: string[] }> = [];
  for (let team = 0; team < teams; team += 1) {
    const teamParticipant = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId, name: `Team ${String(team + 1)}`, participantType: ParticipantType.TEAM } });
    const row = await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: teamParticipant.id } });
    const seasonTeamId = await seasonTeamIdOf(prisma, { sportLeagueId, sportLeagueSeasonId: event.sportLeagueSeasonId, participantId: teamParticipant.id });
    const playerIds: string[] = [];
    for (let player = 0; player < players; player += 1) {
      const playerParticipant = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId, name: `Player ${String(team + 1)}-${String(player + 1)}`, participantType: ParticipantType.INDIVIDUAL } });
      await prisma.sportLeagueSeasonTeamRosterPlayer.create({
        data: {
          sportLeagueId, sportLeagueSeasonId: event.sportLeagueSeasonId, participantId: playerParticipant.id, seasonTeamId,
          sportLeaguePositionId: player === 0 ? positions.qb : positions.wr, lastSeenAt: SEEN,
        },
      });
      playerIds.push(playerParticipant.id);
    }
    teamRows.push({ teamId: teamParticipant.id, seasonTeamId, rowId: row.id, playerIds });
  }
  return { event, teams: teamRows };
}

/** The field sync job's player rows write (#3414). */
const write = (event: { id: string; sportLeagueId: string; sportLeagueSeasonId: string }) => viaJobUnit(() =>
  writePlayerFieldRows(integrationAdapters(), { sportEventId: event.id, sportLeagueId: event.sportLeagueId, sportLeagueSeasonId: event.sportLeagueSeasonId }, testDomainEvents()));

const playerRowsOf = (sportEventId: string) => getPrisma().sportEventParticipant.findMany({
  where: { sportEventId, teamSportEventParticipantId: { not: null } },
  select: { participantId: true, teamSportEventParticipantId: true, status: true },
  orderBy: { participant: { name: 'asc' } },
});

describe('the player field rows migration', () => {
  it('adds the Clutch Card contest type and a team row column every existing row leaves empty', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, positions } = await playerLeague({ template: false });
    const { event } = await eventWithRosters(sportLeagueId, positions, { teams: 1, players: 0 });

    const values = await prisma.$queryRaw<Array<{ value: string }>>`SELECT unnest(enum_range(NULL::"PrismaContestType"))::text AS value`;
    expect(values.map((row) => row.value)).toContain(ContestType.CLUTCH_CARD);
    await expect(prisma.sportEventParticipant.count({ where: { sportEventId: event.id, teamSportEventParticipantId: null } })).resolves.toBe(1);
  });

  it('refuses a player row whose team row is in another event', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, positions } = await playerLeague({ template: false });
    const home = await eventWithRosters(sportLeagueId, positions, { teams: 1, players: 1 });
    const away = await eventWithRosters(sportLeagueId, positions, { teams: 1, players: 0 });

    await expect(playerRowOfAnotherEventsTeam(prisma, { sportEventId: home.event.id, participantId: home.teams[0].playerIds[0], teamSportEventParticipantId: away.teams[0].rowId })).rejects.toThrow(/sport_event_participants_team_row_fkey/);
  });

  it('removes a team row\'s player rows with it', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, positions } = await playerLeague();
    const { event, teams } = await eventWithRosters(sportLeagueId, positions, { teams: 1, players: 2 });
    await write(event);

    await prisma.sportEventParticipant.delete({ where: { id: teams[0].rowId } });

    await expect(prisma.sportEventParticipant.count({ where: { sportEventId: event.id } })).resolves.toBe(0);
  });
});

describe('whether a league builds player rows', () => {
  it('builds them only with an active Clutch Card template of its own', async () => {
    const written = async (options?: { template?: boolean; active?: boolean }) => {
      const { sportLeagueId, positions } = await playerLeague(options);
      const { event } = await eventWithRosters(sportLeagueId, positions, { teams: 1, players: 1 });
      return (await write(event)).created;
    };

    await expect(written()).resolves.toBe(1);
    await expect(written({ active: false })).resolves.toBe(0);
    await expect(written({ template: false })).resolves.toBe(0);
  });
});

describe('the player rows write', () => {
  it('writes one active row per rostered player of each field team, on that team\'s row', async () => {
    const { sportLeagueId, positions } = await playerLeague();
    const { event, teams } = await eventWithRosters(sportLeagueId, positions);

    await expect(write(event)).resolves.toEqual({ created: 4, moved: 0, withdrawn: 0 });

    await expect(playerRowsOf(event.id)).resolves.toEqual(teams.flatMap((team) => team.playerIds.map((participantId) => (
      { participantId, teamSportEventParticipantId: team.rowId, status: SportEventParticipantStatus.ACTIVE }
    ))));
  });

  it('writes no player row when the league\'s rating job cannot be written with them, so the rows and their rating land together or not at all', async () => {
    const { sportLeagueId, positions } = await playerLeague();
    const { event } = await eventWithRosters(sportLeagueId, positions);
    const withRatingJob = () => writePlayerFieldRows(integrationAdapters(), { sportEventId: event.id, sportLeagueId: event.sportLeagueId, sportLeagueSeasonId: event.sportLeagueSeasonId }, testDomainEvents({ queue: integrationBackgroundJobs().queue }));

    await expect(withBackgroundJobsFailing('RATE_LEAGUE_PLAYERS', () => asWriteRoute(withRatingJob))).rejects.toThrow();

    await expect(playerRowsOf(event.id)).resolves.toEqual([]);
  });

  it('writes no player row in a league with no Clutch Card template', async () => {
    const { sportLeagueId, positions } = await playerLeague({ template: false });
    const { event } = await eventWithRosters(sportLeagueId, positions);

    await expect(write(event)).resolves.toEqual({ created: 0, moved: 0, withdrawn: 0 });
    await expect(playerRowsOf(event.id)).resolves.toEqual([]);
  });

  it('leaves out the players of a withdrawn team', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, positions } = await playerLeague();
    const { event, teams } = await eventWithRosters(sportLeagueId, positions);
    await prisma.sportEventParticipant.update({ where: { id: teams[1].rowId }, data: { status: SportEventParticipantStatus.WITHDRAWN } });

    await write(event);

    await expect(playerRowsOf(event.id)).resolves.toEqual(teams[0].playerIds.map((participantId) => expect.objectContaining({ participantId })));
  });

  it('[leaves-others] writePlayerFieldRows (updateFieldRowsWhere) moves a traded player\'s row to their new team\'s row and withdraws a dropped player\'s, writing nothing on a rerun and leaving the other players\' rows', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, positions } = await playerLeague();
    const { event, teams } = await eventWithRosters(sportLeagueId, positions);
    await write(event);
    const [traded, dropped] = teams[0].playerIds;
    const bystanders = async () => (await playerRowsOf(event.id)).filter((row) => row.participantId !== traded && row.participantId !== dropped);
    const bystandersBefore = await bystanders();
    await prisma.sportLeagueSeasonTeamRosterPlayer.updateMany({ where: { participantId: traded }, data: { seasonTeamId: teams[1].seasonTeamId } });
    await prisma.sportLeagueSeasonTeamRosterPlayer.deleteMany({ where: { participantId: dropped } });

    await expect(write(event)).resolves.toEqual({ created: 0, moved: 1, withdrawn: 1 });
    await expect(write(event)).resolves.toEqual({ created: 0, moved: 0, withdrawn: 0 });

    const rows = new Map((await playerRowsOf(event.id)).map((row) => [row.participantId, row]));
    expect(rows.get(traded)).toEqual({ participantId: traded, teamSportEventParticipantId: teams[1].rowId, status: SportEventParticipantStatus.ACTIVE });
    expect(rows.get(dropped)).toEqual({ participantId: dropped, teamSportEventParticipantId: teams[0].rowId, status: SportEventParticipantStatus.WITHDRAWN });
    expect(bystandersBefore).toHaveLength(2);
    await expect(bystanders()).resolves.toEqual(bystandersBefore);
  });

  it('puts a withdrawn player back as active when a field team\'s roster lists them again', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, positions } = await playerLeague();
    const { event, teams } = await eventWithRosters(sportLeagueId, positions);
    await write(event);
    const [player] = teams[0].playerIds;
    const roster = await prisma.sportLeagueSeasonTeamRosterPlayer.findFirstOrThrow({ where: { participantId: player } });
    await prisma.sportLeagueSeasonTeamRosterPlayer.delete({ where: { id: roster.id } });
    await write(event);
    await prisma.sportLeagueSeasonTeamRosterPlayer.create({
      data: {
        sportLeagueId: roster.sportLeagueId, sportLeagueSeasonId: roster.sportLeagueSeasonId, participantId: roster.participantId,
        seasonTeamId: roster.seasonTeamId, sportLeaguePositionId: roster.sportLeaguePositionId, lastSeenAt: roster.lastSeenAt,
      },
    });

    await expect(write(event)).resolves.toEqual({ created: 0, moved: 1, withdrawn: 0 });
    expect((await playerRowsOf(event.id)).find((row) => row.participantId === player)?.status).toBe(SportEventParticipantStatus.ACTIVE);
  });

  it('writes an event\'s first player rows in the same statements for 2 players as for 20', async () => {
    await expectSameStatementCount({
      seed: async (players) => {
        const { sportLeagueId, positions } = await playerLeague();
        return (await eventWithRosters(sportLeagueId, positions, { teams: 1, players })).event;
      },
      call: async (event) => {
        await write(event);
        return playerRowsOf(event.id);
      },
      rowsShown: (rows) => rows.length,
    });
  });
});

describe('a draft\'s field sync writes its players', () => {
  /** A team as the feed sends it. */
  const feedTeam = (externalId: string): ProviderParticipant => ({
    externalId, providerCode: ProviderCode.BALLDONTLIE, sport: Sport.FOOTBALL, name: `Feed Team ${externalId}`, status: SportEventParticipantStatus.ACTIVE,
  });

  it('writes the rostered players of the feed\'s teams after their team rows, and only for a draft', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, positions } = await playerLeague();
    const suffix = randomUUID().slice(0, 8);
    const detail: SportEventDetail = {
      externalId: `clutch-event-${suffix}`, idKind: ProviderEventIdKind.EVENT, providerCode: ProviderCode.BALLDONTLIE, sport: Sport.FOOTBALL, name: `Clutch Week ${suffix}`,
      startDate: new Date('2027-01-10T17:00:00.000Z'), providerSlots: [],
      participants: [feedTeam(`${suffix}-1`), feedTeam(`${suffix}-2`)],
    };
    const event = await linkedProviderEvent(prisma, { providerCode: ProviderCode.BALLDONTLIE, externalId: detail.externalId, name: detail.name, startDate: detail.startDate, sportLeagueId });
    await prisma.sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.DRAFT } });
    const findings = { checkEventParticipantsOfProvider: jest.fn(async () => undefined), raiseOfProvider: jest.fn(async (..._input: unknown[]) => undefined), resolveValuesWithoutEventOfProvider: jest.fn(async (..._input: unknown[]) => 0), raiseOverrideFlags: jest.fn(async (..._input: unknown[]) => undefined), resolveOfClosedOverrides: jest.fn(async (..._input: unknown[]) => 0) };
    const persistence = calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date(), undefined, findings), viaFieldSyncUnit);
    await persistence.persistEventDetailWithDiagnostics(detail, await feedScopeOf(prisma, detail));
    const teamRows = await prisma.sportEventParticipant.findMany({ where: { sportEventId: event.id }, select: { id: true, participantId: true } });
    expect(teamRows).toHaveLength(2);
    const player = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId, name: 'Rostered Player', participantType: ParticipantType.INDIVIDUAL } });
    await prisma.sportLeagueSeasonTeamRosterPlayer.create({
      data: { sportLeagueId, sportLeagueSeasonId: event.sportLeagueSeasonId, participantId: player.id, seasonTeamId: await seasonTeamIdOf(prisma, { sportLeagueId, sportLeagueSeasonId: event.sportLeagueSeasonId, participantId: teamRows[0].participantId }), sportLeaguePositionId: positions.qb, lastSeenAt: SEEN },
    });

    await persistence.persistEventDetailWithDiagnostics(detail, await feedScopeOf(prisma, detail));

    await expect(playerRowsOf(event.id)).resolves.toEqual([{ participantId: player.id, teamSportEventParticipantId: teamRows[0].id, status: SportEventParticipantStatus.ACTIVE }]);
    // The field the sync wrote and counts is still its two teams.
    expect((await new PrismaSportEventRepository(getAppPrisma()).countParticipants([event.id])).get(event.id)).toBe(2);
  });
});

describe('a root admin\'s field row status move on a draft moves its players', () => {
  /** A draft with two rostered teams, the second withdrawn, so the admin returns it to the field. */
  async function draftWithAWithdrawnTeam(options: { template?: boolean } = {}) {
    const { sportLeagueId, positions } = await playerLeague(options);
    const { event, teams } = await eventWithRosters(sportLeagueId, positions, { teams: 2, players: 2 });
    await getPrisma().sportEventParticipant.update({ where: { id: teams[1].rowId }, data: { status: SportEventParticipantStatus.WITHDRAWN } });
    return { event, teams, rootAdmin: await createTestUser({ isRootAdmin: true }) };
  }
  const returnTeam = (eventId: string, rowId: string, rootAdmin: { headers: Record<string, string> }) =>
    getApp().inject({ method: 'POST', url: `/api/v1/events/${eventId}/participants/${rowId}/status`, headers: rootAdmin.headers, payload: { toStatus: SportEventParticipantStatus.ACTIVE, note: 'The team is back in the field.' } });

  it('gives each field team\'s rostered players a row on their team when the league has an active Clutch Card template, as the field sync does', async () => {
    const { event, teams, rootAdmin } = await draftWithAWithdrawnTeam();

    expect((await returnTeam(event.id, teams[1].rowId, rootAdmin)).statusCode).toBe(200);

    const rows = await playerRowsOf(event.id);
    expect(rows.filter((row) => row.teamSportEventParticipantId === teams[1].rowId).map((row) => row.participantId).sort((left, right) => left.localeCompare(right))).toEqual([...teams[1].playerIds].sort((left, right) => left.localeCompare(right)));
    expect(rows).toHaveLength(4);
    expect(rows.every((row) => row.status === SportEventParticipantStatus.ACTIVE)).toBe(true);
  });

  it('writes no player row in a league with no player-pick template', async () => {
    const { event, teams, rootAdmin } = await draftWithAWithdrawnTeam({ template: false });

    expect((await returnTeam(event.id, teams[1].rowId, rootAdmin)).statusCode).toBe(200);

    expect(await playerRowsOf(event.id)).toEqual([]);
  });
});

describe('the field reads and counts', () => {
  it('leave player rows out of the field, its size and its untiered count', async () => {
    const { sportLeagueId, positions } = await playerLeague();
    const { event, teams } = await eventWithRosters(sportLeagueId, positions);
    await write(event);
    const prisma = getAppPrisma();

    const field = await new PrismaSportEventParticipantRepository(prisma).findBySportEvent(event.id);
    const counts = await new PrismaSportEventRepository(prisma).countParticipants([event.id]);

    expect(field.map((row) => row.id).sort()).toEqual(teams.map((team) => team.rowId).sort());
    expect(counts.get(event.id)).toBe(2);
  });
});

describe('GET /api/v1/events/{eventId}/player-field', () => {
  it('lists each player row with its team\'s name and the player\'s position in the event\'s Season, by team then player', async () => {
    const { sportLeagueId, positions } = await playerLeague();
    const { event, teams } = await eventWithRosters(sportLeagueId, positions);
    await write(event);
    const rootAdmin = await createTestUser({ isRootAdmin: true });

    const response = await get(`/api/v1/events/${event.id}/player-field`, rootAdmin);

    expect(response.statusCode).toBe(200);
    const { players } = SportEventPlayerFieldListResponseSchema.parse(response.json());

    expect(players.map((player) => [player.name, player.teamName, player.positionCode, player.teamSportEventParticipantId])).toEqual([
      ['Player 1-1', 'Team 1', 'QB', teams[0].rowId],
      ['Player 1-2', 'Team 1', 'WR', teams[0].rowId],
      ['Player 2-1', 'Team 2', 'QB', teams[1].rowId],
      ['Player 2-2', 'Team 2', 'WR', teams[1].rowId],
    ]);
  });

  it('answers 404 EVENT_NOT_FOUND for an unknown event and 403 for a member who is no root admin', async () => {
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const member = await createTestUser();

    const missing = await get(`/api/v1/events/${randomUUID()}/player-field`, rootAdmin);
    const refused = await get(`/api/v1/events/${randomUUID()}/player-field`, member);

    expect(missing.statusCode).toBe(404);
    expect(zErrorEnvelope.parse(missing.json()).error.code).toBe('EVENT_NOT_FOUND');
    expect(refused.statusCode).toBe(403);
  });

  it('reads the same statements for 2 players as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/events/{eventId}/player-field',
      seed: async (players) => {
        const { sportLeagueId, positions } = await playerLeague();
        const { event } = await eventWithRosters(sportLeagueId, positions, { teams: 1, players });
        await write(event);
        return { eventId: event.id, rootAdmin: await createTestUser({ isRootAdmin: true }) };
      },
      call: ({ eventId, rootAdmin }) => get(`/api/v1/events/${eventId}/player-field`, rootAdmin),
      rowsShown: (response) => {
        const { players } = okBody(response, SportEventPlayerFieldListResponseSchema);
        for (const player of players) expect(player.positionCode).not.toBeNull();
        return players.length;
      },
    });
  });
});
