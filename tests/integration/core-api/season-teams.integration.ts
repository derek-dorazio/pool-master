/**
 * A Season's teams, conferences and divisions (#2052, #2336) against real Postgres: the migration's
 * rows for the professional leagues, the database checks that keep a division in its conference and
 * a competition's conference in a POSTSEASON_CONFERENCE phase, and the syncs' write of each team's
 * Season row, in its conference by the feed's codes where the league has conferences. Only the
 * provider is stood in for.
 */
import { calledVia } from '../../support/in-memory-background-jobs';
import { ownEventName } from '../../support/provider-own-event';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { AdminOverrideFact, AdminOverrideKind, LeaguePhase, ParticipantType, ProviderCode, ProviderSyncFindingKind, Sport, SportEventParticipantStatus, ProviderEventIdKind, SyncWriteDisposition, SyncWriteSubject } from '@poolmaster/shared/domain';
import type { ProviderParticipant, SportEventDetail } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { IngestionPersistence } from '../../../packages/core-api/src/modules/ingestion/persistence/ingestion-persistence';
import { writeSeasonTeams } from '../../../packages/core-api/src/modules/ingestion/persistence/season-teams';
import { testDomainEvents } from '../../support/domain-events';
import { feedScopeOf, linkedProviderEvent } from '../../support/event-edition';

/** Persists a detail as its feed job does, for the event the test linked it to. */
const persistLinked = async (persistence: Pick<IngestionPersistence, 'persistEventDetailWithDiagnostics'>, detail: SportEventDetail) => persistence.persistEventDetailWithDiagnostics(detail, await feedScopeOf(getPrisma(), detail));
import { syncLeagueTo } from '../../support/league-sync';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { SportLeagueConferenceListResponseSchema } from '@poolmaster/shared/dto';
import { cleanupTestData, createTestUser, getApp, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationAdapters, providerRowIdOf, viaFieldSyncUnit, asJobUnit } from '../helpers';
import { expectSameStatementCount } from '../query-scaling';
import { BALLDONTLIE_PATHS } from '../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-endpoints';
import { teamsNamedBy } from '../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/participant-feed-id';
import { wnbaGameListSchema } from '../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/wnba-contract';
import { nbaGameListSchema } from '../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/nba-contract';
import { seasonTeamIdsOfGames } from '../../../packages/core-api/src/modules/ingestion/persistence/season-teams';
import { readBalldontlieFixture, readRecordedResponse } from '../../support/balldontlie-vendor-spec';
import { participantsOfRecording } from '../../support/recorded-league-participants';
import { timed } from '../../support/timed-starts';

/** The seeded BALLDONTLIE Provider row the syncs' findings are raised under (#3406), read once the database is set up. */
let PROVIDER_ROW_ID: string;

beforeAll(async () => { await setupIntegrationTests(); PROVIDER_ROW_ID = await providerRowIdOf(ProviderCode.BALLDONTLIE); });
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** As many Season team change rows, each a team the write added to the Season (#3283). */
const createdRows = (count: number) => Array.from({ length: count }, () => expect.objectContaining({ entityType: SyncWriteSubject.SPORT_LEAGUE_SEASON_TEAM, disposition: SyncWriteDisposition.CREATED }));

const NFL_LEAGUE_ID = 'f91f2566-1978-4171-a706-ae417c4d601a';
const NBA_LEAGUE_ID = '09f45f12-11be-43ac-bfa6-70a53f6e0169';
const NCAAB_LEAGUE_ID = '4d18eb42-0049-425e-a8f2-2122324123fc';
const NCAAW_LEAGUE_ID = 'ec248e1f-4468-4ecf-a9cf-51e02eebbf46';
const NCAAF_LEAGUE_ID = '37b259d2-b681-4ca5-94d4-894d5e9bcc10';

/**
 * A synced football league of the test's own with its BALLDONTLIE mapping: the AFC (East, North)
 * and the NFC (East), coded as the feed codes them, and `teams` teams mapped from feed ids 1 on.
 */
async function conferenceLeague(teams = 2, { codes = true } = {}) {
  const prisma = getPrisma();
  const league = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Conferences ${randomUUID().slice(0, 8)}`, championshipYear: 2026 });
  const { currentSeasonId } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: league.id }, select: { currentSeasonId: true } });
  if (currentSeasonId === null) throw new Error('the test league has no current Season');
  const mappingId = await syncLeagueTo(prisma, league.id, 'nfl');
  const conference = async (code: string, displayOrder: number, divisions: string[]) => {
    const row = await prisma.sportLeagueConference.create({ data: { sportLeagueId: league.id, code, name: `${code} name`, description: `The ${code} conference of a test league.`, displayOrder } });
    if (codes) await prisma.sportLeagueConferenceProviderMapping.create({ data: { sportLeagueId: league.id, conferenceId: row.id, sportLeagueProviderMappingId: mappingId, providerCode: code } });
    const divisionIds: Record<string, string> = {};
    for (const [index, division] of divisions.entries()) {
      const divisionRow = await prisma.sportLeagueConferenceDivision.create({ data: { sportLeagueId: league.id, conferenceId: row.id, code: division, name: `${code} ${division}`, description: `A test division of the ${code}.`, displayOrder: index + 1 } });
      if (codes) await prisma.sportLeagueConferenceDivisionProviderMapping.create({ data: { sportLeagueId: league.id, conferenceId: row.id, divisionId: divisionRow.id, sportLeagueProviderMappingId: mappingId, providerCode: division } });
      divisionIds[division] = divisionRow.id;
    }
    return { id: row.id, divisions: divisionIds };
  };
  const afc = await conference('AFC', 1, ['EAST', 'NORTH']);
  const nfc = await conference('NFC', 2, ['EAST']);
  const provider = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true } });
  const participantIds: string[] = [];
  for (let index = 0; index < teams; index += 1) {
    const team = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name: `Team ${String(index + 1)}`, participantType: ParticipantType.TEAM } });
    await prisma.sportLeagueParticipantProviderMapping.create({ data: { participantId: team.id, sportLeagueId: league.id, participantType: ParticipantType.TEAM, providerId: provider.id, externalId: String(index + 1) } });
    participantIds.push(team.id);
  }
  return { sportLeagueId: league.id, seasonId: currentSeasonId, afc, nfc, participantIds };
}

/** A synced league of teams of the test's own with no conferences (as the Premier League has none), and `teams` clubs mapped from feed ids 1 on. */
async function clubLeague(teams: number) {
  const prisma = getPrisma();
  const league = await insertTestSportLeague(prisma, { sport: Sport.SOCCER, name: `Clubs ${randomUUID().slice(0, 8)}`, championshipYear: 2026 });
  const { currentSeasonId, participantType } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: league.id }, select: { currentSeasonId: true, participantType: true } });
  if (currentSeasonId === null) throw new Error('the test league has no current Season');
  if (participantType !== ParticipantType.TEAM) throw new Error('the test soccer league is not a league of teams');
  await syncLeagueTo(prisma, league.id, 'epl');
  const provider = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true } });
  const participantIds: string[] = [];
  for (let index = 0; index < teams; index += 1) {
    const team = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name: `Team ${String(index + 1)}`, participantType: ParticipantType.TEAM } });
    await prisma.sportLeagueParticipantProviderMapping.create({ data: { participantId: team.id, sportLeagueId: league.id, participantType: ParticipantType.TEAM, providerId: provider.id, externalId: String(index + 1) } });
    participantIds.push(team.id);
  }
  return { sportLeagueId: league.id, seasonId: currentSeasonId, participantIds };
}

/** A team as the feed sends it, in `conference` and, where given, `division`. */
function feedTeam(externalId: string, conference?: string, division?: string): ProviderParticipant {
  return {
    externalId,
    providerCode: ProviderCode.BALLDONTLIE,
    sport: Sport.FOOTBALL,
    name: `Team ${externalId}`,
    status: SportEventParticipantStatus.ACTIVE,
    ...(conference === undefined ? {} : { conference: division === undefined ? { providerCode: conference } : { providerCode: conference, divisionProviderCode: division } }),
  };
}

/** A game of a field sync's detail between two feed ids: a team gets its Season row only from a game (#2907). */
function gameBetween(home: string, away: string): NonNullable<SportEventDetail['games']>[number] {
  return { games: [{ providerGameId: `${home}-${away}`, gameNumber: 1 }], teams: { homeExternalId: home, awayExternalId: away }, scheduledAt: timed(new Date('2026-10-04T17:00:00.000Z')) };
}

const rowsOf = (sportLeagueSeasonId: string) => getPrisma().sportLeagueSeasonTeam.findMany({
  where: { sportLeagueSeasonId },
  select: { participantId: true, conferenceId: true, divisionId: true },
  orderBy: { team: { name: 'asc' } },
});

describe('the migration\'s conferences and divisions', () => {
  it('gives the NFL the AFC and NFC, four divisions each, with BALLDONTLIE\'s codes for them, and the NBA its East and West by the feed\'s words', async () => {
    const prisma = getPrisma();
    const nfl = await prisma.sportLeagueConference.findMany({
      where: { sportLeagueId: NFL_LEAGUE_ID },
      orderBy: { displayOrder: 'asc' },
      select: { code: true, providerCodes: { select: { providerCode: true } }, divisions: { orderBy: { displayOrder: 'asc' }, select: { code: true, providerCodes: { select: { providerCode: true } } } } },
    });
    const nba = await prisma.sportLeagueConference.findMany({ where: { sportLeagueId: NBA_LEAGUE_ID }, orderBy: { displayOrder: 'asc' }, select: { code: true, providerCodes: { select: { providerCode: true } } } });

    const divisions = ['EAST', 'NORTH', 'SOUTH', 'WEST'].map((code) => ({ code, providerCodes: [{ providerCode: code }] }));
    expect(nfl).toEqual([
      { code: 'AFC', providerCodes: [{ providerCode: 'AFC' }], divisions },
      { code: 'NFC', providerCodes: [{ providerCode: 'NFC' }], divisions },
    ]);
    expect(nba).toEqual([{ code: 'EAST', providerCodes: [{ providerCode: 'East' }] }, { code: 'WEST', providerCodes: [{ providerCode: 'West' }] }]);
  });

  it('gives each college league its conferences with no divisions, coded as its own feed codes them: basketball by its list\'s ids, which differ between the men\'s and women\'s for the Pac-12, and football by its numeric id, as its teams list sends it', async () => {
    const prisma = getPrisma();
    const codesOf = async (sportLeagueId: string) => new Map((await prisma.sportLeagueConference.findMany({
      where: { sportLeagueId },
      select: { code: true, providerCodes: { select: { providerCode: true } }, _count: { select: { divisions: true } } },
    })).map((conference) => [conference.code, { codes: conference.providerCodes.map((code) => code.providerCode), divisions: conference._count.divisions }]));
    const [men, women, football] = await Promise.all([codesOf(NCAAB_LEAGUE_ID), codesOf(NCAAW_LEAGUE_ID), codesOf(NCAAF_LEAGUE_ID)]);

    expect([men.size, women.size, football.size]).toEqual([35, 34, 25]);
    expect([men.get('BIG_TEN'), women.get('BIG_TEN'), football.get('BIG_TEN')]).toEqual([{ codes: ['10'], divisions: 0 }, { codes: ['10'], divisions: 0 }, { codes: ['4'], divisions: 0 }]);
    expect([men.get('PAC_12')?.codes, women.get('PAC_12')?.codes]).toEqual([['33'], ['34']]);
    expect([men.has('MID_CON'), women.has('MID_CON')]).toEqual([true, false]);
    expect(football.get('MID_AMERICAN')?.codes).toEqual(['7']);
  });

  it('describes every conference and division it adds, for agents and root admins', async () => {
    const prisma = getPrisma();
    const rows = [
      ...await prisma.sportLeagueConference.findMany({ select: { code: true, description: true } }),
      ...await prisma.sportLeagueConferenceDivision.findMany({ select: { code: true, description: true } }),
    ];

    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((row) => row.description.trim().length < 20)).toEqual([]);
  });

  it('carries each existing competition\'s phase onto it, so none disagrees with its phase', async () => {
    const competitions = await getPrisma().sportLeagueCompetition.findMany({ select: { leaguePhase: true, phase: { select: { phase: true } } } });

    expect(competitions.length).toBeGreaterThan(0);
    expect(competitions.filter((competition) => competition.leaguePhase !== competition.phase.phase)).toEqual([]);
  });
});

describe('the database checks on conferences', () => {
  it('refuse a team\'s Season row whose division is another conference\'s', async () => {
    const { sportLeagueId, seasonId, afc, nfc, participantIds } = await conferenceLeague(1);

    await expect(getPrisma().sportLeagueSeasonTeam.create({ data: {
      sportLeagueId, sportLeagueSeasonId: seasonId, participantId: participantIds[0], conferenceId: nfc.id, divisionId: afc.divisions['NORTH'],
    } })).rejects.toThrow(/sport_league_season_teams_division_fkey/);
  });

  it('refuse a conference on a competition outside a POSTSEASON_CONFERENCE phase, and take one, or none, inside it', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, afc } = await conferenceLeague(0);
    const postseason = await prisma.sportLeaguePhase.create({ data: { sportLeagueId, phase: LeaguePhase.POSTSEASON, isSynced: true } });
    const conferencePhase = await prisma.sportLeaguePhase.create({ data: { sportLeagueId, phase: LeaguePhase.POSTSEASON_CONFERENCE, isSynced: true } });
    const competitions = prisma.sportLeagueCompetition;

    await expect(competitions.create({ data: { sportLeagueId, sportLeaguePhaseId: postseason.id, leaguePhase: postseason.phase, eventGrouping: 'ONE_EVENT', fieldSource: 'FEED', code: 'PLAYOFF', orderIndex: 1, conferenceId: afc.id } }))
      .rejects.toThrow(/sport_league_competitions_conference_phase/);
    await expect(competitions.create({ data: { sportLeagueId, sportLeaguePhaseId: conferencePhase.id, leaguePhase: conferencePhase.phase, eventGrouping: 'ONE_EVENT', fieldSource: 'FEED', code: 'AFC_TOURNAMENT', orderIndex: 1, conferenceId: afc.id } }))
      .resolves.toMatchObject({ conferenceId: afc.id });
    await expect(competitions.create({ data: { sportLeagueId, sportLeaguePhaseId: conferencePhase.id, leaguePhase: conferencePhase.phase, eventGrouping: 'ONE_EVENT', fieldSource: 'FEED', code: 'CHAMPIONSHIPS', orderIndex: 2 } }))
      .resolves.toMatchObject({ conferenceId: null });
  });

  it('refuse a competition whose carried phase is not its phase\'s, so the conference check cannot be talked past', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, afc } = await conferenceLeague(0);
    const postseason = await prisma.sportLeaguePhase.create({ data: { sportLeagueId, phase: LeaguePhase.POSTSEASON, isSynced: true } });

    await expect(prisma.sportLeagueCompetition.create({ data: {
      sportLeagueId, sportLeaguePhaseId: postseason.id, leaguePhase: LeaguePhase.POSTSEASON_CONFERENCE, eventGrouping: 'ONE_EVENT', fieldSource: 'FEED', code: 'PLAYOFF', orderIndex: 1, conferenceId: afc.id,
    } })).rejects.toThrow(Prisma.PrismaClientKnownRequestError);
  });
});

/** Every feed id these tests give a team, each named by a game of its Season (#2907). */
const EVERY_TEAM_PLAYING: ReadonlySet<string> = new Set(Array.from({ length: 40 }, (_unused, index) => String(index + 1)));

describe('the Season\'s team write', () => {
  const write = (sportLeagueId: string, sportLeagueSeasonId: string, teams: Array<{ participantId: string; participant: ProviderParticipant }>) =>
    asJobUnit(() => writeSeasonTeams(integrationAdapters(), { sportLeagueId, sportLeagueSeasonId, providerCode: ProviderCode.BALLDONTLIE, teams, playing: EVERY_TEAM_PLAYING }));

  it('writes each team\'s conference and its division within that conference, reading the NFC\'s EAST apart from the AFC\'s', async () => {
    const { sportLeagueId, seasonId, afc, nfc, participantIds: [first, second] } = await conferenceLeague(2);

    const written = await write(sportLeagueId, seasonId, [
      { participantId: first, participant: feedTeam('1', 'AFC', 'NORTH') },
      { participantId: second, participant: feedTeam('2', 'NFC', 'EAST') },
    ]);

    expect(written).toEqual({ rows: createdRows(2), findings: [], placedCodes: { conference: ['AFC', 'NFC'], division: ['NORTH', 'EAST'] } });
    await expect(rowsOf(seasonId)).resolves.toEqual([
      { participantId: first, conferenceId: afc.id, divisionId: afc.divisions['NORTH'] },
      { participantId: second, conferenceId: nfc.id, divisionId: nfc.divisions['EAST'] },
    ]);
  });

  it('writes no row, and raises nothing, for a listed team no game of the Season names, whatever conference the feed gives it', async () => {
    const { sportLeagueId, seasonId, afc, participantIds: [first, second, third] } = await conferenceLeague(3);

    const written = await asJobUnit(() => writeSeasonTeams(integrationAdapters(), {
      sportLeagueId,
      sportLeagueSeasonId: seasonId,
      providerCode: ProviderCode.BALLDONTLIE,
      teams: [
        { participantId: first, participant: feedTeam('1', 'AFC', 'EAST') },
        { participantId: second, participant: feedTeam('2', 'AFC', 'NORTH') },
        { participantId: third, participant: feedTeam('3', 'XFL') },
      ],
      playing: new Set(['1']),
    }));

    expect(written).toEqual({ rows: createdRows(1), findings: [], placedCodes: { conference: ['AFC'], division: ['EAST'] } });
    await expect(rowsOf(seasonId)).resolves.toEqual([{ participantId: first, conferenceId: afc.id, divisionId: afc.divisions['EAST'] }]);
  });

  it('leaves a team in a conference code the league has no row for without a row, and raises one CONFERENCE_UNMAPPED for the code', async () => {
    const { sportLeagueId, seasonId, participantIds: [first, second] } = await conferenceLeague(2);

    const written = await write(sportLeagueId, seasonId, [
      { participantId: first, participant: feedTeam('1', 'XFL') },
      { participantId: second, participant: feedTeam('2', 'XFL') },
    ]);

    expect(written.findings).toEqual([expect.objectContaining({ kind: ProviderSyncFindingKind.CONFERENCE_UNMAPPED, sportLeagueId, providerValue: 'XFL', providerValueName: 'Team 1' })]);
    await expect(rowsOf(seasonId)).resolves.toEqual([]);
  });

  it('writes a team in a division code its conference has no row for with its conference alone, and raises DIVISION_UNMAPPED naming the conference', async () => {
    const { sportLeagueId, seasonId, nfc, participantIds: [first] } = await conferenceLeague(1);

    const written = await write(sportLeagueId, seasonId, [{ participantId: first, participant: feedTeam('1', 'NFC', 'NORTH') }]);

    expect(written.findings).toEqual([expect.objectContaining({ kind: ProviderSyncFindingKind.DIVISION_UNMAPPED, providerValue: 'NORTH', providerValueName: 'NFC name' })]);
    expect(written.placedCodes).toEqual({ conference: ['NFC'], division: [] });
    await expect(rowsOf(seasonId)).resolves.toEqual([{ participantId: first, conferenceId: nfc.id, divisionId: null }]);
  });

  it('leaves a team\'s row as its first write set it when the feed later names another conference, or none, and writes a team the feed names no conference for no row', async () => {
    const { sportLeagueId, seasonId, afc, participantIds: [first, second, third] } = await conferenceLeague(3);
    await write(sportLeagueId, seasonId, [
      { participantId: first, participant: feedTeam('1', 'AFC', 'EAST') },
      { participantId: second, participant: feedTeam('2', 'AFC', 'NORTH') },
    ]);

    const written = await write(sportLeagueId, seasonId, [
      { participantId: first, participant: feedTeam('1', 'NFC', 'EAST') },
      { participantId: second, participant: feedTeam('2') },
      { participantId: third, participant: feedTeam('3') },
    ]);

    expect(written).toEqual({ rows: createdRows(0), findings: [], placedCodes: { conference: ['NFC'], division: ['EAST'] } });
    await expect(rowsOf(seasonId)).resolves.toEqual([
      { participantId: first, conferenceId: afc.id, divisionId: afc.divisions['EAST'] },
      { participantId: second, conferenceId: afc.id, divisionId: afc.divisions['NORTH'] },
    ]);
  });

  it('writes nothing and raises nothing for a league with conferences whose provider mapping codes none of them yet', async () => {
    const { sportLeagueId, seasonId, participantIds: [first] } = await conferenceLeague(1, { codes: false });

    await expect(write(sportLeagueId, seasonId, [{ participantId: first, participant: feedTeam('1', 'AFC', 'EAST') }])).resolves.toEqual({ rows: createdRows(0), findings: [], placedCodes: { conference: [], division: [] } });
    await expect(rowsOf(seasonId)).resolves.toEqual([]);
  });

  it('gives every club of a league with no conferences its Season row with no conference, whatever code the feed sends, and raises nothing', async () => {
    const { sportLeagueId, seasonId, participantIds: [first, second] } = await clubLeague(2);

    const written = await write(sportLeagueId, seasonId, [
      { participantId: first, participant: feedTeam('1') },
      { participantId: second, participant: feedTeam('2', 'EAST') },
    ]);

    expect(written).toEqual({ rows: createdRows(2), findings: [], placedCodes: { conference: [], division: [] } });
    await expect(rowsOf(seasonId)).resolves.toEqual([
      { participantId: first, conferenceId: null, divisionId: null },
      { participantId: second, conferenceId: null, divisionId: null },
    ]);
  });

  it('writes a Season\'s first rows in the same statements for 2 teams as for 20', async () => {
    await expectSameStatementCount({
      seed: async (teams) => conferenceLeague(teams),
      call: async ({ sportLeagueId, seasonId, participantIds }) => {
        await write(sportLeagueId, seasonId, participantIds.map((participantId, index) => (
          { participantId, participant: feedTeam(String(index + 1), index % 2 === 0 ? 'AFC' : 'NFC', 'EAST') }
        )));
        return rowsOf(seasonId);
      },
      rowsShown: (rows) => rows.length,
    });
  });
});

describe('a field sync writes its teams\' conferences into the event\'s Season', () => {
  it('writes the feed\'s teams\' rows in the Season of the event it syncs, raises an unknown code as a finding of the feed\'s provider, and settles the unmapped findings of the codes it placed', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, afc } = await conferenceLeague(0);
    const suffix = randomUUID().slice(0, 8);
    const detail: SportEventDetail = {
      failedRows: [], unreadGames: [],
      externalId: `conference-event-${suffix}`,
      idKind: ProviderEventIdKind.EVENT,
      providerCode: ProviderCode.BALLDONTLIE,
      sport: Sport.FOOTBALL,
      name: `Conference Week ${suffix}`,
      startDate: new Date('2026-10-04T17:00:00.000Z'),
      providerSlots: [],
      participants: [feedTeam(`${suffix}-1`, 'AFC', 'EAST'), feedTeam(`${suffix}-2`, 'UFL')],
      games: [gameBetween(`${suffix}-1`, `${suffix}-2`)],
    };
    const event = await linkedProviderEvent(prisma, { providerCode: ProviderCode.BALLDONTLIE, externalId: detail.externalId, name: detail.name, startDate: detail.startDate, sportLeagueId });
    const findings = { checkEventParticipantsOfProvider: jest.fn(async () => undefined), raiseOfProvider: jest.fn(async (..._input: unknown[]) => undefined), resolveValuesWithoutEventOfProvider: jest.fn(async (..._input: unknown[]) => 0), raiseOverrideFlags: jest.fn(async (..._input: unknown[]) => undefined), resolveOfClosedOverrides: jest.fn(async (..._input: unknown[]) => 0) };

    await persistLinked(calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date(), undefined, findings), viaFieldSyncUnit), detail);

    const rows = await prisma.sportLeagueSeasonTeam.findMany({ where: { sportLeagueId }, select: { sportLeagueSeasonId: true, conferenceId: true, divisionId: true, team: { select: { name: true } } } });
    expect(rows).toEqual([{ sportLeagueSeasonId: event.sportLeagueSeasonId, conferenceId: afc.id, divisionId: afc.divisions['EAST'], team: { name: `Team ${suffix}-1` } }]);
    expect(findings.raiseOfProvider).toHaveBeenCalledWith({ id: PROVIDER_ROW_ID, code: ProviderCode.BALLDONTLIE }, [expect.objectContaining({ kind: ProviderSyncFindingKind.CONFERENCE_UNMAPPED, providerValue: 'UFL' })]);
    expect(findings.resolveValuesWithoutEventOfProvider.mock.calls).toEqual([
      [{ id: PROVIDER_ROW_ID, code: ProviderCode.BALLDONTLIE }, { kind: ProviderSyncFindingKind.CONFERENCE_UNMAPPED, sportLeagueId, providerValues: ['AFC'] }],
      [{ id: PROVIDER_ROW_ID, code: ProviderCode.BALLDONTLIE }, { kind: ProviderSyncFindingKind.DIVISION_UNMAPPED, sportLeagueId, providerValues: ['EAST'] }],
    ]);
  });
});

describe('a field sync writes rows only for the teams its event\'s games name', () => {
  it('writes no Season row for a participant the detail lists but no game of it names, as a cup edition\'s whole teams list is, and writes one for each team a game names', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, afc } = await conferenceLeague(0);
    const suffix = randomUUID().slice(0, 8);
    const detail: SportEventDetail = {
      failedRows: [], unreadGames: [],
      externalId: `games-event-${suffix}`,
      idKind: ProviderEventIdKind.EVENT,
      providerCode: ProviderCode.BALLDONTLIE,
      sport: Sport.FOOTBALL,
      name: `Games Week ${suffix}`,
      startDate: new Date('2026-10-04T17:00:00.000Z'),
      providerSlots: [],
      participants: [feedTeam(`${suffix}-1`, 'AFC', 'EAST'), feedTeam(`${suffix}-2`, 'AFC', 'EAST'), feedTeam(`${suffix}-3`, 'AFC', 'EAST')],
      games: [gameBetween(`${suffix}-1`, `${suffix}-2`)],
    };
    await linkedProviderEvent(prisma, { providerCode: ProviderCode.BALLDONTLIE, externalId: detail.externalId, name: detail.name, startDate: detail.startDate, sportLeagueId });
    const findings = { checkEventParticipantsOfProvider: jest.fn(async () => undefined), raiseOfProvider: jest.fn(async (..._input: unknown[]) => undefined), resolveValuesWithoutEventOfProvider: jest.fn(async (..._input: unknown[]) => 0), raiseOverrideFlags: jest.fn(async (..._input: unknown[]) => undefined), resolveOfClosedOverrides: jest.fn(async (..._input: unknown[]) => 0) };

    await persistLinked(calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date(), undefined, findings), viaFieldSyncUnit), detail);

    const rows = await prisma.sportLeagueSeasonTeam.findMany({ where: { sportLeagueId }, select: { conferenceId: true, team: { select: { name: true } } }, orderBy: { team: { name: 'asc' } } });
    expect(rows).toEqual([{ conferenceId: afc.id, team: { name: `Team ${suffix}-1` } }, { conferenceId: afc.id, team: { name: `Team ${suffix}-2` } }]);
  });
});

describe('the recorded feed\'s teams lists give a Season row only to the teams its games name', () => {
  /**
   * A test league synced to the provider league `code`, with the conferences and provider codes of
   * the seeded league synced to it copied in, so the recorded teams place as that league's do, and
   * its current Season.
   */
  async function leagueLike(code: string, sport: Sport) {
    const prisma = getPrisma();
    const seeded = await prisma.sportLeagueProviderMapping.findFirstOrThrow({
      where: { providerLeague: { code, provider: { code: ProviderCode.BALLDONTLIE } }, sportLeague: { conferences: { some: {} } } },
      orderBy: { sportLeague: { createdAt: 'asc' } },
      select: { sportLeague: { select: { conferences: { select: { code: true, name: true, description: true, displayOrder: true, providerCodes: { select: { providerCode: true } } } } } } },
    });
    const league = await insertTestSportLeague(prisma, { sport, name: `Recorded ${code} ${randomUUID().slice(0, 8)}`, championshipYear: 2026 });
    const { currentSeasonId } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: league.id }, select: { currentSeasonId: true } });
    if (currentSeasonId === null) throw new Error('the test league has no current Season');
    const mappingId = await syncLeagueTo(prisma, league.id, code);
    for (const conference of seeded.sportLeague.conferences) {
      const row = await prisma.sportLeagueConference.create({ data: { sportLeagueId: league.id, code: conference.code, name: conference.name, description: conference.description, displayOrder: conference.displayOrder } });
      await prisma.sportLeagueConferenceProviderMapping.createMany({ data: conference.providerCodes.map(({ providerCode }) => ({ sportLeagueId: league.id, conferenceId: row.id, sportLeagueProviderMappingId: mappingId, providerCode })) });
    }
    return { sportLeagueId: league.id, seasonId: currentSeasonId, name: league.name };
  }

  const persistence = () => calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date(), undefined, { checkEventParticipantsOfProvider: jest.fn(async () => undefined), raiseOfProvider: jest.fn(async (..._input: unknown[]) => undefined), resolveValuesWithoutEventOfProvider: jest.fn(async (..._input: unknown[]) => 0), raiseOverrideFlags: jest.fn(async (..._input: unknown[]) => undefined), resolveOfClosedOverrides: jest.fn(async (..._input: unknown[]) => 0) }), viaFieldSyncUnit);
  const rowNames = async (sportLeagueSeasonId: string) => (await getPrisma().sportLeagueSeasonTeam.findMany({ where: { sportLeagueSeasonId }, select: { team: { select: { name: true } } }, orderBy: { team: { name: 'asc' } } })).map(({ team }) => team.name);

  it('gives the recorded WNBA list\'s folded Comets and Monarchs, which the feed still puts in a conference, and its all-star sides no 2025 row, and every conference team the 2025 games name a row', async () => {
    const { seasonId, name } = await leagueLike('wnba', Sport.BASKETBALL);
    const teams = await participantsOfRecording({ code: 'wnba', sport: Sport.BASKETBALL, name }, BALLDONTLIE_PATHS.wnba.teams, readRecordedResponse('wnba', 'recorded-teams.json'));
    const games = [
      ...wnbaGameListSchema.parse(readBalldontlieFixture('wnba', 'games-2025.json')).data,
      ...wnbaGameListSchema.parse(readRecordedResponse('wnba', 'recorded-games-2025-playoffs.json')).data,
    ];

    await persistence().persistSeasonTeams(teams, { sportLeagueSeasonId: seasonId, providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, playing: seasonTeamIdsOfGames(games.map((game) => ({ teams: teamsNamedBy([game.home_team?.id, game.visitor_team?.id]) }))) });

    expect(await rowNames(seasonId)).toEqual([
      'Atlanta Dream', 'Dallas Wings', 'Golden State Valkyries', 'Indiana Fever', 'Las Vegas Aces',
      'Minnesota Lynx', 'New York Liberty', 'Phoenix Mercury', 'Seattle Storm', 'Washington Mystics',
    ]);
  });

  it('gives none of the defunct franchises the recorded NBA list holds a row, only the teams the recorded 2024 postseason games name', async () => {
    const { seasonId, name } = await leagueLike('nba', Sport.BASKETBALL);
    const teams = await participantsOfRecording({ code: 'nba', sport: Sport.BASKETBALL, name }, BALLDONTLIE_PATHS.nba.teams, readRecordedResponse('nba', 'recorded-teams.json'));
    const games = [
      ...nbaGameListSchema.parse(readRecordedResponse('nba', 'recorded-games-2024-playoffs.json')).data,
      ...nbaGameListSchema.parse(readRecordedResponse('nba', 'recorded-games-2024-play-in.json')).data,
    ];
    const playing = seasonTeamIdsOfGames(games.map((game) => ({ teams: teamsNamedBy([game.home_team?.id, game.visitor_team?.id]) })));

    await persistence().persistSeasonTeams(teams, { sportLeagueSeasonId: seasonId, providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, playing });

    const names = await rowNames(seasonId);
    expect(teams.length).toBeGreaterThan(30);
    expect(names).toHaveLength(20);
    expect(names).toEqual(teams.filter((team) => playing.has(team.externalId)).map((team) => team.name).sort());
    expect(names).not.toContain('Chicago Stags');
  });
});

describe('a team\'s Season row is set by the first sync that writes it', () => {
  it('leaves a team\'s existing Season row unchanged when a later field sync of the Season\'s event names another conference for it', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, afc } = await conferenceLeague(0);
    const suffix = randomUUID().slice(0, 8);
    const detail = (conference: string, division: string): SportEventDetail => ({
      failedRows: [], unreadGames: [],
      externalId: `first-write-event-${suffix}`,
      idKind: ProviderEventIdKind.EVENT,
      providerCode: ProviderCode.BALLDONTLIE,
      sport: Sport.FOOTBALL,
      name: `First Write Week ${suffix}`,
      startDate: new Date('2026-10-04T17:00:00.000Z'),
      providerSlots: [],
      participants: [feedTeam(`${suffix}-1`, conference, division)],
      games: [gameBetween(`${suffix}-1`, `${suffix}-2`)],
    });
    const first = detail('AFC', 'EAST');
    await linkedProviderEvent(prisma, { providerCode: ProviderCode.BALLDONTLIE, externalId: first.externalId, name: ownEventName(first), startDate: first.startDate, sportLeagueId });
    const persistence = calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date(), undefined, { checkEventParticipantsOfProvider: jest.fn(async () => undefined), raiseOfProvider: jest.fn(async (..._input: unknown[]) => undefined), resolveValuesWithoutEventOfProvider: jest.fn(async (..._input: unknown[]) => 0), raiseOverrideFlags: jest.fn(async (..._input: unknown[]) => undefined), resolveOfClosedOverrides: jest.fn(async (..._input: unknown[]) => 0) }), viaFieldSyncUnit);
    await persistLinked(persistence, first);
    const before = await prisma.sportLeagueSeasonTeam.findFirstOrThrow({ where: { sportLeagueId }, select: { id: true, conferenceId: true, divisionId: true } });

    await persistLinked(persistence, detail('NFC', 'EAST'));

    expect(before).toEqual({ id: expect.any(String), conferenceId: afc.id, divisionId: afc.divisions['EAST'] });
    await expect(prisma.sportLeagueSeasonTeam.findMany({ where: { sportLeagueId }, select: { id: true, conferenceId: true, divisionId: true } })).resolves.toEqual([before]);
  });
});

describe('a field sync of a league of individuals', () => {
  it('writes no Season team row for its players', async () => {
    const prisma = getPrisma();
    const league = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Golfers ${randomUUID().slice(0, 8)}` });
    const suffix = randomUUID().slice(0, 8);
    const detail: SportEventDetail = {
      failedRows: [], unreadGames: [],
      externalId: `golf-event-${suffix}`,
      idKind: ProviderEventIdKind.EVENT,
      providerCode: ProviderCode.BALLDONTLIE,
      sport: Sport.GOLF,
      name: `Golf Open ${suffix}`,
      startDate: new Date('2026-10-04T17:00:00.000Z'),
      providerSlots: [],
      participants: [{ ...feedTeam(`${suffix}-1`), sport: Sport.GOLF, name: `Golfer ${suffix}` }],
    };
    await linkedProviderEvent(prisma, { providerCode: ProviderCode.BALLDONTLIE, externalId: detail.externalId, name: detail.name, startDate: detail.startDate, sportLeagueId: league.id });

    await persistLinked(calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date()), viaFieldSyncUnit), detail);

    expect(await prisma.sportLeagueParticipant.count({ where: { sportLeagueId: league.id } })).toBe(1);
    expect(await prisma.sportLeagueSeasonTeam.count({ where: { sportLeagueId: league.id } })).toBe(0);
  });
});

describe('GET /api/v1/sport-leagues/{sportLeagueId}/conferences', () => {
  async function get(url: string) {
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    return getApp().inject({ method: 'GET', url, headers: rootAdmin.headers });
  }

  it('lists the NFL\'s AFC then NFC, each with its four divisions in display order, its description and BALLDONTLIE\'s NFL codes', async () => {
    const response = await get(`/api/v1/sport-leagues/${NFL_LEAGUE_ID}/conferences`);

    expect(response.statusCode).toBe(200);
    const { conferences } = SportLeagueConferenceListResponseSchema.parse(response.json());
    expect(conferences.map((conference) => conference.code)).toEqual(['AFC', 'NFC']);
    const [afc] = conferences;
    expect(afc).toMatchObject({
      code: 'AFC',
      name: 'American Football Conference',
      description: expect.stringMatching(/\S/),
      providerCodes: [{ providerCode: 'AFC', provider: ProviderCode.BALLDONTLIE, providerLeagueCode: 'nfl', providerLeagueName: expect.any(String) }],
    });
    expect(afc.divisions.map((division) => [division.code, division.name, division.providerCodes.map((code) => code.providerCode)])).toEqual([
      ['EAST', 'AFC East', ['EAST']], ['NORTH', 'AFC North', ['NORTH']], ['SOUTH', 'AFC South', ['SOUTH']], ['WEST', 'AFC West', ['WEST']],
    ]);
  });

  it('gives the NBA\'s conferences by the feed\'s own words, East and West', async () => {
    const response = await get(`/api/v1/sport-leagues/${NBA_LEAGUE_ID}/conferences`);

    const { conferences } = SportLeagueConferenceListResponseSchema.parse(response.json());
    expect(conferences.map((conference) => [conference.code, conference.providerCodes.map((code) => code.providerCode)])).toEqual([['EAST', ['East']], ['WEST', ['West']]]);
  });

  it('answers an empty list for a league with no conferences', async () => {
    const league = await insertTestSportLeague(getPrisma(), { sport: Sport.GOLF, name: `Conferenceless ${randomUUID().slice(0, 8)}` });

    const response = await get(`/api/v1/sport-leagues/${league.id}/conferences`);

    expect(response.statusCode).toBe(200);
    expect(SportLeagueConferenceListResponseSchema.parse(response.json()).conferences).toEqual([]);
  });

  it('answers a signed-in member who is not a root admin with 403, and 404 for a sport league that does not exist', async () => {
    const member = await createTestUser();

    const refused = await getApp().inject({ method: 'GET', url: `/api/v1/sport-leagues/${NFL_LEAGUE_ID}/conferences`, headers: member.headers });
    const missing = await get(`/api/v1/sport-leagues/${randomUUID()}/conferences`);

    expect(refused.statusCode).toBe(403);
    expect(missing.statusCode).toBe(404);
  });
});

describe('the events sync writes the league\'s teams as its Season\'s team list, with no event', () => {
  const persistence = (findings = { checkEventParticipantsOfProvider: jest.fn(async () => undefined), raiseOfProvider: jest.fn(async (..._input: unknown[]) => undefined), resolveValuesWithoutEventOfProvider: jest.fn(async (..._input: unknown[]) => 0), raiseOverrideFlags: jest.fn(async (..._input: unknown[]) => undefined), resolveOfClosedOverrides: jest.fn(async (..._input: unknown[]) => 0) }) =>
    calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date(), undefined, findings), viaFieldSyncUnit);

  it('gives each team its Season row in its conference and division, reusing the participant its feed id maps to and adding a new team as the league\'s participant, though the league has no event', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, seasonId, afc, nfc, participantIds } = await conferenceLeague(1);
    const findings = { checkEventParticipantsOfProvider: jest.fn(async () => undefined), raiseOfProvider: jest.fn(async (..._input: unknown[]) => undefined), resolveValuesWithoutEventOfProvider: jest.fn(async (..._input: unknown[]) => 0), raiseOverrideFlags: jest.fn(async (..._input: unknown[]) => undefined), resolveOfClosedOverrides: jest.fn(async (..._input: unknown[]) => 0) };

    await expect(persistence(findings).persistSeasonTeams(
      [feedTeam('1', 'AFC', 'EAST'), feedTeam('2', 'NFC', 'EAST'), feedTeam('3', 'UFL')],
      { sportLeagueSeasonId: seasonId, providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, playing: EVERY_TEAM_PLAYING },
    )).resolves.toMatchObject({ summary: { created: 2 }, rows: createdRows(2) });

    expect(await prisma.sportEvent.count({ where: { sportLeagueId } })).toBe(0);
    const added = await prisma.sportLeagueParticipant.findFirstOrThrow({ where: { sportLeagueId, name: 'Team 2' }, select: { id: true, participantType: true } });
    expect(added.participantType).toBe(ParticipantType.TEAM);
    expect(await rowsOf(seasonId)).toEqual([
      { participantId: participantIds[0], conferenceId: afc.id, divisionId: afc.divisions['EAST'] },
      { participantId: added.id, conferenceId: nfc.id, divisionId: nfc.divisions['EAST'] },
    ]);
    expect(findings.raiseOfProvider).toHaveBeenCalledWith({ id: PROVIDER_ROW_ID, code: ProviderCode.BALLDONTLIE }, [expect.objectContaining({ kind: ProviderSyncFindingKind.CONFERENCE_UNMAPPED, providerValue: 'UFL' })]);
  });

  it('[by-sync] holds a root admin\'s correction of a team\'s name against the name the teams list sends, flagging it with no event (#3285)', async () => {
    const prisma = getPrisma();
    const { seasonId, participantIds } = await conferenceLeague(1);
    const admin = (await createTestUser({ isRootAdmin: true })).user;
    await prisma.sportLeagueParticipant.update({ where: { id: participantIds[0] }, data: { name: 'Corrected Team' } });
    const override = await prisma.adminOverride.create({ data: { fact: AdminOverrideFact.PARTICIPANT_NAME, participantId: participantIds[0], kind: AdminOverrideKind.CORRECTION, enteredByUserId: admin.id, enteredAt: new Date('2026-10-01T12:00:00.000Z'), note: 'The club\'s own name.' }, select: { id: true } });
    const findings = { checkEventParticipantsOfProvider: jest.fn(async () => undefined), raiseOfProvider: jest.fn(async (..._input: unknown[]) => undefined), resolveValuesWithoutEventOfProvider: jest.fn(async (..._input: unknown[]) => 0), raiseOverrideFlags: jest.fn(async (..._input: unknown[]) => undefined), resolveOfClosedOverrides: jest.fn(async (..._input: unknown[]) => 0) };

    await persistence(findings).persistSeasonTeams([feedTeam('1', 'AFC', 'EAST')], { sportLeagueSeasonId: seasonId, providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, playing: EVERY_TEAM_PLAYING });

    await expect(prisma.sportLeagueParticipant.findUniqueOrThrow({ where: { id: participantIds[0] }, select: { name: true } })).resolves.toEqual({ name: 'Corrected Team' });
    await expect(prisma.adminOverride.findUniqueOrThrow({ where: { id: override.id }, select: { status: true, heldFeedValue: true } })).resolves.toEqual({ status: 'OPEN', heldFeedValue: { name: 'Team 1', firstName: null, lastName: null } });
    expect(findings.raiseOverrideFlags).toHaveBeenCalledWith(expect.objectContaining({ sportEventId: null, flags: [expect.objectContaining({ overrideId: override.id })] }));
  });

  it('[by-sync] writes the teams list\'s name over a root admin\'s once the correction is removed holding no feed name, raising nothing for it (#3285)', async () => {
    const prisma = getPrisma();
    const { seasonId, participantIds } = await conferenceLeague(1);
    const admin = (await createTestUser({ isRootAdmin: true })).user;
    await prisma.sportLeagueParticipant.update({ where: { id: participantIds[0] }, data: { name: 'Corrected Team' } });
    await prisma.adminOverride.create({ data: { fact: AdminOverrideFact.PARTICIPANT_NAME, participantId: participantIds[0], kind: AdminOverrideKind.CORRECTION, enteredByUserId: admin.id, enteredAt: new Date('2026-10-01T12:00:00.000Z'), note: 'The club\'s own name.', status: 'CLOSED', closeReason: 'RELEASED_BY_ADMIN', closedByUserId: admin.id, closedAt: new Date('2026-10-02T12:00:00.000Z'), closedValue: { name: 'Corrected Team', firstName: null, lastName: null } } });
    const findings = { checkEventParticipantsOfProvider: jest.fn(async () => undefined), raiseOfProvider: jest.fn(async (..._input: unknown[]) => undefined), resolveValuesWithoutEventOfProvider: jest.fn(async (..._input: unknown[]) => 0), raiseOverrideFlags: jest.fn(async (..._input: unknown[]) => undefined), resolveOfClosedOverrides: jest.fn(async (..._input: unknown[]) => 0) };

    await persistence(findings).persistSeasonTeams([feedTeam('1', 'AFC', 'EAST')], { sportLeagueSeasonId: seasonId, providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, playing: EVERY_TEAM_PLAYING });

    await expect(prisma.sportLeagueParticipant.findUniqueOrThrow({ where: { id: participantIds[0] }, select: { name: true } })).resolves.toEqual({ name: 'Team 1' });
    expect(findings.raiseOverrideFlags).not.toHaveBeenCalledWith(expect.objectContaining({ flags: expect.arrayContaining([expect.anything()]) }));
  });

  it('gives every club of a Premier League-style league its Season row with no conference, in the same statements for 2 clubs as for 20', async () => {
    const { seasonId, participantIds } = await clubLeague(2);
    await expect(persistence().persistSeasonTeams([feedTeam('1'), feedTeam('2')], { sportLeagueSeasonId: seasonId, providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, playing: EVERY_TEAM_PLAYING })).resolves.toMatchObject({ summary: { created: 2 }, rows: createdRows(2) });
    await expect(rowsOf(seasonId)).resolves.toEqual(participantIds.map((participantId) => ({ participantId, conferenceId: null, divisionId: null })));

    await expectSameStatementCount({
      seed: async (teams) => clubLeague(teams),
      call: async ({ seasonId: clubSeasonId, participantIds: clubs }) => {
        await persistence().persistSeasonTeams(clubs.map((_participantId, index) => feedTeam(String(index + 1))), { sportLeagueSeasonId: clubSeasonId, providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, playing: EVERY_TEAM_PLAYING });
        return rowsOf(clubSeasonId);
      },
      rowsShown: (rows) => rows.length,
    });
  });

  it('writes no participant and no Season row for a league whose participants are not teams', async () => {
    const prisma = getPrisma();
    const league = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Individuals ${randomUUID().slice(0, 8)}` });
    const { currentSeasonId } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: league.id }, select: { currentSeasonId: true } });
    if (currentSeasonId === null) throw new Error('the test league has no current Season');

    await expect(persistence().persistSeasonTeams([feedTeam('9', 'AFC')], { sportLeagueSeasonId: currentSeasonId, providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, playing: EVERY_TEAM_PLAYING })).resolves.toMatchObject({ summary: { created: 0 }, rows: createdRows(0) });

    expect(await prisma.sportLeagueParticipant.count({ where: { sportLeagueId: league.id } })).toBe(0);
    expect(await rowsOf(currentSeasonId)).toEqual([]);
  });

  it('writes a Season\'s team list in the same statements for 2 teams as for 20', async () => {
    await expectSameStatementCount({
      seed: async (teams) => conferenceLeague(teams),
      call: async ({ seasonId, participantIds }) => {
        await persistence().persistSeasonTeams(
          participantIds.map((_participantId, index) => feedTeam(String(index + 1), index % 2 === 0 ? 'AFC' : 'NFC', 'EAST')),
          { sportLeagueSeasonId: seasonId, providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, playing: EVERY_TEAM_PLAYING },
        );
        return rowsOf(seasonId);
      },
      rowsShown: (rows) => rows.length,
    });
  });
});
