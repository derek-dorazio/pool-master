/**
 * Prisma adapter for the ChampionshipYearRepository port (#2666): the global championship years
 * and what the hourly year check reads to settle them.
 */

import type { PrismaClient } from '@prisma/client';
import type { ChampionshipYearRepository, ChampionshipYearRow, ChampionshipYearUnfinishedContest, LeagueChampionshipYearKey } from '@poolmaster/shared/db';
import { ChampionshipYearStatus, type ChampionshipYearSeasonSlots, ContestStatus, SeasonSlotStatus } from '@poolmaster/shared/domain';
import { neverOpeningDraft } from './never-opening-draft';

/** A Season with no counted slot: nothing to play, so nothing to date. */
const NO_SLOTS = { _count: { _all: 0, endsAt: 0 }, _max: { endsAt: null } } as const;

export class PrismaChampionshipYearRepository implements ChampionshipYearRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findAll(): Promise<ChampionshipYearRow[]> {
    const rows = await this.prisma.championshipYear.findMany({ select: { id: true, status: true, settledAt: true }, orderBy: { id: 'desc' } });
    return rows.map((row) => ({ year: row.id, status: row.status, settledAt: row.settledAt }));
  }

  async findOpenYears(): Promise<number[]> {
    const rows = await this.prisma.championshipYear.findMany({
      where: { status: ChampionshipYearStatus.OPEN },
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
        select: { id: true, championshipYear: true, sportLeagueId: true, sportLeague: { select: { selectedProviderMapping: { select: { providerLeague: { select: { statCorrectionHours: true } } } } } } },
      }),
      this.prisma.sportLeagueSeasonCompetitionSlot.groupBy({
        by: ['sportLeagueSeasonId'],
        where: { season: { championshipYear: { in: [...years] } }, isTestData: false, status: { not: SeasonSlotStatus.CANCELLED } },
        _count: { _all: true, endsAt: true },
        _max: { endsAt: true },
        orderBy: { sportLeagueSeasonId: 'asc' },
      }),
    ]);
    const slotsBySeason = new Map(slots.map((row) => [row.sportLeagueSeasonId, row]));
    for (const season of seasons) {
      const grouped = slotsBySeason.get(season.id) ?? NO_SLOTS;
      const rows = byYear.get(season.championshipYear) ?? [];
      rows.push({
        sportLeagueId: season.sportLeagueId,
        slotCount: grouped._count._all,
        datedSlotCount: grouped._count.endsAt,
        latestEndsAt: grouped._max.endsAt,
        statCorrectionHours: season.sportLeague.selectedProviderMapping?.providerLeague.statCorrectionHours ?? 0,
      });
      byYear.set(season.championshipYear, rows);
    }
    return byYear;
  }

  async findClosedYearsWithoutStandings(): Promise<LeagueChampionshipYearKey[]> {
    // A league with no squad closes with no standings and has none to store.
    return this.prisma.leagueChampionshipYear.findMany({
      where: { standings: { none: {} }, league: { squads: { some: {} } } },
      select: { leagueId: true, championshipYear: true },
      orderBy: [{ championshipYear: 'asc' }, { leagueId: 'asc' }],
    });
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

  async settle(year: number, settledAt: Date): Promise<boolean> {
    const { count } = await this.prisma.championshipYear.updateMany({
      where: { id: year, status: ChampionshipYearStatus.OPEN },
      data: { status: ChampionshipYearStatus.SETTLED, settledAt },
    });
    return count === 1;
  }
}
