/** Prisma adapter for ChampionshipSeasonReader (#3998): the Seasons and their slots as a championship year, a cup and a trophy ask about them. */

import type { Prisma } from '@prisma/client';
import type { ChampionshipSeasonReader, ContestTypeDefinitionReader, CupSeason, CupSeasonSlot, OpenYearSlotsAsked, PlacedTrophySlotDefinition, SeasonIdentity, SettleSeasonSlots } from '@poolmaster/shared/db';
import { closingDayOf, FROZEN_CHAMPIONSHIP_YEAR_STATUSES, NOT_OVER_SEASON_SLOT_STATUSES, previousSeasonIds, ProviderSyncKind, seasonSlotDueAt, seasonSlotEndsBy, SeasonSlotStatus, statedDayOf, type UnfinishedYearSlot } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import { memoizedReadMany, ReadMemoKey } from '../core/request-read-memo';
import { neverOpeningDraft } from './never-opening-draft';
import { kindMappingOf, kindSyncSelect } from './prisma-sync-provider';
import { SLOT_END_SELECT, slotEndsByOf } from './season-slot-select';
import { SLOT_PLACE_SELECT, slotPlaceOf } from './slot-place-select';

/**
 * The Season slots the calendar names as holding a league's championship year open: still to play
 * (neither finished nor called off), in the given Seasons, and either synced or a test slot one of
 * the league's counted contests covers. The year close itself reads the Season phases' status
 * (#2158), which these slots move.
 */
function unfinishedYearSlotsWhere({ leagueId, sportLeagueSeasonIds, closedYears }: OpenYearSlotsAsked, now: Date, typeDefinitions: ContestTypeDefinitionReader) {
  const counted = { leagueId, championshipYear: { notIn: [...closedYears] }, NOT: neverOpeningDraft(now, leagueId, typeDefinitions) };
  return {
    status: { in: [...NOT_OVER_SEASON_SLOT_STATUSES] },
    season: { id: { in: [...sportLeagueSeasonIds] } },
    OR: [{ isTestData: false }, { contestSlots: { some: { contest: counted } } }],
  } satisfies Prisma.SportLeagueSeasonCompetitionSlotWhereInput;
}

/** A Season with a slot still to play: whose it is, and where in its play the last of them is. */
interface SeasonEnd {
  seasonCompetitionId: string;
  /** Its sport league's, which a day-only start or end is read in. */
  timeZone: string;
  place: Pick<UnfinishedYearSlot, 'championshipYear' | 'sportLeagueId' | 'sportLeagueName' | 'phase' | 'competitionOrderIndex' | 'slotKind' | 'weekNumber'>;
}

/** A Season or a slot of one, in a championship year that takes no change any more. */
const OF_FROZEN_YEAR = { year: { status: { in: [...FROZEN_CHAMPIONSHIP_YEAR_STATUSES] } } } satisfies Prisma.SportLeagueSeasonWhereInput;

export class PrismaChampionshipSeasonReader implements ChampionshipSeasonReader {
  constructor(private readonly prisma: ClientFor<'sportCatalog'>, private readonly typeDefinitions: ContestTypeDefinitionReader) {}

  async findIdentities(sportLeagueSeasonIds: readonly string[]): Promise<ReadonlyMap<string, SeasonIdentity>> {
    if (sportLeagueSeasonIds.length === 0) return new Map();
    // Once per request: a page's trophy contests and its cups each name the same Seasons (#4198).
    const rows = await memoizedReadMany(this.prisma, ReadMemoKey.seasonIdentity, [...new Set(sportLeagueSeasonIds)], (missing) => this.prisma.sportLeagueSeason.findMany({
      where: { id: { in: [...missing] } },
      select: { id: true, name: true, championshipYear: true, sportLeagueId: true, sportLeague: { select: { name: true } } },
    }));
    return new Map(rows.map(({ sportLeague, ...row }) => [row.id, { ...row, sportLeagueName: sportLeague.name }] as const));
  }

  async findSportLeagueIds(sportLeagueSeasonIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (sportLeagueSeasonIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueSeason.findMany({ where: { id: { in: [...new Set(sportLeagueSeasonIds)] } }, select: { id: true, sportLeagueId: true } });
    return new Map(rows.map((row) => [row.id, row.sportLeagueId] as const));
  }

  async findPreviousIds(sportLeagueSeasonIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (sportLeagueSeasonIds.length === 0) return new Map();
    // Every Season of their sports leagues, since the one before is the next lower year there is.
    return previousSeasonIds(await this.prisma.sportLeagueSeason.findMany({
      where: { sportLeague: { seasons: { some: { id: { in: [...new Set(sportLeagueSeasonIds)] } } } } },
      select: { id: true, sportLeagueId: true, championshipYear: true },
    }));
  }

  async findSlotDefinitionIds(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (seasonSlotIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { id: { in: [...new Set(seasonSlotIds)] } },
      select: { id: true, sportLeagueCompetitionSlotId: true },
    });
    return new Map(rows.map((row) => [row.id, row.sportLeagueCompetitionSlotId] as const));
  }

  async findTrophyDefinitions(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, PlacedTrophySlotDefinition>> {
    if (seasonSlotIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { id: { in: [...new Set(seasonSlotIds)] } },
      select: { id: true, definition: { select: { id: true, key: true, name: true, slotKind: true, weekNumber: true, awardsTrophy: true, ...SLOT_PLACE_SELECT } } },
    });
    return new Map(rows.map(({ id, definition: { competition, ...definition } }) => {
      const { phase, competitionOrderIndex } = slotPlaceOf({ competition });
      return [id, { ...definition, phase, competitionOrderIndex }] as const;
    }));
  }

  async findSettleSlots(championshipYears: readonly number[]): Promise<SettleSeasonSlots[]> {
    if (championshipYears.length === 0) return [];
    // Real slots only: a test slot is last season's, for manual testing. A cancelled slot is never
    // played, so it neither needs a date nor sets one.
    const [seasons, slots] = await Promise.all([
      this.prisma.sportLeagueSeason.findMany({
        where: { championshipYear: { in: [...championshipYears] } },
        select: { id: true, championshipYear: true, sportLeagueId: true, sportLeague: { select: { timeZone: true, syncProviders: kindSyncSelect(ProviderSyncKind.SCORES, { providerLeagueId: true }) } } },
      }),
      this.prisma.sportLeagueSeasonCompetitionSlot.groupBy({
        // By precision too: a day-only end is read as the end of its last day in the league's zone (#3570).
        by: ['sportLeagueSeasonId', 'endsAtPrecision'],
        where: { season: { championshipYear: { in: [...championshipYears] } }, isTestData: false, status: { not: SeasonSlotStatus.CANCELLED } },
        _count: { _all: true, endsAt: true },
        _max: { endsAt: true },
        orderBy: [{ sportLeagueSeasonId: 'asc' }, { endsAtPrecision: 'asc' }],
      }),
    ]);
    const slotsBySeason = new Map<string, typeof slots>();
    for (const row of slots) slotsBySeason.set(row.sportLeagueSeasonId, [...(slotsBySeason.get(row.sportLeagueSeasonId) ?? []), row]);
    return seasons.map((season) => {
      const grouped = slotsBySeason.get(season.id) ?? [];
      const ends = grouped.flatMap((row) => {
        const endsBy = seasonSlotEndsBy({ endsAt: row._max.endsAt, endsAtPrecision: row.endsAtPrecision }, season.sportLeague.timeZone);
        return endsBy === null ? [] : [endsBy.getTime()];
      });
      return {
        sportLeagueSeasonId: season.id,
        championshipYear: season.championshipYear,
        sportLeagueId: season.sportLeagueId,
        slotCount: grouped.reduce((sum, row) => sum + row._count._all, 0),
        datedSlotCount: grouped.reduce((sum, row) => sum + row._count.endsAt, 0),
        latestEndsAt: ends.length === 0 ? null : new Date(Math.max(...ends)),
        scoresProviderLeagueId: kindMappingOf(season.sportLeague.syncProviders)?.providerLeagueId ?? null,
      };
    });
  }

  async findLastUnfinishedSlots(asked: OpenYearSlotsAsked, now: Date): Promise<UnfinishedYearSlot[]> {
    if (asked.sportLeagueSeasonIds.length === 0) return [];
    // Only the slots that can be a Season's last still to play: a Season has dozens before them.
    const unfinished = unfinishedYearSlotsWhere(asked, now, this.typeDefinitions);
    const ends = await this.seasonEnds(unfinished);
    if (ends.size === 0) return [];
    const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { ...unfinished, AND: { OR: [...ends.values()].map(({ seasonCompetitionId, place: { slotKind, weekNumber } }) => ({ sportLeagueSeasonCompetitionId: seasonCompetitionId, definition: { slotKind, weekNumber } })) } },
      select: { id: true, sportLeagueSeasonId: true, startsAt: true, startsAtPrecision: true, endsAt: true, endsAtPrecision: true, isTestData: true, label: true, definition: { select: { key: true, name: true } } },
    });
    return slots.flatMap(({ sportLeagueSeasonId, definition, ...slot }) => {
      const end = ends.get(sportLeagueSeasonId);
      if (end === undefined) return [];
      return [{
        ...end.place,
        id: slot.id,
        key: definition.key,
        name: definition.name,
        startsAt: seasonSlotDueAt(slot, end.timeZone),
        endsAt: seasonSlotEndsBy(slot, end.timeZone),
        lastDay: closingDayOf(slot),
        isTestData: slot.isTestData,
        label: slot.label,
      }];
    });
  }

  /**
   * Of each Season with one of the slots, by its id: its sport league, its year, and the place its
   * last one has in play, by phase, competition, kind of slot and week. Both enums are declared in
   * play order. The slots that share the place (tournaments, a test slot beside its synced one)
   * are put in order by `compareInPlayOrder`.
   */
  private async seasonEnds(unfinished: Prisma.SportLeagueSeasonCompetitionSlotWhereInput): Promise<ReadonlyMap<string, SeasonEnd>> {
    const seasons = await this.prisma.sportLeagueSeason.findMany({
      // Joined, so the database stops at one slot a Season: loaded apart, every slot would be read
      // and all but one dropped.
      relationLoadStrategy: 'join',
      where: { slots: { some: unfinished } },
      select: {
        id: true,
        championshipYear: true,
        sportLeague: { select: { id: true, name: true, timeZone: true } },
        slots: {
          where: unfinished,
          orderBy: [
            { seasonCompetition: { competition: { phase: { phase: 'desc' } } } },
            { seasonCompetition: { competition: { orderIndex: 'desc' } } },
            { definition: { slotKind: 'desc' } },
            { definition: { weekNumber: { sort: 'desc', nulls: 'last' } } },
          ],
          take: 1,
          select: {
            sportLeagueSeasonCompetitionId: true,
            seasonCompetition: { select: { competition: { select: { orderIndex: true, phase: { select: { phase: true } } } } } },
            definition: { select: { slotKind: true, weekNumber: true } },
          },
        },
      },
    });
    return new Map(seasons.flatMap(({ id, championshipYear, sportLeague, slots }) => slots.map((last) => [id, {
      seasonCompetitionId: last.sportLeagueSeasonCompetitionId,
      timeZone: sportLeague.timeZone,
      place: {
        championshipYear,
        sportLeagueId: sportLeague.id,
        sportLeagueName: sportLeague.name,
        phase: last.seasonCompetition.competition.phase.phase,
        competitionOrderIndex: last.seasonCompetition.competition.orderIndex,
        slotKind: last.definition.slotKind,
        weekNumber: last.definition.weekNumber,
      },
    }] as const)));
  }

  async findCurrentYears(): Promise<number[]> {
    const rows = await this.prisma.sportLeagueSeason.findMany({
      where: { currentOf: { isActive: true } },
      select: { championshipYear: true },
      distinct: ['championshipYear'],
      orderBy: { championshipYear: 'asc' },
    });
    return rows.map((row) => row.championshipYear);
  }

  async findCupSeasons(sportLeagueSeasonIds: readonly string[]): Promise<CupSeason[]> {
    if (sportLeagueSeasonIds.length === 0) return [];
    const rows = await this.prisma.sportLeagueSeason.findMany({
      where: { id: { in: [...new Set(sportLeagueSeasonIds)] } },
      select: {
        id: true,
        scheduleState: true,
        slots: {
          where: { isTestData: false },
          select: { id: true, sportLeagueCompetitionSlotId: true, status: true, ...SLOT_END_SELECT, windowEndsAt: true },
        },
      },
    });
    return rows.map((season) => ({
      sportLeagueSeasonId: season.id,
      scheduleState: season.scheduleState,
      slots: season.slots.map((row): CupSeasonSlot => ({
        id: row.id,
        slotDefinitionId: row.sportLeagueCompetitionSlotId,
        status: row.status,
        endsAt: slotEndsByOf(row) ?? row.windowEndsAt,
        lastDay: statedDayOf(row.endsAt, row.endsAtPrecision),
      })),
    }));
  }

  async findFrozen({ seasonSlotIds, sportLeagueSeasonIds }: { seasonSlotIds: readonly string[]; sportLeagueSeasonIds: readonly string[] }): Promise<{ seasonSlotIds: ReadonlySet<string>; sportLeagueSeasonIds: ReadonlySet<string> }> {
    const [slots, seasons] = await Promise.all([
      seasonSlotIds.length === 0 ? [] : this.prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { id: { in: [...seasonSlotIds] }, season: OF_FROZEN_YEAR }, select: { id: true } }),
      sportLeagueSeasonIds.length === 0 ? [] : this.prisma.sportLeagueSeason.findMany({ where: { id: { in: [...sportLeagueSeasonIds] }, ...OF_FROZEN_YEAR }, select: { id: true } }),
    ]);
    return { seasonSlotIds: new Set(slots.map((slot) => slot.id)), sportLeagueSeasonIds: new Set(seasons.map((season) => season.id)) };
  }
}
