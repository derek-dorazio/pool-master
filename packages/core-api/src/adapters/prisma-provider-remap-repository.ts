/**
 * Prisma adapter for ProviderRemapRepository (#2032, slice 28): what a provider switch reads of a
 * sport league's provider-keyed rows.
 */
import type { Prisma, PrismaClient } from '@prisma/client';
import type { ProviderRemapRepository, RemapConfirmedSlotGame, RemapGameMappingWrite, RemapMissingMapping, RemapPlayers, RemapProviderMapping, RemapSeasonGames, RemapUnmappedEvent } from '@poolmaster/shared/db';
import { BackgroundJobType, ParticipantType, type BackgroundJobStatus, type SportLeagueProviderMapping, ACTIVE_LEAGUE_CONTEST_STATUSES } from '@poolmaster/shared/domain';
import { toSelectedProviderMapping } from './prisma-sport-catalog-repositories';
import { eventNameIn, eventNamesOf } from './event-names';
import { catalogProviderLeague } from './provider-catalog';

function expectMapping(mapping: SportLeagueProviderMapping | null): SportLeagueProviderMapping {
  if (mapping === null) throw new Error('A provider league mapping read as none');
  return mapping;
}

/** The rows of `from` whose subject has none at `to`. */
function lacking<T>(fromRows: readonly T[], toRows: readonly T[], subjectOf: (row: T) => string): T[] {
  const covered = new Set(toRows.map(subjectOf));
  return fromRows.filter((row) => !covered.has(subjectOf(row)));
}

export class PrismaProviderRemapRepository implements ProviderRemapRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findMapping(sportLeagueId: string, mappingId: string): Promise<RemapProviderMapping | null> {
    return this.findMappingWhere({ id: mappingId, sportLeagueId });
  }

  async findMappingOfProviderLeague(sportLeagueId: string, providerLeagueId: string): Promise<RemapProviderMapping | null> {
    return this.findMappingWhere({ providerLeagueId, sportLeagueId });
  }

  async findMappedProviderLeagueIds(sportLeagueId: string): Promise<string[]> {
    const rows = await this.prisma.sportLeagueProviderMapping.findMany({ where: { sportLeagueId }, select: { providerLeagueId: true } });
    return rows.map((row) => row.providerLeagueId);
  }

  async findLatestRemapStatus(sportLeagueId: string, providerLeagueId: string): Promise<BackgroundJobStatus | null> {
    const mapping = await this.prisma.sportLeagueProviderMapping.findFirst({ where: { sportLeagueId, providerLeagueId }, select: { id: true } });
    if (mapping === null) return null;
    const job = await this.prisma.backgroundJob.findFirst({
      where: { sportLeagueId, type: BackgroundJobType.REMAP_PROVIDER, payload: { path: ['sportLeagueProviderMappingId'], equals: mapping.id } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { status: true },
    });
    return job?.status ?? null;
  }

  private async findMappingWhere(where: Prisma.SportLeagueProviderMappingWhereInput): Promise<RemapProviderMapping | null> {
    const row = await this.prisma.sportLeagueProviderMapping.findFirst({
      where,
      select: { id: true, sportLeagueId: true, providerLeagueId: true, sportLeague: { select: { name: true, timeZone: true, sport: { select: { sport: true } } } } },
    });
    if (row === null) return null;
    return {
      ...expectMapping(toSelectedProviderMapping(row)),
      sportLeagueId: row.sportLeagueId,
      providerRowId: catalogProviderLeague(row.providerLeagueId).provider.id,
      sportLeague: { name: row.sportLeague.name, sport: row.sportLeague.sport.sport, timeZone: row.sportLeague.timeZone },
    };
  }

  async findMissingDataMappings(from: RemapProviderMapping, to: RemapProviderMapping): Promise<RemapMissingMapping[]> {
    const mappingIds = [from.id, to.id];
    const sportLeagueId = from.sportLeagueId;
    const [positions, conferences, divisions, seasons, slots, seedGroups, formats, sessionTypes, teams] = await Promise.all([
      this.prisma.sportLeaguePositionProviderMapping.findMany({ where: { sportLeagueId, sportLeagueProviderMappingId: { in: mappingIds } }, select: { sportLeagueProviderMappingId: true, providerCode: true, sportLeaguePositionId: true, position: { select: { code: true } } } }),
      this.prisma.sportLeagueConferenceProviderMapping.findMany({ where: { sportLeagueId, sportLeagueProviderMappingId: { in: mappingIds } }, select: { sportLeagueProviderMappingId: true, providerCode: true, conferenceId: true, conference: { select: { code: true } } } }),
      this.prisma.sportLeagueConferenceDivisionProviderMapping.findMany({ where: { sportLeagueId, sportLeagueProviderMappingId: { in: mappingIds } }, select: { sportLeagueProviderMappingId: true, providerCode: true, divisionId: true, division: { select: { code: true } } } }),
      this.prisma.sportLeagueSeasonProviderMapping.findMany({ where: { sportLeagueId, sportLeagueProviderMappingId: { in: mappingIds } }, select: { sportLeagueProviderMappingId: true, providerSeasonId: true, sportLeagueSeasonId: true, season: { select: { name: true } } } }),
      this.prisma.sportLeagueCompetitionSlotProviderMapping.findMany({ where: { sportLeagueId, sportLeagueProviderMappingId: { in: mappingIds } }, select: { sportLeagueProviderMappingId: true, providerValue: true, providerSeasonType: true, providerPlace: true, sportLeagueCompetitionSlotId: true, slot: { select: { key: true } } } }),
      this.prisma.sportLeagueCompetitionSeedGroupProviderMapping.findMany({ where: { sportLeagueId, sportLeagueProviderMappingId: { in: mappingIds } }, select: { sportLeagueProviderMappingId: true, providerValue: true, seedGroupId: true, seedGroup: { select: { code: true } } } }),
      this.prisma.sportLeagueProviderMappingScoredFormat.findMany({ where: { sportLeagueId, sportLeagueProviderMappingId: { in: mappingIds } }, select: { sportLeagueProviderMappingId: true, format: true } }),
      this.prisma.sportLeagueProviderSessionTypeMapping.findMany({ where: { sportLeagueId, sportLeagueProviderMappingId: { in: mappingIds } }, select: { sportLeagueProviderMappingId: true, providerSessionType: true } }),
      this.prisma.participantProviderMapping.findMany({ where: { sportLeagueId, participantType: ParticipantType.TEAM, providerId: { in: [from.providerRowId, to.providerRowId] } }, select: { providerId: true, externalId: true, participantId: true, participant: { select: { name: true } } } }),
    ]);
    const split = <T extends { sportLeagueProviderMappingId: string }>(rows: readonly T[]): [T[], T[]] => [rows.filter((row) => row.sportLeagueProviderMappingId === from.id), rows.filter((row) => row.sportLeagueProviderMappingId === to.id)];
    const missing: RemapMissingMapping[] = [];
    const add = (providerValue: string, name: string, participantId: string | null = null) => missing.push({ providerValue, providerSeasonPlace: null, name, participantId });
    for (const row of lacking(...split(positions), (each) => each.sportLeaguePositionId)) add(row.providerCode, `Position ${row.position.code}`);
    for (const row of lacking(...split(conferences), (each) => each.conferenceId)) add(row.providerCode, `Conference ${row.conference.code}`);
    for (const row of lacking(...split(divisions), (each) => each.divisionId)) add(row.providerCode, `Division ${row.division.code}`);
    for (const row of lacking(...split(seasons), (each) => each.sportLeagueSeasonId)) add(row.providerSeasonId, `Season ${row.season.name}`);
    for (const row of lacking(...split(slots), (each) => each.sportLeagueCompetitionSlotId)) {
      const providerSeasonPlace = row.providerSeasonType === null ? null : { seasonType: row.providerSeasonType, place: row.providerPlace };
      missing.push({ providerValue: row.providerValue, providerSeasonPlace, name: `Slot ${row.slot.key}`, participantId: null });
    }
    for (const row of lacking(...split(seedGroups), (each) => each.seedGroupId)) add(row.providerValue, `Seed group ${row.seedGroup.code}`);
    for (const row of lacking(...split(formats), (each) => each.format)) add(row.format, `Scored format ${row.format}`);
    const [fromSessions, toSessions] = split(sessionTypes);
    if (fromSessions.length > 0 && toSessions.length === 0) for (const row of fromSessions) add(row.providerSessionType, `Session type ${row.providerSessionType}`);
    const fromTeams = teams.filter((row) => row.providerId === from.providerRowId);
    const toTeams = teams.filter((row) => row.providerId === to.providerRowId);
    for (const row of lacking(fromTeams, toTeams, (each) => each.participantId)) add(row.externalId, row.participant.name, row.participantId);
    return missing;
  }

  async findGamesToRemap(from: RemapProviderMapping, to: RemapProviderMapping): Promise<RemapSeasonGames[]> {
    const sportLeagueId = from.sportLeagueId;
    const [seasons, games] = await Promise.all([
      this.prisma.sportLeagueSeason.findMany({
        where: { sportLeagueId },
        select: { id: true, providerMappings: { where: { sportLeagueProviderMappingId: to.id }, select: { providerSeasonId: true } } },
        orderBy: { id: 'asc' },
      }),
      this.prisma.sportEventRoundMatchGame.findMany({
        where: {
          match: { sportEvent: { sportLeagueId } },
          movedToGameId: null,
          AND: [
            { providerMappings: { some: { sportLeagueProviderMappingId: from.id } } },
            { providerMappings: { none: { sportLeagueProviderMappingId: to.id } } },
          ],
        },
        select: {
          id: true,
          sportEventId: true,
          scheduledDate: true,
          providerMappings: { where: { sportLeagueProviderMappingId: from.id }, select: { externalId: true } },
          match: {
            select: {
              sportEvent: { select: { sportLeagueSeasonId: true, providerMappings: { where: { providerId: to.providerRowId }, select: { externalId: true } } } },
              sides: {
                orderBy: { sideNumber: 'asc' },
                select: { sportEventParticipant: { select: { participant: { select: { providerMappings: { where: { providerId: to.providerRowId, sportLeagueId, participantType: ParticipantType.TEAM }, select: { externalId: true } } } } } } },
              },
            },
          },
        },
        orderBy: { id: 'asc' },
      }),
    ]);
    const bySeason = new Map<string, RemapSeasonGames>(seasons.map((season) => [season.id, {
      sportLeagueSeasonId: season.id,
      providerSeasonIdAtTarget: season.providerMappings[0]?.providerSeasonId ?? null,
      games: [],
    }]));
    for (const game of games) {
      const teamIds = game.match.sides.map((side) => side.sportEventParticipant?.participant.providerMappings[0]?.externalId ?? null);
      const [first, second] = teamIds;
      const teamExternalIds = teamIds.length === 2 && typeof first === 'string' && typeof second === 'string' ? [first, second] as const : null;
      bySeason.get(game.match.sportEvent.sportLeagueSeasonId)?.games.push({
        sportEventRoundMatchGameId: game.id,
        sportEventId: game.sportEventId,
        currentExternalId: game.providerMappings[0].externalId,
        scheduledDate: game.scheduledDate,
        teamExternalIds,
        eventExternalIdAtTarget: game.match.sportEvent.providerMappings[0]?.externalId ?? null,
      });
    }
    return [...bySeason.values()].filter((season) => season.games.length > 0);
  }

  async findEventsUnmappedAt(from: RemapProviderMapping, to: RemapProviderMapping): Promise<RemapUnmappedEvent[]> {
    const rows = await this.prisma.sportEventProviderMapping.findMany({
      where: { sportLeagueProviderMappingId: from.id, sportEvent: { providerMappings: { none: { providerId: to.providerRowId } } } },
      select: { sportEventId: true, externalId: true, sportEvent: { select: { id: true, name: true } } },
      orderBy: { sportEventId: 'asc' },
    });
    const names = await eventNamesOf(this.prisma, rows.map((row) => row.sportEvent));
    return rows.map((row) => ({ sportEventId: row.sportEventId, ...eventNameIn(names, row.sportEventId), currentExternalId: row.externalId }));
  }

  async findPlayersToRemap(from: RemapProviderMapping, to: RemapProviderMapping): Promise<RemapPlayers> {
    const sportLeagueId = from.sportLeagueId;
    const league = await this.prisma.sportLeague.findUniqueOrThrow({
      where: { id: sportLeagueId },
      select: { currentSeason: { select: { id: true, providerMappings: { where: { sportLeagueProviderMappingId: to.id }, select: { providerSeasonId: true } } } } },
    });
    const currentSeasonId = league.currentSeason?.id ?? null;
    const [players, mappedAtTarget] = await Promise.all([
      this.prisma.participantProviderMapping.findMany({
        where: { sportLeagueId, providerId: from.providerRowId, participantType: ParticipantType.INDIVIDUAL, participant: { providerMappings: { none: { providerId: to.providerRowId, sportLeagueId, participantType: ParticipantType.INDIVIDUAL } } } },
        select: {
          externalId: true,
          participant: {
            select: {
              id: true,
              name: true,
              rosterRows: {
                where: { sportLeagueSeasonId: currentSeasonId ?? undefined },
                take: currentSeasonId === null ? 0 : 1,
                select: { seasonTeam: { select: { team: { select: { providerMappings: { where: { providerId: to.providerRowId, sportLeagueId, participantType: ParticipantType.TEAM }, select: { externalId: true } } } } } } },
              },
              sportEventParticipants: {
                where: { sportEvent: { slots: { some: { seasonSlot: { contestSlots: { some: { contest: { status: { in: [...ACTIVE_LEAGUE_CONTEST_STATUSES] } } } } } } } } },
                take: 1,
                select: { id: true },
              },
            },
          },
        },
        orderBy: { participantId: 'asc' },
      }),
      this.prisma.participantProviderMapping.findMany({
        where: { sportLeagueId, providerId: to.providerRowId, participantType: ParticipantType.INDIVIDUAL },
        select: { externalId: true },
      }),
    ]);
    return {
      providerSeasonIdAtTarget: league.currentSeason?.providerMappings[0]?.providerSeasonId ?? null,
      players: players.map((row) => ({
        participantId: row.participant.id,
        name: row.participant.name,
        currentExternalId: row.externalId,
        teamExternalIdAtTarget: row.participant.rosterRows[0]?.seasonTeam.team.providerMappings[0]?.externalId ?? null,
        inOpenContest: row.participant.sportEventParticipants.length > 0,
      })),
      externalIdsMappedAtTarget: mappedAtTarget.map((row) => row.externalId),
    };
  }

  async writePlayerMappings(to: RemapProviderMapping, players: ReadonlyArray<{ participantId: string; externalId: string }>): Promise<void> {
    await this.prisma.participantProviderMapping.createMany({
      data: players.map((player) => ({ participantId: player.participantId, externalId: player.externalId, providerId: to.providerRowId, sportLeagueId: to.sportLeagueId, participantType: ParticipantType.INDIVIDUAL })),
      skipDuplicates: true,
    });
  }

  async findConfirmedSlotGamesToRemap(from: RemapProviderMapping, to: RemapProviderMapping): Promise<RemapConfirmedSlotGame[]> {
    const sportLeagueId = from.sportLeagueId;
    const [confirmed, confirmedAtTarget] = await Promise.all([
      this.prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.findMany({
        where: { sportLeagueId, sportLeagueProviderMappingId: from.id },
        select: { sportLeagueSeasonCompetitionSlotId: true, externalId: true },
        orderBy: [{ sportLeagueSeasonCompetitionSlotId: 'asc' }, { externalId: 'asc' }],
      }),
      this.prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.findMany({
        where: { sportLeagueId, sportLeagueProviderMappingId: to.id },
        select: { externalId: true },
      }),
    ]);
    const sameProvider = from.providerRowId === to.providerRowId;
    const games = sameProvider || confirmed.length === 0 ? [] : await this.prisma.sportEventRoundMatchGameProviderMapping.findMany({
      where: { sportLeagueProviderMappingId: from.id, externalId: { in: confirmed.map((row) => row.externalId) } },
      select: { externalId: true, game: { select: { providerMappings: { where: { sportLeagueProviderMappingId: to.id }, select: { externalId: true } } } } },
    });
    const idThere = new Map(games.map((row) => [row.externalId, row.game.providerMappings[0]?.externalId ?? null]));
    const alreadyThere = new Set(confirmedAtTarget.map((row) => row.externalId));
    return confirmed
      .map((row) => ({
        seasonSlotId: row.sportLeagueSeasonCompetitionSlotId,
        currentExternalId: row.externalId,
        externalIdAtTarget: sameProvider ? row.externalId : idThere.get(row.externalId) ?? null,
      }))
      .filter((game) => game.externalIdAtTarget === null || !alreadyThere.has(game.externalIdAtTarget));
  }

  async writeConfirmedSlotGames(to: RemapProviderMapping, games: ReadonlyArray<{ seasonSlotId: string; externalId: string }>): Promise<void> {
    await this.prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.createMany({
      data: games.map((game) => ({ sportLeagueId: to.sportLeagueId, sportLeagueSeasonCompetitionSlotId: game.seasonSlotId, sportLeagueProviderMappingId: to.id, externalId: game.externalId })),
      skipDuplicates: true,
    });
  }

  async writeGameMappings(to: RemapProviderMapping, write: RemapGameMappingWrite): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.sportEventRoundMatchGameProviderMapping.createMany({
        data: write.games.map((game) => ({ sportEventRoundMatchGameId: game.sportEventRoundMatchGameId, sportLeagueId: to.sportLeagueId, sportLeagueProviderMappingId: to.id, externalId: game.externalId })),
        skipDuplicates: true,
      }),
      this.prisma.sportEventProviderMapping.createMany({
        data: write.events.map((event) => ({ sportEventId: event.sportEventId, providerId: to.providerRowId, sportLeagueProviderMappingId: to.id, externalId: event.externalId })),
        skipDuplicates: true,
      }),
    ]);
  }
}
