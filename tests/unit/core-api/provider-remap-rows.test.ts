/**
 * What the provider re-map makes of the rows each owner's adapter reads (#2032, slice 28): which
 * data rows the new provider league lacks, how a Game's teams and event read at the new provider,
 * and which confirmed slot games still need copying. The queries themselves, and their counts,
 * are the integration suite's (`provider-remap.integration.ts`); here the reads are a double.
 */
import type { PrismaClient } from '@prisma/client';
import { BackgroundJobStatus, ParticipantType, ProviderSyncFindingReason, Sport, StartPrecision } from '@poolmaster/shared/domain';
import { PrismaAdminOverrideRepository } from '../../../packages/core-api/src/adapters/prisma-admin-override-repository';
import { PrismaBackgroundJobRepository } from '../../../packages/core-api/src/adapters/prisma-background-job-repository';
import { PrismaJobItemRepository } from '../../../packages/core-api/src/adapters/prisma-job-item-repository';
import { PrismaProviderDefinitionMappingRepository } from '../../../packages/core-api/src/adapters/prisma-provider-definition-mapping-repository';
import { DueRowClaims } from '../../../packages/core-api/src/adapters/due-row-claims';
import { PrismaRemapCatalogRepository } from '../../../packages/core-api/src/adapters/prisma-remap-catalog-repository';
import { PrismaRemapEventRepository } from '../../../packages/core-api/src/adapters/prisma-remap-event-repository';
import { PrismaRemapParticipantReader } from '../../../packages/core-api/src/adapters/prisma-remap-participant-reader';
import { ProviderRemapRows, type ProviderRemapRowsDeps } from '../../../packages/core-api/src/modules/ingestion/remap/provider-remap-rows';
import type { RemapProviderMapping } from '@poolmaster/shared/db';
import { asAppClient, asOwnerClient } from '../../support/prisma-double';
import { balldontlieLeague } from '../../support/balldontlie-provider-rows';
import { feedMappingOf } from '../../support/selected-mapping';
import { backgroundJobTypeDefinitions } from '../../support/background-job-type-definitions';
import { TEST_TUNING } from '../../support/system-config';

function mapping(id: string, providerRowId: string): RemapProviderMapping {
  const providerLeague = balldontlieLeague(id, { id: `${id}-league`, name: id.toUpperCase(), sport: Sport.FOOTBALL });
  return {
    ...feedMappingOf({ provider: { ...providerLeague.provider, id: providerRowId }, league: providerLeague.league }, id),
    sportLeagueId: 'league-1',
    sportLeague: { name: 'Football', sport: Sport.FOOTBALL, timeZone: 'America/New_York' },
  };
}

/** The tables of every owner the re-map asks, as one partial Prisma double. */
type RemapTables = { [K in keyof PrismaClient]?: unknown };
const tables = (double: RemapTables): RemapTables => double;

/** The re-map's rows over these tables; what other owners' own reads answer is handed in. */
function remapRowsOver(double: RemapTables, reads: Partial<ProviderRemapRowsDeps> = {}): ProviderRemapRows {
  return new ProviderRemapRows({
    catalog: new PrismaRemapCatalogRepository(asOwnerClient<'sportCatalog'>(double)),
    sportLeagues: { findCurrentSeason: jest.fn().mockResolvedValue({ name: 'Football', currentSeasonId: null }) },
    seasons: { findTeamsOfSeason: jest.fn().mockResolvedValue(new Map()) },
    events: new PrismaRemapEventRepository(asOwnerClient<'events'>(double)),
    participants: new PrismaRemapParticipantReader(asOwnerClient<'participants'>(double)),
    participantMappings: { addMissingProviderIds: jest.fn().mockResolvedValue(0) },
    definitionMappings: new PrismaProviderDefinitionMappingRepository(asOwnerClient<'ingestion'>(double)),
    providers: { findLeaguesToCall: jest.fn().mockResolvedValue(new Map()) },
    overrides: new PrismaAdminOverrideRepository(asOwnerClient<'adminOverrides'>(double), { sportEvent: jest.fn(), sportLeagueSeason: jest.fn(), participantsForOverrides: jest.fn() }),
    jobs: new PrismaBackgroundJobRepository(asOwnerClient<'jobQueue'>(double), new DueRowClaims(asAppClient({})), TEST_TUNING.jobs, backgroundJobTypeDefinitions, new PrismaJobItemRepository(asOwnerClient<'jobQueue'>(double), new DueRowClaims(asAppClient({})), TEST_TUNING.jobs)),
    ...reads,
  });
}

const FROM = mapping('from', 'provider-a');
const TO = mapping('to', 'provider-b');
const none = () => jest.fn().mockResolvedValue([]);

describe('ProviderRemapRows data check', () => {
  type DataRowKind = 'positions' | 'conferences' | 'divisions' | 'seasons' | 'slots' | 'seedGroups' | 'formats' | 'sessionTypes' | 'teams';
  function dataRows(rows: Partial<Record<DataRowKind, unknown[]>>) {
    return tables({
      sportLeaguePositionProviderMapping: { findMany: jest.fn().mockResolvedValue(rows.positions ?? []) },
      sportLeagueConferenceProviderMapping: { findMany: jest.fn().mockResolvedValue(rows.conferences ?? []) },
      sportLeagueConferenceDivisionProviderMapping: { findMany: jest.fn().mockResolvedValue(rows.divisions ?? []) },
      sportLeagueSeasonProviderMapping: { findMany: jest.fn().mockResolvedValue(rows.seasons ?? []) },
      sportLeagueCompetitionSlotProviderMapping: { findMany: jest.fn().mockResolvedValue(rows.slots ?? []) },
      sportLeagueCompetitionSeedGroupProviderMapping: { findMany: jest.fn().mockResolvedValue(rows.seedGroups ?? []) },
      sportLeagueProviderMappingScoredFormat: { findMany: jest.fn().mockResolvedValue(rows.formats ?? []) },
      sportLeagueProviderSessionTypeMapping: { findMany: jest.fn().mockResolvedValue(rows.sessionTypes ?? []) },
      sportLeagueParticipantProviderMapping: { findMany: jest.fn().mockResolvedValue(rows.teams ?? []) },
    });
  }

  it('gives each row the current provider league has and the new one does not the reason naming its kind of data, and none it has at both', async () => {
    const prisma = dataRows({
      positions: [
        { sportLeagueProviderMappingId: 'from', providerCode: 'QB', sportLeaguePositionId: 'qb' },
        { sportLeagueProviderMappingId: 'to', providerCode: 'QB', sportLeaguePositionId: 'qb' },
        { sportLeagueProviderMappingId: 'from', providerCode: 'K', sportLeaguePositionId: 'k' },
      ],
      conferences: [{ sportLeagueProviderMappingId: 'from', providerCode: 'AFC', conferenceId: 'afc' }],
      divisions: [{ sportLeagueProviderMappingId: 'from', providerCode: 'AFC West', divisionId: 'west' }],
      seasons: [{ sportLeagueProviderMappingId: 'from', providerSeasonId: '2026', sportLeagueSeasonId: 's-2026' }],
      slots: [
        { sportLeagueProviderMappingId: 'from', providerValue: 'wk-1', providerSeasonType: null, providerPlace: null, sportLeagueCompetitionSlotId: 'week-1' },
        { sportLeagueProviderMappingId: 'from', providerValue: null, providerSeasonType: 'POSTSEASON', providerPlace: 4, sportLeagueCompetitionSlotId: 'final' },
      ],
      seedGroups: [{ sportLeagueProviderMappingId: 'from', providerValue: 'afc', seedGroupId: 'g-afc' }],
      formats: [{ sportLeagueProviderMappingId: 'from', format: 'GAME' }],
      sessionTypes: [{ sportLeagueProviderMappingId: 'from', providerSessionType: 'regular' }],
      teams: [
        { providerId: 'provider-a', externalId: '17', participantId: 'chiefs' },
        { providerId: 'provider-a', externalId: '12', participantId: 'bills' },
        { providerId: 'provider-b', externalId: 'kc', participantId: 'chiefs' },
      ],
    });

    const missing = await remapRowsOver(prisma).findMissingDataMappings(FROM, TO);

    expect(missing).toEqual([
      { providerValue: 'K', providerSeasonPlace: null, reason: ProviderSyncFindingReason.POSITION_NOT_AT_TARGET, participantId: null },
      { providerValue: 'AFC', providerSeasonPlace: null, reason: ProviderSyncFindingReason.CONFERENCE_NOT_AT_TARGET, participantId: null },
      { providerValue: 'AFC West', providerSeasonPlace: null, reason: ProviderSyncFindingReason.DIVISION_NOT_AT_TARGET, participantId: null },
      { providerValue: '2026', providerSeasonPlace: null, reason: ProviderSyncFindingReason.SEASON_NOT_AT_TARGET, participantId: null },
      { providerValue: 'wk-1', providerSeasonPlace: null, reason: ProviderSyncFindingReason.SLOT_NOT_AT_TARGET, participantId: null },
      { providerValue: null, providerSeasonPlace: { seasonType: 'POSTSEASON', place: 4 }, reason: ProviderSyncFindingReason.SLOT_NOT_AT_TARGET, participantId: null },
      { providerValue: 'afc', providerSeasonPlace: null, reason: ProviderSyncFindingReason.SEED_GROUP_NOT_AT_TARGET, participantId: null },
      { providerValue: 'GAME', providerSeasonPlace: null, reason: ProviderSyncFindingReason.SCORED_FORMAT_NOT_AT_TARGET, participantId: null },
      { providerValue: 'regular', providerSeasonPlace: null, reason: ProviderSyncFindingReason.SESSION_TYPE_NOT_AT_TARGET, participantId: null },
      { providerValue: '12', providerSeasonPlace: null, reason: ProviderSyncFindingReason.TEAM_NOT_AT_TARGET, participantId: 'bills' },
    ]);
  });

  it('asks for no session type at the new provider league when the current one names none', async () => {
    const prisma = dataRows({ sessionTypes: [{ sportLeagueProviderMappingId: 'to', providerSessionType: 'regular' }] });

    await expect(remapRowsOver(prisma).findMissingDataMappings(FROM, TO)).resolves.toEqual([]);
  });
});

describe('ProviderRemapRows Games to re-map', () => {
  const side = (participantId: string | null) => ({ sportEventParticipant: participantId === null ? null : { participantId } });
  function game(id: string, seasonId: string, sides: unknown[], eventIdAtTarget: string | null) {
    return {
      id,
      sportEventId: `event-${id}`,
      gameNumber: 1,
      scheduledDate: null,
      providerMappings: [{ externalId: `cur-${id}` }],
      match: { scheduledDate: new Date('2026-09-10T00:20:00.000Z'), sportEvent: { sportLeagueSeasonId: seasonId, providerMappings: eventIdAtTarget === null ? [] : [{ externalId: eventIdAtTarget }] }, sides },
    };
  }

  it('groups the Games by Season with their two teams\' ids at the new provider, none when a team has none there or a side is open', async () => {
    const prisma = tables({
      sportLeagueSeasonProviderMapping: { findMany: jest.fn().mockResolvedValue([{ sportLeagueSeasonId: 's-2026', providerSeasonId: '2026' }]) },
      sportLeagueParticipantProviderMapping: { findMany: jest.fn().mockResolvedValue([
        { providerId: 'provider-b', participantId: 'chiefs', externalId: 'kc' },
        { providerId: 'provider-b', participantId: 'bills', externalId: 'buf' },
      ]) },
      sportEventRoundMatchGame: { findMany: jest.fn().mockResolvedValue([
        game('g0', 's-2027', [side('chiefs'), side(null)], null),
        game('g1', 's-2026', [side('chiefs'), side('bills')], 'week-1'),
        game('g2', 's-2026', [side('chiefs'), side('jets')], null),
        game('g3', 's-2026', [side('chiefs')], null),
      ]) },
    });

    const seasons = await remapRowsOver(prisma).findGamesToRemap(FROM, TO, ['s-2026', 's-2027']);

    expect(seasons).toEqual([
      {
        sportLeagueSeasonId: 's-2026',
        providerSeasonIdAtTarget: '2026',
        games: [
          { sportEventRoundMatchGameId: 'g1', sportEventId: 'event-g1', currentExternalId: 'cur-g1', scheduledDate: new Date('2026-09-10T00:20:00.000Z'), teamExternalIds: ['kc', 'buf'], eventExternalIdAtTarget: 'week-1' },
          expect.objectContaining({ sportEventRoundMatchGameId: 'g2', teamExternalIds: null, eventExternalIdAtTarget: null }),
          expect.objectContaining({ sportEventRoundMatchGameId: 'g3', teamExternalIds: null }),
        ],
      },
      { sportLeagueSeasonId: 's-2027', providerSeasonIdAtTarget: null, games: [expect.objectContaining({ sportEventRoundMatchGameId: 'g0', teamExternalIds: null })] },
    ]);
  });

  it('reads no team and no Season when no Game is left to re-map', async () => {
    await expect(remapRowsOver(tables({ sportEventRoundMatchGame: { findMany: none() } })).findGamesToRemap(FROM, TO, ['s-2026'])).resolves.toEqual([]);
  });
});

describe('ProviderRemapRows kickoff overrides', () => {
  const kickoffGame = (id: string, seasonId: string, there: string | null) => ({
    id,
    sportEventId: `event-${id}`,
    gameNumber: 1,
    scheduledDate: null,
    scheduledDatePrecision: null,
    providerMappings: there === null ? [] : [{ externalId: there }],
    match: { scheduledDate: new Date('2026-09-10T00:20:00.000Z'), scheduledDatePrecision: StartPrecision.DATE_TIME, sportEvent: { sportLeagueSeasonId: seasonId } },
  });

  it('answers each override, oldest first, with its Game\'s kickoff and what the new provider calls the Game and its Season', async () => {
    const prisma = tables({
      adminOverride: { findMany: jest.fn().mockResolvedValue([{ id: 'o-1', sportEventRoundMatchGameId: 'g2' }, { id: 'o-2', sportEventRoundMatchGameId: 'g1' }, { id: 'o-3', sportEventRoundMatchGameId: null }]) },
      sportEventRoundMatchGame: { findMany: jest.fn().mockResolvedValue([kickoffGame('g1', 's-2026', 'n-1'), kickoffGame('g2', 's-2027', null)]) },
      sportLeagueSeasonProviderMapping: { findMany: jest.fn().mockResolvedValue([{ sportLeagueSeasonId: 's-2026', providerSeasonId: '2026' }]) },
    });
    const kickoff = { at: new Date('2026-09-10T00:20:00.000Z'), precision: StartPrecision.DATE_TIME };

    await expect(remapRowsOver(prisma).findKickoffOverridesAt(TO, ['s-2026', 's-2027'])).resolves.toEqual([
      { adminOverrideId: 'o-1', sportEventId: 'event-g2', sportLeagueSeasonId: 's-2027', kickoff, externalIdAtTarget: null, providerSeasonIdAtTarget: null },
      { adminOverrideId: 'o-2', sportEventId: 'event-g1', sportLeagueSeasonId: 's-2026', kickoff, externalIdAtTarget: 'n-1', providerSeasonIdAtTarget: '2026' },
    ]);
  });

  it('reads no Game when no kickoff is held, and nothing for no Season', async () => {
    const findMany = none();
    const rows = remapRowsOver(tables({ adminOverride: { findMany } }));

    await expect(rows.findKickoffOverridesAt(TO, ['s-2026'])).resolves.toEqual([]);
    await expect(rows.findKickoffOverridesAt(TO, [])).resolves.toEqual([]);
    expect(findMany).toHaveBeenCalledTimes(1);
  });
});

describe('ProviderRemapRows newest re-map', () => {
  const mapped = { sportLeagueProviderMapping: { findUnique: jest.fn().mockResolvedValue({ id: 'to' }) } };
  const kickoffOverrides = [{ adminOverrideId: '4c5a7a52-6a6b-4f0e-8a3c-0d1d5a5f7f10', agrees: true }];

  it('answers a finished re-map\'s status, and no kickoff comparison for one that recorded none', async () => {
    const prisma = tables({ ...mapped, backgroundJob: { findFirst: jest.fn().mockResolvedValue({ status: BackgroundJobStatus.SUCCEEDED, result: { gamesMapped: 3 } }) } });

    await expect(remapRowsOver(prisma).findLatestRemap('league-1', 'to-league')).resolves.toEqual({ status: BackgroundJobStatus.SUCCEEDED, kickoffOverrides: [] });
  });

  it('answers what a finished re-map found of each kickoff a root admin holds', async () => {
    const prisma = tables({ ...mapped, backgroundJob: { findFirst: jest.fn().mockResolvedValue({ status: BackgroundJobStatus.SUCCEEDED, result: { kickoffOverrides } }) } });

    await expect(remapRowsOver(prisma).findLatestRemap('league-1', 'to-league')).resolves.toEqual({ status: BackgroundJobStatus.SUCCEEDED, kickoffOverrides });
  });

  it('answers no comparison for a re-map that has not succeeded, whatever it recorded', async () => {
    const prisma = tables({ ...mapped, backgroundJob: { findFirst: jest.fn().mockResolvedValue({ status: BackgroundJobStatus.FAILED, result: { kickoffOverrides } }) } });

    await expect(remapRowsOver(prisma).findLatestRemap('league-1', 'to-league')).resolves.toEqual({ status: BackgroundJobStatus.FAILED, kickoffOverrides: [] });
  });

  it('answers none for a mapped league with no re-map queued', async () => {
    const prisma = tables({ ...mapped, backgroundJob: { findFirst: jest.fn().mockResolvedValue(null) } });

    await expect(remapRowsOver(prisma).findLatestRemap('league-1', 'to-league')).resolves.toBeNull();
  });
});

describe('ProviderRemapRows players to re-map', () => {
  it('reads each player\'s team at the new provider through his current Season roster row, and whether an open or live contest counts him', async () => {
    const prisma = tables({
      sportLeagueParticipantProviderMapping: { findMany: jest.fn().mockImplementation(({ where }: { where: { participantType: ParticipantType; participant?: unknown } }) => Promise.resolve(
        where.participantType === ParticipantType.TEAM
          ? [{ providerId: 'provider-b', participantId: 'chiefs', externalId: 'kc' }]
          : where.participant === undefined
            ? [{ externalId: 'x-1' }]
            : [
              { externalId: '33', participant: { id: 'p-33', name: 'Pat', rosterRows: [{ seasonTeamId: 'st-chiefs' }] } },
              { externalId: '34', participant: { id: 'p-34', name: 'Sam', rosterRows: [] } },
              { externalId: '35', participant: { id: 'p-35', name: 'Lee', rosterRows: [{ seasonTeamId: 'st-jets' }] } },
            ],
      )) },
      sportLeagueSeasonProviderMapping: { findMany: jest.fn().mockResolvedValue([{ sportLeagueSeasonId: 's-2026', providerSeasonId: '2026' }]) },
      sportEventParticipant: { findMany: jest.fn().mockResolvedValue([{ participantId: 'p-33' }]) },
    });

    const players = await remapRowsOver(prisma, {
      sportLeagues: { findCurrentSeason: jest.fn().mockResolvedValue({ name: 'Football', currentSeasonId: 's-2026' }) },
      seasons: { findTeamsOfSeason: jest.fn().mockResolvedValue(new Map([['st-chiefs', 'chiefs'], ['st-jets', 'jets']])) },
    }).findPlayersToRemap(FROM, TO);

    expect(players).toEqual({
      providerSeasonIdAtTarget: '2026',
      players: [
        { participantId: 'p-33', name: 'Pat', currentExternalId: '33', teamExternalIdAtTarget: 'kc', inOpenContest: true },
        { participantId: 'p-34', name: 'Sam', currentExternalId: '34', teamExternalIdAtTarget: null, inOpenContest: false },
        { participantId: 'p-35', name: 'Lee', currentExternalId: '35', teamExternalIdAtTarget: null, inOpenContest: false },
      ],
      externalIdsMappedAtTarget: ['x-1'],
    });
  });

  it('reads no Season id at the new provider for a league with no current Season', async () => {
    const prisma = tables({ sportLeagueParticipantProviderMapping: { findMany: none() } });

    await expect(remapRowsOver(prisma).findPlayersToRemap(FROM, TO)).resolves.toEqual({ providerSeasonIdAtTarget: null, players: [], externalIdsMappedAtTarget: [] });
  });
});

describe('ProviderRemapRows confirmed slot games to re-map', () => {
  const confirmed = [
    { sportLeagueSeasonCompetitionSlotId: 'final', externalId: 'g-1', seasonSlot: { sportLeagueSeasonId: 's-2026' } },
    { sportLeagueSeasonCompetitionSlotId: 'final', externalId: 'g-2', seasonSlot: { sportLeagueSeasonId: 's-2026' } },
    { sportLeagueSeasonCompetitionSlotId: 'semi', externalId: 'g-3', seasonSlot: { sportLeagueSeasonId: 's-2026' } },
  ];

  it('keeps each game\'s id within one provider and leaves out one the new mapping already confirms', async () => {
    const gameMappings = { findMany: jest.fn() };
    const prisma = tables({
      sportLeagueSeasonCompetitionSlotGameProviderMapping: { findMany: jest.fn().mockResolvedValueOnce(confirmed).mockResolvedValueOnce([{ externalId: 'g-2' }]) },
      sportEventRoundMatchGameProviderMapping: gameMappings,
    });

    const games = await remapRowsOver(prisma).findConfirmedSlotGamesToRemap(FROM, { ...TO, providerRowId: FROM.providerRowId }, ['s-2026']);

    expect(games).toEqual([
      { seasonSlotId: 'final', sportLeagueSeasonId: 's-2026', currentExternalId: 'g-1', externalIdAtTarget: 'g-1' },
      { seasonSlotId: 'semi', sportLeagueSeasonId: 's-2026', currentExternalId: 'g-3', externalIdAtTarget: 'g-3' },
    ]);
    expect(gameMappings.findMany).not.toHaveBeenCalled();
  });

  it('reads each game\'s id at another provider through its Game, none for a Game not mapped there yet', async () => {
    const prisma = tables({
      sportLeagueSeasonCompetitionSlotGameProviderMapping: { findMany: jest.fn().mockResolvedValueOnce(confirmed).mockResolvedValueOnce([{ externalId: 'b-2' }]) },
      sportEventRoundMatchGameProviderMapping: { findMany: jest.fn().mockResolvedValue([
        { externalId: 'g-1', game: { providerMappings: [{ externalId: 'b-1' }] } },
        { externalId: 'g-2', game: { providerMappings: [{ externalId: 'b-2' }] } },
        { externalId: 'g-3', game: { providerMappings: [] } },
      ]) },
    });

    const games = await remapRowsOver(prisma).findConfirmedSlotGamesToRemap(FROM, TO, ['s-2026']);

    expect(games).toEqual([
      { seasonSlotId: 'final', sportLeagueSeasonId: 's-2026', currentExternalId: 'g-1', externalIdAtTarget: 'b-1' },
      { seasonSlotId: 'semi', sportLeagueSeasonId: 's-2026', currentExternalId: 'g-3', externalIdAtTarget: null },
    ]);
  });

  it('reads no Game for a league with no confirmed slot game', async () => {
    const gameMappings = { findMany: jest.fn() };
    const prisma = tables({
      sportLeagueSeasonCompetitionSlotGameProviderMapping: { findMany: none() },
      sportEventRoundMatchGameProviderMapping: gameMappings,
    });

    await expect(remapRowsOver(prisma).findConfirmedSlotGamesToRemap(FROM, TO, ['s-2026'])).resolves.toEqual([]);
    expect(gameMappings.findMany).not.toHaveBeenCalled();
  });
});

describe('ProviderRemapRows mapping reads', () => {
  it('reads a mapping with its Provider row and sport league, and none for an unknown one', async () => {
    const row = {
      sportLeagueId: 'league-1',
      sportLeague: { name: 'Football', timeZone: 'America/New_York', sport: { sport: Sport.FOOTBALL } },
      id: 'to',
      providerLeagueId: 'to-league',
    };
    const findFirst = jest.fn().mockResolvedValueOnce(row).mockResolvedValueOnce(null);
    const repository = remapRowsOver(tables({ sportLeagueProviderMapping: { findFirst } }), { providers: { findLeaguesToCall: jest.fn().mockResolvedValue(new Map([['to-league', TO.providerLeague]])) } });

    await expect(repository.findMappingOfProviderLeague('league-1', 'to-league')).resolves.toMatchObject({
      id: 'to', providerLeagueCode: 'to', sportLeagueId: 'league-1', providerRowId: 'provider-b', providerIsEnabled: true, providerLeague: TO.providerLeague,
      sportLeague: { name: 'Football', sport: Sport.FOOTBALL, timeZone: 'America/New_York' },
    });
    await expect(repository.findMapping('league-1', 'nope')).resolves.toBeNull();
    expect(findFirst.mock.calls.map(([args]: [{ where: unknown }]) => args.where)).toEqual([{ providerLeagueId: 'to-league', sportLeagueId: 'league-1' }, { id: 'nope', sportLeagueId: 'league-1' }]);
  });
});
