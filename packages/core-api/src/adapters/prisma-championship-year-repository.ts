/**
 * Prisma adapter for the ChampionshipYearRepository port (#2666): the global championship years
 * and what the hourly year check reads to settle them.
 */

import type { Prisma } from '@prisma/client';
import type { ChampionshipYearPlace, ChampionshipYearPlaces, ChampionshipYearRepository, ChampionshipYearRow, ChampionshipYearUnfinishedContest, FrozenChampionshipYearPlaces } from '@poolmaster/shared/db';
import {
  CHAMPIONSHIP_YEAR_INITIAL_STATUS,
  ChampionshipYearStatus,
  isChampionshipYearFrozen,
  type ChampionshipYearSeasonSlots,
  type ChampionshipYearStatusMove,
  ContestStatus,
  SeasonSlotStatus,
} from '@poolmaster/shared/domain';
import { neverOpeningDraft } from './never-opening-draft';
import type { RepositoryClient, RepositoryTransactionClient } from '../core/repository-client';
import { ProviderSyncKind, seasonSlotEndsBy } from '@poolmaster/shared/domain';
import { kindMappingOf, kindSyncSelect } from './prisma-sync-provider';

/** The year check's first move (#4017): an OPEN year's leagues begin to close it. */
const START_CLOSING: ChampionshipYearStatusMove<typeof ChampionshipYearStatus.CLOSING> = { from: [ChampionshipYearStatus.OPEN], to: ChampionshipYearStatus.CLOSING };

/** The year check's last move: a year every league has closed is settled. */
const SETTLE: ChampionshipYearStatusMove<typeof ChampionshipYearStatus.SETTLED> = { from: [ChampionshipYearStatus.CLOSING], to: ChampionshipYearStatus.SETTLED };

/** A Season's championship year's status. */
const YEAR_STATUS = { year: { select: { status: true } } } as const;

/**
 * Creates the championship year's row, OPEN, unless it has one (#2666, #3160): the season
 * repository calls it with the first Season that names the year, in the same transaction. This
 * file is the one writer of `ChampionshipYear` rows.
 */
export function ensureChampionshipYear(db: RepositoryClient | RepositoryTransactionClient, year: number): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.championshipYear.createMany({ data: [{ id: year, status: CHAMPIONSHIP_YEAR_INITIAL_STATUS }], skipDuplicates: true });
}

export class PrismaChampionshipYearRepository implements ChampionshipYearRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async findAll(): Promise<ChampionshipYearRow[]> {
    const rows = await this.prisma.championshipYear.findMany({ select: { id: true, status: true, settledAt: true }, orderBy: { id: 'desc' } });
    return rows.map((row) => ({ year: row.id, status: row.status, settledAt: row.settledAt }));
  }

  async isFrozen(place: ChampionshipYearPlace): Promise<boolean> {
    const status = await this.statusOf(place);
    return status !== undefined && isChampionshipYearFrozen(status);
  }

  /**
   * The status of the place's championship year, through its Season; undefined for a place that is
   * gone. One joined statement, as every admin write and feed step of an event asks it.
   */
  private async statusOf(place: ChampionshipYearPlace): Promise<ChampionshipYearStatus | undefined> {
    if ('sportEventId' in place) {
      return (await this.prisma.sportEvent.findUnique({ relationLoadStrategy: 'join', where: { id: place.sportEventId }, select: { sportLeagueSeason: { select: YEAR_STATUS } } }))?.sportLeagueSeason.year.status;
    }
    if ('seasonSlotId' in place) {
      return (await this.prisma.sportLeagueSeasonCompetitionSlot.findUnique({ relationLoadStrategy: 'join', where: { id: place.seasonSlotId }, select: { season: { select: YEAR_STATUS } } }))?.season.year.status;
    }
    return (await this.prisma.sportLeagueSeason.findUnique({ relationLoadStrategy: 'join', where: { id: place.sportLeagueSeasonId }, select: YEAR_STATUS }))?.year.status;
  }

  async findFrozenPlaces(places: ChampionshipYearPlaces): Promise<FrozenChampionshipYearPlaces> {
    const [events, slots, seasons] = await Promise.all([
      places.sportEventIds.length === 0 ? [] : this.prisma.sportEvent.findMany({ relationLoadStrategy: 'join', where: { id: { in: [...places.sportEventIds] } }, select: { id: true, sportLeagueSeason: { select: YEAR_STATUS } } }),
      places.seasonSlotIds.length === 0 ? [] : this.prisma.sportLeagueSeasonCompetitionSlot.findMany({ relationLoadStrategy: 'join', where: { id: { in: [...places.seasonSlotIds] } }, select: { id: true, season: { select: YEAR_STATUS } } }),
      places.sportLeagueSeasonIds.length === 0 ? [] : this.prisma.sportLeagueSeason.findMany({ relationLoadStrategy: 'join', where: { id: { in: [...places.sportLeagueSeasonIds] } }, select: { id: true, ...YEAR_STATUS } }),
    ]);
    return {
      sportEventIds: new Set(events.filter((event) => isChampionshipYearFrozen(event.sportLeagueSeason.year.status)).map((event) => event.id)),
      seasonSlotIds: new Set(slots.filter((slot) => isChampionshipYearFrozen(slot.season.year.status)).map((slot) => slot.id)),
      sportLeagueSeasonIds: new Set(seasons.filter((season) => isChampionshipYearFrozen(season.year.status)).map((season) => season.id)),
    };
  }

  async findUnsettledYears(): Promise<number[]> {
    const rows = await this.prisma.championshipYear.findMany({
      where: { status: { not: ChampionshipYearStatus.SETTLED } },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => row.id);
  }

  async readSettleSeasons(years: readonly number[]): Promise<Map<number, Array<ChampionshipYearSeasonSlots & { sportLeagueId: string }>>> {
    const byYear = new Map<number, Array<ChampionshipYearSeasonSlots & { sportLeagueId: string }>>();
    if (years.length === 0) return byYear;
    // Real slots only: a test slot is last season's, for manual testing. A cancelled slot is never
    // played, so it neither needs a date nor sets one.
    const [seasons, slots] = await Promise.all([
      this.prisma.sportLeagueSeason.findMany({
        where: { championshipYear: { in: [...years] } },
        select: { id: true, championshipYear: true, sportLeagueId: true, sportLeague: { select: { timeZone: true, syncProviders: kindSyncSelect(ProviderSyncKind.SCORES, { providerLeague: { select: { statCorrectionHours: true } } }) } } },
      }),
      this.prisma.sportLeagueSeasonCompetitionSlot.groupBy({
        // By precision too: a day-only end is read as the end of its last day in the league's zone (#3570).
        by: ['sportLeagueSeasonId', 'endsAtPrecision'],
        where: { season: { championshipYear: { in: [...years] } }, isTestData: false, status: { not: SeasonSlotStatus.CANCELLED } },
        _count: { _all: true, endsAt: true },
        _max: { endsAt: true },
        orderBy: [{ sportLeagueSeasonId: 'asc' }, { endsAtPrecision: 'asc' }],
      }),
    ]);
    const slotsBySeason = new Map<string, typeof slots>();
    for (const row of slots) slotsBySeason.set(row.sportLeagueSeasonId, [...(slotsBySeason.get(row.sportLeagueSeasonId) ?? []), row]);
    for (const season of seasons) {
      const grouped = slotsBySeason.get(season.id) ?? [];
      const ends = grouped.flatMap((row) => {
        const endsBy = seasonSlotEndsBy({ endsAt: row._max.endsAt, endsAtPrecision: row.endsAtPrecision }, season.sportLeague.timeZone);
        return endsBy === null ? [] : [endsBy.getTime()];
      });
      const rows = byYear.get(season.championshipYear) ?? [];
      rows.push({
        sportLeagueId: season.sportLeagueId,
        slotCount: grouped.reduce((sum, row) => sum + row._count._all, 0),
        datedSlotCount: grouped.reduce((sum, row) => sum + row._count.endsAt, 0),
        latestEndsAt: ends.length === 0 ? null : new Date(Math.max(...ends)),
        statCorrectionHours: kindMappingOf(season.sportLeague.syncProviders)?.providerLeague.statCorrectionHours ?? 0,
      });
      byYear.set(season.championshipYear, rows);
    }
    return byYear;
  }

  async findUnfinishedContests(years: readonly number[], now: Date): Promise<ChampionshipYearUnfinishedContest[]> {
    if (years.length === 0) return [];
    const unfinished = { championshipYear: { in: [...years] }, status: { not: ContestStatus.COMPLETED } };
    // The leagues first: the never-opening rule is read per league (`neverOpeningDraft`), so the
    // second read leaves out each league's drafts that can never open in one statement.
    const leagues = await this.prisma.contest.groupBy({ by: ['leagueId'], where: unfinished, orderBy: { leagueId: 'asc' } });
    if (leagues.length === 0) return [];
    const rows = await this.prisma.contest.findMany({
      where: { ...unfinished, NOT: { OR: leagues.map(({ leagueId }) => ({ leagueId, ...neverOpeningDraft(now, leagueId) })) } },
      select: { id: true, championshipYear: true, name: true, status: true, leagueId: true, league: { select: { name: true } }, sportLeagueSeason: { select: { sportLeagueId: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      championshipYear: row.championshipYear,
      name: row.name,
      status: row.status,
      leagueId: row.leagueId,
      leagueName: row.league.name,
      sportLeagueId: row.sportLeagueSeason.sportLeagueId,
    }));
  }

  async findLeaguesToClose(year: number): Promise<string[]> {
    // Asked once no counted contest of the year is unfinished: every league with one then has a
    // final contest, and a league with only drafts that never opened has none.
    const rows = await this.prisma.contest.groupBy({
      by: ['leagueId'],
      where: { championshipYear: year, status: ContestStatus.COMPLETED, league: { closedYears: { none: { championshipYear: year } } } },
      orderBy: { leagueId: 'asc' },
    });
    return rows.map((row) => row.leagueId);
  }

  async startClosing(year: number): Promise<boolean> {
    return this.moveStatus(year, START_CLOSING, {});
  }

  async settle(year: number, settledAt: Date): Promise<boolean> {
    return this.moveStatus(year, SETTLE, { settledAt });
  }

  /**
   * The one writer of `ChampionshipYear.status` (#3160): a declared move, while the year still has
   * a status the move starts from, with the columns that go with it. Answers whether it moved.
   */
  private async moveStatus(year: number, move: ChampionshipYearStatusMove, riders: { settledAt?: Date }): Promise<boolean> {
    const { count } = await this.prisma.championshipYear.updateMany({
      where: { id: year, status: { in: [...move.from] } },
      data: { status: move.to, ...riders },
    });
    return count === 1;
  }
}
