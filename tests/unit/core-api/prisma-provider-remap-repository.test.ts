/**
 * What the provider re-map's Prisma adapter makes of the rows it reads (#2032, slice 28): which
 * data rows the new provider league lacks, how a Game's teams and event read at the new provider,
 * and which confirmed slot games still need copying. The queries themselves, and their counts,
 * are the integration suite's (`provider-remap.integration.ts`); here the reads are a double.
 */
import { ProviderSyncFindingReason, Sport } from '@poolmaster/shared/domain';
import { PrismaProviderRemapRepository } from '../../../packages/core-api/src/adapters/prisma-provider-remap-repository';
import type { RemapProviderMapping } from '@poolmaster/shared/db';
import { asAppClient } from '../../support/prisma-double';
import { balldontlieLeague } from '../../support/balldontlie-provider-rows';
import { feedMappingOf, feedMappingRow } from '../../support/selected-mapping';

function mapping(id: string, providerRowId: string): RemapProviderMapping {
  const providerLeague = balldontlieLeague(id, { id: `${id}-league`, name: id.toUpperCase(), sport: Sport.FOOTBALL });
  return {
    ...feedMappingOf({ provider: { ...providerLeague.provider, id: providerRowId }, league: providerLeague.league }, id),
    sportLeagueId: 'league-1',
    sportLeague: { name: 'Football', sport: Sport.FOOTBALL, timeZone: 'America/New_York' },
  };
}

const FROM = mapping('from', 'provider-a');
const TO = mapping('to', 'provider-b');
const none = () => jest.fn().mockResolvedValue([]);

describe('PrismaProviderRemapRepository data check', () => {
  type DataRowKind = 'positions' | 'conferences' | 'divisions' | 'seasons' | 'slots' | 'seedGroups' | 'formats' | 'sessionTypes' | 'teams';
  function dataRows(rows: Partial<Record<DataRowKind, unknown[]>>) {
    return asAppClient({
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

    const missing = await new PrismaProviderRemapRepository(prisma).findMissingDataMappings(FROM, TO);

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

    await expect(new PrismaProviderRemapRepository(prisma).findMissingDataMappings(FROM, TO)).resolves.toEqual([]);
  });
});

describe('PrismaProviderRemapRepository Games to re-map', () => {
  const side = (externalId: string | null) => ({ sportEventParticipant: { participant: { providerMappings: externalId === null ? [] : [{ externalId }] } } });
  function game(id: string, seasonId: string, sides: unknown[], eventIdAtTarget: string | null) {
    return {
      id,
      sportEventId: `event-${id}`,
      scheduledDate: new Date('2026-09-10T00:20:00.000Z'),
      providerMappings: [{ externalId: `cur-${id}` }],
      match: { sportEvent: { sportLeagueSeasonId: seasonId, providerMappings: eventIdAtTarget === null ? [] : [{ externalId: eventIdAtTarget }] }, sides },
    };
  }

  it('groups the Games by Season with their two teams\' ids at the new provider, none when a team has none there, and leaves out a Season with no Game', async () => {
    const prisma = asAppClient({
      sportLeagueSeason: { findMany: jest.fn().mockResolvedValue([
        { id: 's-2026', providerMappings: [{ providerSeasonId: '2026' }] },
        { id: 's-2027', providerMappings: [] },
      ]) },
      sportEventRoundMatchGame: { findMany: jest.fn().mockResolvedValue([
        game('g1', 's-2026', [side('kc'), side('buf')], 'week-1'),
        game('g2', 's-2026', [side('kc'), side(null)], null),
        game('g3', 's-2026', [side('kc')], null),
      ]) },
    });

    const seasons = await new PrismaProviderRemapRepository(prisma).findGamesToRemap(FROM, TO, ['s-2026', 's-2027']);

    expect(seasons).toEqual([{
      sportLeagueSeasonId: 's-2026',
      providerSeasonIdAtTarget: '2026',
      games: [
        expect.objectContaining({ sportEventRoundMatchGameId: 'g1', currentExternalId: 'cur-g1', teamExternalIds: ['kc', 'buf'], eventExternalIdAtTarget: 'week-1' }),
        expect.objectContaining({ sportEventRoundMatchGameId: 'g2', teamExternalIds: null, eventExternalIdAtTarget: null }),
        expect.objectContaining({ sportEventRoundMatchGameId: 'g3', teamExternalIds: null }),
      ],
    }]);
  });
});

describe('PrismaProviderRemapRepository players to re-map', () => {
  it('reads each player\'s team at the new provider through his current Season roster row, and whether an open or live contest counts him', async () => {
    const prisma = asAppClient({
      sportLeague: { findUniqueOrThrow: jest.fn().mockResolvedValue({ currentSeason: { id: 's-2026', providerMappings: [{ providerSeasonId: '2026' }] } }) },
      sportLeagueParticipantProviderMapping: { findMany: jest.fn()
        .mockResolvedValueOnce([
          { externalId: '33', participant: { id: 'p-33', name: 'Pat', rosterRows: [{ seasonTeam: { team: { providerMappings: [{ externalId: 'kc' }] } } }], sportEventParticipants: [{ id: 'ep-1' }] } },
          { externalId: '34', participant: { id: 'p-34', name: 'Sam', rosterRows: [], sportEventParticipants: [] } },
        ])
        .mockResolvedValueOnce([{ externalId: 'x-1' }]) },
    });

    const players = await new PrismaProviderRemapRepository(prisma).findPlayersToRemap(FROM, TO);

    expect(players).toEqual({
      providerSeasonIdAtTarget: '2026',
      players: [
        { participantId: 'p-33', name: 'Pat', currentExternalId: '33', teamExternalIdAtTarget: 'kc', inOpenContest: true },
        { participantId: 'p-34', name: 'Sam', currentExternalId: '34', teamExternalIdAtTarget: null, inOpenContest: false },
      ],
      externalIdsMappedAtTarget: ['x-1'],
    });
  });

  it('reads no Season id at the new provider for a league with no current Season', async () => {
    const prisma = asAppClient({
      sportLeague: { findUniqueOrThrow: jest.fn().mockResolvedValue({ currentSeason: null }) },
      sportLeagueParticipantProviderMapping: { findMany: none() },
    });

    await expect(new PrismaProviderRemapRepository(prisma).findPlayersToRemap(FROM, TO)).resolves.toEqual({ providerSeasonIdAtTarget: null, players: [], externalIdsMappedAtTarget: [] });
  });
});

describe('PrismaProviderRemapRepository confirmed slot games to re-map', () => {
  const confirmed = [
    { sportLeagueSeasonCompetitionSlotId: 'final', externalId: 'g-1', seasonSlot: { sportLeagueSeasonId: 's-2026' } },
    { sportLeagueSeasonCompetitionSlotId: 'final', externalId: 'g-2', seasonSlot: { sportLeagueSeasonId: 's-2026' } },
    { sportLeagueSeasonCompetitionSlotId: 'semi', externalId: 'g-3', seasonSlot: { sportLeagueSeasonId: 's-2026' } },
  ];

  it('keeps each game\'s id within one provider and leaves out one the new mapping already confirms', async () => {
    const gameMappings = { findMany: jest.fn() };
    const prisma = asAppClient({
      sportLeagueSeasonCompetitionSlotGameProviderMapping: { findMany: jest.fn().mockResolvedValueOnce(confirmed).mockResolvedValueOnce([{ externalId: 'g-2' }]) },
      sportEventRoundMatchGameProviderMapping: gameMappings,
    });

    const games = await new PrismaProviderRemapRepository(prisma).findConfirmedSlotGamesToRemap(FROM, { ...TO, providerRowId: FROM.providerRowId }, ['s-2026']);

    expect(games).toEqual([
      { seasonSlotId: 'final', sportLeagueSeasonId: 's-2026', currentExternalId: 'g-1', externalIdAtTarget: 'g-1' },
      { seasonSlotId: 'semi', sportLeagueSeasonId: 's-2026', currentExternalId: 'g-3', externalIdAtTarget: 'g-3' },
    ]);
    expect(gameMappings.findMany).not.toHaveBeenCalled();
  });

  it('reads each game\'s id at another provider through its Game, none for a Game not mapped there yet', async () => {
    const prisma = asAppClient({
      sportLeagueSeasonCompetitionSlotGameProviderMapping: { findMany: jest.fn().mockResolvedValueOnce(confirmed).mockResolvedValueOnce([{ externalId: 'b-2' }]) },
      sportEventRoundMatchGameProviderMapping: { findMany: jest.fn().mockResolvedValue([
        { externalId: 'g-1', game: { providerMappings: [{ externalId: 'b-1' }] } },
        { externalId: 'g-2', game: { providerMappings: [{ externalId: 'b-2' }] } },
        { externalId: 'g-3', game: { providerMappings: [] } },
      ]) },
    });

    const games = await new PrismaProviderRemapRepository(prisma).findConfirmedSlotGamesToRemap(FROM, TO, ['s-2026']);

    expect(games).toEqual([
      { seasonSlotId: 'final', sportLeagueSeasonId: 's-2026', currentExternalId: 'g-1', externalIdAtTarget: 'b-1' },
      { seasonSlotId: 'semi', sportLeagueSeasonId: 's-2026', currentExternalId: 'g-3', externalIdAtTarget: null },
    ]);
  });

  it('reads no Game for a league with no confirmed slot game', async () => {
    const gameMappings = { findMany: jest.fn() };
    const prisma = asAppClient({
      sportLeagueSeasonCompetitionSlotGameProviderMapping: { findMany: none() },
      sportEventRoundMatchGameProviderMapping: gameMappings,
    });

    await expect(new PrismaProviderRemapRepository(prisma).findConfirmedSlotGamesToRemap(FROM, TO, ['s-2026'])).resolves.toEqual([]);
    expect(gameMappings.findMany).not.toHaveBeenCalled();
  });
});

describe('PrismaProviderRemapRepository mapping reads', () => {
  it('reads a mapping with its Provider row and sport league, and none for an unknown one', async () => {
    const row = {
      sportLeagueId: 'league-1',
      sportLeague: { name: 'Football', timeZone: 'America/New_York', sport: { sport: Sport.FOOTBALL } },
      ...feedMappingRow(TO.providerLeague, 'to'),
    };
    const findFirst = jest.fn().mockResolvedValueOnce(row).mockResolvedValueOnce(null);
    const repository = new PrismaProviderRemapRepository(asAppClient({ sportLeagueProviderMapping: { findFirst } }));

    await expect(repository.findMappingOfProviderLeague('league-1', 'to-league')).resolves.toMatchObject({
      id: 'to', providerLeagueCode: 'to', sportLeagueId: 'league-1', providerRowId: 'provider-b', providerIsEnabled: true, providerLeague: TO.providerLeague,
      sportLeague: { name: 'Football', sport: Sport.FOOTBALL, timeZone: 'America/New_York' },
    });
    await expect(repository.findMapping('league-1', 'nope')).resolves.toBeNull();
    expect(findFirst.mock.calls.map(([args]: [{ where: unknown }]) => args.where)).toEqual([{ providerLeagueId: 'to-league', sportLeagueId: 'league-1' }, { id: 'nope', sportLeagueId: 'league-1' }]);
  });
});
