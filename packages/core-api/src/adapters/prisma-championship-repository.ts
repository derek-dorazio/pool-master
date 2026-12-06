/**
 * Prisma adapter for the ChampionshipRepository port (#863).
 */

import type { PrismaClient } from '@prisma/client';
import type { ChampionshipRepository, FinalContest, FinalContestFilter, TrophyContest } from '@poolmaster/shared/db';
import { compareCoveredSlots, contestCountsInCup, ContestStatus, type ContestSquadFinish, type SettledContestSquadFinish, ACTIVE_LEAGUE_CONTEST_STATUSES } from '@poolmaster/shared/domain';
import { SLOT_PLACE_SELECT, slotPlaceOf } from './slot-place-select';
import { eventNameIn, eventNamesOf } from './event-names';

/** A slot definition with what puts it in play order. */
const TROPHY_DEFINITION_SELECT = { id: true, key: true, name: true, slotKind: true, weekNumber: true, awardsTrophy: true, ...SLOT_PLACE_SELECT } as const;

const FINISH_SELECT = {
  leagueId: true,
  championshipYear: true,
  squadId: true,
  contestId: true,
  place: true,
  tiedCount: true,
  rankedEntryCount: true,
  // The contest's settled time is the finish's (#2022): it is not copied onto the row.
  contest: { select: { settledAt: true } },
} as const;

/** Finishes in the order their contests settled, then by contest. */
const SETTLED_ORDER = [{ contest: { settledAt: 'asc' } }, { contestId: 'asc' }] as const;

/** A finish row as read; its contest settled when it was written, so a contest with no settled time is a broken row. */
function settledFinishOf({ contest, ...finish }: ContestSquadFinish & { contest: { settledAt: Date | null } }): SettledContestSquadFinish {
  if (contest.settledAt === null) throw new Error(`Contest ${finish.contestId} has squad finishes but no settled time.`);
  return { ...finish, settledAt: contest.settledAt };
}

export class PrismaChampionshipRepository implements ChampionshipRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async insertContestFinishes(finishes: readonly ContestSquadFinish[]): Promise<number> {
    if (finishes.length === 0) {
      return 0;
    }
    // Settlement can run twice for one contest (an event re-sent as final): the first write stands.
    const result = await this.prisma.contestSquadFinish.createMany({ data: [...finishes], skipDuplicates: true });
    return result.count;
  }

  async replaceContestFinishes(contestId: string, finishes: readonly ContestSquadFinish[]): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      await tx.contestSquadFinish.deleteMany({ where: { contestId } });
      if (finishes.length === 0) return 0;
      const result = await tx.contestSquadFinish.createMany({ data: [...finishes] });
      return result.count;
    });
  }

  async findCupContestIds(leagueId: string, championshipYear: number | null): Promise<Set<string>> {
    // A contest is a cup contest when one of the league's cups on its Season counts it (#2036):
    // `contestCountsInCup` over the cup's definition, the one counting rule.
    const rows = await this.prisma.contest.findMany({
      where: { leagueId, ...(championshipYear === null ? {} : { championshipYear }), sportLeagueSeason: { cups: { some: { leagueId } } } },
      select: {
        id: true,
        contestType: true,
        configuration: { select: { template: { select: { countsInCups: true } } } },
        seasonSlots: { select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } } },
        sportLeagueSeason: {
          select: {
            cups: {
              where: { leagueId },
              select: {
                cupDefinition: {
                  select: {
                    coverage: true,
                    slots: { select: { sportLeagueCompetitionSlotId: true } },
                    contestTypes: { select: { contestType: true } },
                  },
                },
              },
            },
          },
        },
      },
    });
    return new Set(rows.filter((row) => {
      const contest = {
        contestType: row.contestType,
        countsInCups: row.configuration?.template.countsInCups ?? false,
        slotDefinitionIds: row.seasonSlots.map((covered) => covered.seasonSlot.sportLeagueCompetitionSlotId),
      };
      return row.sportLeagueSeason.cups.some(({ cupDefinition }) => contestCountsInCup(contest, {
        coverage: cupDefinition.coverage,
        slotDefinitionIds: cupDefinition.slots.map((slot) => slot.sportLeagueCompetitionSlotId),
        contestTypes: cupDefinition.contestTypes.map((type) => type.contestType),
      }));
    }).map((row) => row.id));
  }

  async findByLeague(leagueId: string): Promise<SettledContestSquadFinish[]> {
    const rows = await this.prisma.contestSquadFinish.findMany({ where: { leagueId }, orderBy: [...SETTLED_ORDER], select: FINISH_SELECT });
    return rows.map(settledFinishOf);
  }

  async findByLeagueYear(leagueId: string, championshipYear: number, settledSince?: Date): Promise<SettledContestSquadFinish[]> {
    const rows = await this.prisma.contestSquadFinish.findMany({
      where: { leagueId, championshipYear, ...(settledSince === undefined ? {} : { contest: { settledAt: { gte: settledSince } } }) },
      orderBy: [...SETTLED_ORDER],
      select: FINISH_SELECT,
    });
    return rows.map(settledFinishOf);
  }

  async findSquadPlaces(leagueId: string, squadId: string): Promise<number[]> {
    const rows = await this.prisma.contestSquadFinish.findMany({ where: { squadId, leagueId }, select: { place: true } });
    return rows.map((row) => row.place);
  }

  async hasCountedFinish(leagueId: string, year: number): Promise<boolean> {
    const row = await this.prisma.contestSquadFinish.findFirst({
      where: { leagueId, championshipYear: year },
      select: { contestId: true },
    });
    return row !== null;
  }

  async countUnfinishedContestsByYear(leagueId: string): Promise<ReadonlyMap<number, number>> {
    const rows = await this.prisma.contest.groupBy({
      by: ['championshipYear'],
      where: {
        leagueId,
        status: { in: [...ACTIVE_LEAGUE_CONTEST_STATUSES] },
      },
      _count: { _all: true },
      orderBy: { championshipYear: 'asc' },
    });
    return new Map(rows.map((row) => [row.championshipYear, row._count._all]));
  }

  async findFinalContests(leagueId: string, filter: FinalContestFilter): Promise<FinalContest[]> {
    const rows = await this.prisma.contest.findMany({
      where: {
        leagueId,
        status: ContestStatus.COMPLETED,
        ...('championshipYear' in filter ? { championshipYear: filter.championshipYear, ...finishedSinceWhere(filter.finishedSince) } : { id: { in: [...filter.contestIds] } }),
      },
      select: {
        id: true,
        name: true,
        contestType: true,
        endsAt: true,
        championshipYear: true,
        // A contest's Season names its sports league (#2014).
        sportLeagueSeason: { select: { sportLeague: { select: { name: true } } } },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      contestType: row.contestType,
      sportLeagueName: row.sportLeagueSeason.sportLeague.name,
      completedAt: row.endsAt,
      championshipYear: row.championshipYear,
    }));
  }

  async countContestEntries(contestIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
    const rows = await this.prisma.contestEntry.groupBy({
      by: ['contestId'],
      where: { contestId: { in: [...contestIds] } },
      _count: { _all: true },
    });
    return new Map(rows.map((row) => [row.contestId, row._count._all]));
  }

  async findEnteredContestIds(squadId: string, contestIds: readonly string[]): Promise<string[]> {
    const rows = await this.prisma.contestEntry.findMany({
      where: { squadId, contestId: { in: [...contestIds] } },
      distinct: ['contestId'],
      select: { contestId: true },
    });
    return rows.map((row) => row.contestId);
  }

  async findTrophyContests(leagueId: string): Promise<TrophyContest[]> {
    const rows = await this.prisma.contest.findMany({
      // A contest with no template gives no trophy.
      where: { leagueId, status: ContestStatus.COMPLETED, configuration: { isNot: null } },
      select: {
        id: true,
        contestType: true,
        endsAt: true,
        configuration: { select: { template: { select: { id: true, name: true, coverageMode: true } } } },
        sportLeagueSeason: { select: { id: true, name: true, championshipYear: true, sportLeagueId: true, sportLeague: { select: { name: true } } } },
        seasonSlots: {
          select: {
            seasonSlot: {
              select: {
                definition: { select: TROPHY_DEFINITION_SELECT },
                eventSlot: { select: { sportEvent: { select: { id: true, name: true } } } },
              },
            },
          },
        },
      },
    });
    // Each Season's previous one in its sport league: the next lower championship year.
    const seasons = rows.length === 0 ? [] : await this.prisma.sportLeagueSeason.findMany({
      where: { sportLeagueId: { in: [...new Set(rows.map((row) => row.sportLeagueSeason.sportLeagueId))] } },
      select: { id: true, sportLeagueId: true, championshipYear: true },
      orderBy: { championshipYear: 'asc' },
    });
    const previousSeason = new Map<string, string>();
    const lastSeasonOf = new Map<string, string>();
    for (const season of seasons) {
      const last = lastSeasonOf.get(season.sportLeagueId);
      if (last !== undefined) previousSeason.set(season.id, last);
      lastSeasonOf.set(season.sportLeagueId, season.id);
    }
    const names = await eventNamesOf(this.prisma, rows.flatMap((row) => row.seasonSlots.flatMap(({ seasonSlot }) => (seasonSlot.eventSlot ? [seasonSlot.eventSlot.sportEvent] : []))));
    return rows.flatMap((row): TrophyContest[] => {
      const template = row.configuration?.template;
      if (template === undefined) return [];
      const definitions = [...new Map(row.seasonSlots.map(({ seasonSlot }) => [seasonSlot.definition.id, seasonSlot.definition])).values()]
        .map((definition) => ({ ...definition, ...slotPlaceOf(definition) }))
        .sort(compareCoveredSlots);
      const events = [...new Map(row.seasonSlots.flatMap(({ seasonSlot }) => (seasonSlot.eventSlot ? [seasonSlot.eventSlot.sportEvent] : []))
        .map((event) => [event.id, event])).values()];
      // poolmaster-allow-position: the contest's one event, named only when it covers exactly one.
      const onlyEvent = events.length === 1 ? events.at(0) : undefined;
      const season = row.sportLeagueSeason;
      return [{
        id: row.id,
        templateId: template.id,
        templateName: template.name,
        coverageMode: template.coverageMode,
        contestType: row.contestType,
        slotDefinitions: definitions.map((definition) => ({ id: definition.id, name: definition.name, awardsTrophy: definition.awardsTrophy })),
        event: onlyEvent === undefined ? null : eventNameIn(names, onlyEvent.id),
        sportLeagueId: season.sportLeagueId,
        sportLeagueName: season.sportLeague.name,
        season: { id: season.id, name: season.name, championshipYear: season.championshipYear },
        previousSeasonId: previousSeason.get(season.id) ?? null,
        completedAt: row.endsAt,
      }];
    });
  }
}

/**
 * Went final at or after `since`: its end, or for a contest with no end the time it settled, as the
 * history list dates a contest.
 */
function finishedSinceWhere(since: Date | undefined) {
  return since === undefined ? {} : {
    OR: [{ endsAt: { gte: since } }, { endsAt: null, settledAt: { gte: since } }],
  };
}
