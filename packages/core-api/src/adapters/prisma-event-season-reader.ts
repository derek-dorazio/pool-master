/**
 * Prisma adapter for EventSeasonReader (#3993): what an event asks of its Season, its league and its
 * Season slots, read from the sport catalog's own tables by the event's or the row's id.
 */

import type { EventFeedSeason, EventSeasonReader, EventSeating, LeagueKindSync, SeasonEventMappings, SeasonGameMappings, SeasonSeedGroupKey, SeasonSlotSeatTeam, SeedGroupNames } from '@poolmaster/shared/db';
import { type CompetitionFormat, playInSeedOf, previousSeasonIds, type ProviderCode, ProviderSyncKind, seatsHoldingRelease } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import { memoizedReadGroups, ReadMemoKey } from '../core/request-read-memo';
import { PLAY_IN_LINK_SELECT, playInLinksOf, toPlayInLink } from './prisma-bracket-seat-repository';
import { dayOnlySlotsDueInBand } from './prisma-season-slot-started';
import { gameIdMappingsAt, inSyncKindOrder, kindMappingOf, kindSyncSelect, ourKeysGameMappingsOf, ourKeysMappingsOf, PROVIDER_LEAGUE_WITH_PROVIDER_SELECT, SYNC_MAPPINGS_WITH_PROVIDER_SELECT, syncRowsOfKind, syncsKindFrom, toProviderLeagueWithProvider } from './prisma-sync-provider';

export class PrismaEventSeasonReader implements EventSeasonReader {
  constructor(private readonly prisma: ClientFor<'sportCatalog'>) {}

  async findSyncs(sportLeagueIds: readonly string[]): Promise<ReadonlyMap<string, readonly LeagueKindSync[]>> {
    if (sportLeagueIds.length === 0) return new Map();
    return memoizedReadGroups(this.prisma, ReadMemoKey.sportLeagueEventSyncs, [...new Set(sportLeagueIds)], async (missing) => {
      const rows = await this.prisma.sportLeagueSyncProvider.findMany({
        relationLoadStrategy: 'join',
        where: { sportLeagueId: { in: [...missing] } },
        select: {
          sportLeagueId: true,
          syncKind: true,
          sportLeagueProviderMapping: { select: { providerLeague: { select: { statCorrectionHours: true, provider: { select: { code: true, name: true, syncStart: true, namesOurKeys: true } } } } } },
        },
      });
      return new Map(missing.map((id) => [id, inSyncKindOrder(rows.filter((row) => row.sportLeagueId === id)).map(({ syncKind, sportLeagueProviderMapping: { providerLeague: { statCorrectionHours, provider } } }) => ({
        syncKind, providerCode: provider.code, providerName: provider.name, syncStart: provider.syncStart, namesOurKeys: provider.namesOurKeys, statCorrectionHours,
      }))] as const));
    });
  }

  findDaySlotsDue(now: Date): Promise<string[]> {
    return dayOnlySlotsDueInBand(this.prisma, now);
  }

  async findSeatTeams(sportEventIds: readonly string[]): Promise<SeasonSlotSeatTeam[]> {
    if (sportEventIds.length === 0) return [];
    const seats = await this.prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findMany({
      relationLoadStrategy: 'join',
      where: { seasonSlot: { eventSlot: { sportEventId: { in: [...sportEventIds] } } } },
      select: { id: true, seed: true, matchNumber: true, seasonTeam: { select: { participantId: true } }, sportLeagueSeasonCompetitionSlotId: true },
    });
    const unlined = seats.filter((seat) => seat.seed === null && seat.seasonTeam !== null);
    const links = await playInLinksOf(this.prisma, unlined.map((seat) => seat.sportLeagueSeasonCompetitionSlotId));
    const lineSeats = seats.map((seat) => ({ seatId: seat.id, seed: seat.seed }));
    return seats.map((seat) => ({
      seasonSlotId: seat.sportLeagueSeasonCompetitionSlotId,
      participantId: seat.seasonTeam?.participantId ?? null,
      seed: seat.seasonTeam === null ? null : playInSeedOf({ slotId: seat.sportLeagueSeasonCompetitionSlotId, seed: seat.seed, matchNumber: seat.matchNumber }, lineSeats, links),
    }));
  }

  async findPreviousSlotIds({ sportLeagueId, sportLeagueSeasonId, slotDefinitionIds }: { sportLeagueId: string; sportLeagueSeasonId: string; slotDefinitionIds: readonly string[] }): Promise<string[]> {
    if (slotDefinitionIds.length === 0) return [];
    const seasons = await this.prisma.sportLeagueSeason.findMany({ where: { sportLeagueId }, select: { id: true, sportLeagueId: true, championshipYear: true } });
    const previousSeasonId = previousSeasonIds(seasons).get(sportLeagueSeasonId);
    if (previousSeasonId === undefined) return [];
    const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { sportLeagueId, sportLeagueSeasonId: previousSeasonId, sportLeagueCompetitionSlotId: { in: [...new Set(slotDefinitionIds)] } },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    return slots.map((slot) => slot.id);
  }

  async findEventMappings(sportLeagueSeasonIds: readonly string[]): Promise<ReadonlyMap<string, SeasonEventMappings>> {
    if (sportLeagueSeasonIds.length === 0) return new Map();
    const seasons = await this.prisma.sportLeagueSeason.findMany({
      where: { id: { in: [...new Set(sportLeagueSeasonIds)] } },
      select: { id: true, sportLeague: { select: { syncProviders: SYNC_MAPPINGS_WITH_PROVIDER_SELECT } } },
    });
    return new Map(seasons.map(({ id, sportLeague: { syncProviders } }) => {
      const events = kindMappingOf(syncRowsOfKind(syncProviders, ProviderSyncKind.EVENTS));
      return [id, {
        events: events === null ? null : { sportLeagueProviderMappingId: events.id, providerRowId: events.providerLeague.provider.id, providerCode: events.providerLeague.provider.code },
        ourKeys: ourKeysMappingsOf(syncProviders),
      }] as const;
    }));
  }

  async findFeedSeason(sportEventId: string, providerCode: ProviderCode, kind: ProviderSyncKind): Promise<EventFeedSeason | null> {
    const ofEvent = { sportEvents: { some: { id: sportEventId } } };
    // The mapping the league's sync of `kind` reads, when it is this provider's (#2338, #3288), never an id held on the event.
    const season = await this.prisma.sportLeagueSeason.findFirst({
      // One statement (#3502): an override's read asks it, through Sync now's check, on every look.
      relationLoadStrategy: 'join',
      where: { ...ofEvent, sportLeague: syncsKindFrom(kind, { providerLeague: { provider: { code: providerCode } } }) },
      select: {
        sportLeague: { select: { timeZone: true, syncProviders: kindSyncSelect(kind, {
          id: true,
          // The provider league and its provider ride on this read (#3383): the event's reads work for them.
          providerLeague: { select: PROVIDER_LEAGUE_WITH_PROVIDER_SELECT },
          seasonMappings: { where: { season: ofEvent }, select: { providerSeasonId: true } },
        }) } },
        slots: {
          where: { eventSlot: { sportEventId } },
          select: {
            id: true, sportLeagueCompetitionSlotId: true, windowStartsAt: true, windowEndsAt: true,
            definition: { select: { weekNumber: true } },
            seasonCompetition: { select: { firstGameAt: true, competition: { select: { id: true, eventGrouping: true } } } },
          },
          orderBy: { id: 'asc' },
        },
      },
    });
    const mapping = season === null ? null : kindMappingOf(season.sportLeague.syncProviders);
    if (season === null || mapping === null) return null;
    return {
      sportLeagueProviderMappingId: mapping.id,
      providerLeague: toProviderLeagueWithProvider(mapping.providerLeague),
      // A Season has one provider id per league mapping (the mappings' season and provider key).
      providerSeasonId: mapping.seasonMappings.at(0)?.providerSeasonId ?? null,
      timeZone: season.sportLeague.timeZone,
      slots: season.slots.map(({ id, sportLeagueCompetitionSlotId, windowStartsAt, windowEndsAt, definition, seasonCompetition: { firstGameAt, competition } }) => ({
        id,
        slotDefinitionId: sportLeagueCompetitionSlotId,
        weekNumber: definition.weekNumber,
        window: windowStartsAt === null || windowEndsAt === null ? null : { startsAt: windowStartsAt, endsAt: windowEndsAt },
        competition: { ...competition, firstGameAt },
      })),
    };
  }

  async findConfirmedGameIds(seasonSlotIds: readonly string[], providerCode: ProviderCode): Promise<ReadonlyMap<string, readonly string[]>> {
    const bySlot = new Map<string, string[]>();
    if (seasonSlotIds.length === 0) return bySlot;
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.findMany({
      where: { sportLeagueSeasonCompetitionSlotId: { in: [...new Set(seasonSlotIds)] }, sportLeagueProviderMapping: { providerLeague: { provider: { code: providerCode } } } },
      select: { sportLeagueSeasonCompetitionSlotId: true, externalId: true },
      orderBy: { externalId: 'asc' },
    });
    for (const row of rows) bySlot.set(row.sportLeagueSeasonCompetitionSlotId, [...(bySlot.get(row.sportLeagueSeasonCompetitionSlotId) ?? []), row.externalId]);
    return bySlot;
  }

  async findPlacedGames(sportEventId: string, providerCode: ProviderCode): Promise<ReadonlyArray<{ seasonSlotId: string; providerGameId: string }>> {
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.findMany({
      // Only the games confirmed through the mapping the event's league reads its field from (#3288),
      // when it is this provider's, reached through the event's Season as `findFeedSeason` reaches it,
      // never another mapping of the provider: a Season slate's events hold no provider id (#2338, #2766).
      where: { seasonSlot: { eventSlot: { sportEventId } }, sportLeagueProviderMapping: { providerLeague: { provider: { code: providerCode } }, syncKinds: { some: { syncKind: ProviderSyncKind.FIELD, sportLeague: { seasons: { some: { sportEvents: { some: { id: sportEventId } } } } } } } } },
      select: { sportLeagueSeasonCompetitionSlotId: true, externalId: true },
      orderBy: { externalId: 'asc' },
    });
    return rows.map((row) => ({ seasonSlotId: row.sportLeagueSeasonCompetitionSlotId, providerGameId: row.externalId }));
  }

  async findSeating(sportEventId: string): Promise<EventSeating> {
    const onEvent = { seasonSlot: { eventSlot: { sportEventId } } };
    // The Season seats on the event's slots (#2182): a postseason has a few dozen at most.
    const seats = await this.prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findMany({
      where: onEvent,
      select: { id: true, sportLeagueSeasonCompetitionSlotId: true, seedGroupId: true, seed: true, matchNumber: true, startingSideNumber: true, seasonTeamId: true },
    });
    if (seats.length === 0) return { emptySeatCount: null, unnamedSeedGroups: [] };
    const eventSlot = { some: { eventSlot: { sportEventId } } };
    const [links, unnamedSeedGroups] = await Promise.all([
      // A seat a ready play-in fills waits for it rather than holding release (10h.2f.2).
      this.prisma.sportLeagueSeasonCompetitionPlayInLink.findMany({ where: onEvent, select: PLAY_IN_LINK_SELECT }),
      // The groups that take a name each Season and have none in the event's (10h.2f).
      this.prisma.sportLeagueCompetitionSeedGroup.findMany({
        where: { namedPerSeason: true, competition: { slots: { some: { seasonSlots: eventSlot } } }, seasonNames: { none: { seasonCompetition: { slots: eventSlot } } } },
        orderBy: { orderIndex: 'asc' },
        select: { name: true },
      }),
    ]);
    return {
      emptySeatCount: seatsHoldingRelease(
        seats.map((seat) => ({ seatId: seat.id, slotId: seat.sportLeagueSeasonCompetitionSlotId, seedGroupId: seat.seedGroupId, seed: seat.seed, matchNumber: seat.matchNumber, startingSideNumber: seat.startingSideNumber, participantId: seat.seasonTeamId })),
        links.map(toPlayInLink),
      ),
      unnamedSeedGroups: unnamedSeedGroups.map((group) => group.name),
    };
  }

  async scoresFormat(sportLeagueId: string, format: CompetitionFormat): Promise<boolean> {
    return (await this.prisma.sportLeagueProviderMappingScoredFormat.count({
      where: { format, sportLeagueProviderMapping: { syncKinds: { some: { sportLeagueId, syncKind: ProviderSyncKind.SCORES } } } },
    })) > 0;
  }

  async findSeedGroups(asked: readonly SeasonSeedGroupKey[]): Promise<ReadonlyMap<string, SeedGroupNames>> {
    if (asked.length === 0) return new Map();
    // Remembered by the group and the Season competition together, since the name is that Season's.
    const pairs = new Map(asked.map((pair) => [`${pair.seedGroupId}:${pair.sportLeagueSeasonCompetitionId}`, pair]));
    const known = await memoizedReadGroups(this.prisma, ReadMemoKey.seedGroupNames, [...pairs.keys()], async (missing) => {
      const wanted = missing.flatMap((key) => pairs.get(key) ?? []);
      const groups = new Map((await this.prisma.sportLeagueCompetitionSeedGroup.findMany({
        relationLoadStrategy: 'join',
        where: { id: { in: [...new Set(wanted.map((pair) => pair.seedGroupId))] } },
        select: {
          id: true, code: true, name: true,
          seasonNames: { where: { sportLeagueSeasonCompetitionId: { in: [...new Set(wanted.map((pair) => pair.sportLeagueSeasonCompetitionId))] } }, select: { sportLeagueSeasonCompetitionId: true, name: true } },
        },
      })).map((group) => [group.id, group] as const));
      return new Map(missing.flatMap((key) => {
        const pair = pairs.get(key);
        const group = pair === undefined ? undefined : groups.get(pair.seedGroupId);
        if (pair === undefined || group === undefined) return [];
        const seasonName = group.seasonNames.find((each) => each.sportLeagueSeasonCompetitionId === pair.sportLeagueSeasonCompetitionId)?.name ?? null;
        return [[key, { code: group.code, name: group.name, seasonName }] as const];
      }));
    });
    const answered = new Map<string, SeedGroupNames>();
    for (const [key, { seedGroupId, sportLeagueSeasonCompetitionId }] of pairs) {
      const group = known.get(key);
      if (group === undefined) continue;
      const seasonNames = new Map(answered.get(seedGroupId)?.seasonNames);
      if (group.seasonName !== null) seasonNames.set(sportLeagueSeasonCompetitionId, group.seasonName);
      answered.set(seedGroupId, { code: group.code, name: group.name, seasonNames });
    }
    return answered;
  }

  async findGameMappings(sportLeagueId: string, providerCode: ProviderCode | null): Promise<SeasonGameMappings> {
    const league = await this.prisma.sportLeague.findUnique({
      relationLoadStrategy: 'join',
      where: { id: sportLeagueId },
      select: {
        syncProviders: SYNC_MAPPINGS_WITH_PROVIDER_SELECT,
        sportLeagueProviderMappings: { where: providerCode === null ? { id: { in: [] } } : gameIdMappingsAt(providerCode), select: { id: true }, orderBy: { id: 'asc' } },
      },
    });
    if (league === null) return { atProvider: [], ourKeys: [] };
    return { atProvider: league.sportLeagueProviderMappings.map((mapping) => mapping.id), ourKeys: ourKeysGameMappingsOf(league.syncProviders) };
  }
}
