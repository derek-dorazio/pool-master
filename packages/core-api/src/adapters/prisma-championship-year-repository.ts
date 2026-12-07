/**
 * Prisma adapter for the ChampionshipYearRepository port (#2666): the global championship years
 * and what the hourly year check reads to settle them.
 */

import type { PrismaClient } from '@prisma/client';
import type { ChampionshipYearRepository, ChampionshipYearUnfinishedContest } from '@poolmaster/shared/db';
import { ChampionshipYearStatus, type ChampionshipYearSeasonSlots, ContestStatus, SeasonSlotStatus } from '@poolmaster/shared/domain';
import { neverOpeningDraft } from './never-opening-draft';

/** A Season with no counted slot: nothing to play, so nothing to date. */
const NO_SLOTS = { _count: { _all: 0, endsAt: 0 }, _max: { endsAt: null } } as const;

export class PrismaChampionshipYearRepository implements ChampionshipYearRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findOpenYears(): Promise<number[]> {
    const rows = await this.prisma.championshipYear.findMany({
      where: { status: ChampionshipYearStatus.OPEN },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => row.id);
  }

  async readSettleSeasons(year: number): Promise<Array<ChampionshipYearSeasonSlots & { sportLeagueId: string }>> {
    // Real slots only: a test slot is last season's, for manual testing. A cancelled slot is never
    // played, so it neither needs a date nor sets one.
    const [seasons, slots] = await Promise.all([
      this.prisma.sportLeagueSeason.findMany({
        where: { championshipYear: year },
        select: { id: true, sportLeagueId: true, sportLeague: { select: { selectedProviderMapping: { select: { providerLeague: { select: { statCorrectionHours: true } } } } } } },
      }),
      this.prisma.sportLeagueSeasonCompetitionSlot.groupBy({
        by: ['sportLeagueSeasonId'],
        where: { season: { championshipYear: year }, isTestData: false, status: { not: SeasonSlotStatus.CANCELLED } },
        _count: { _all: true, endsAt: true },
        _max: { endsAt: true },
        orderBy: { sportLeagueSeasonId: 'asc' },
      }),
    ]);
    const slotsBySeason = new Map(slots.map((row) => [row.sportLeagueSeasonId, row]));
    return seasons.map((season) => {
      const grouped = slotsBySeason.get(season.id) ?? NO_SLOTS;
      return {
        sportLeagueId: season.sportLeagueId,
        slotCount: grouped._count._all,
        datedSlotCount: grouped._count.endsAt,
        latestEndsAt: grouped._max.endsAt,
        statCorrectionHours: season.sportLeague.selectedProviderMapping?.providerLeague.statCorrectionHours ?? 0,
      };
    });
  }

  async findUnfinishedContests(year: number, now: Date): Promise<ChampionshipYearUnfinishedContest[]> {
    // The leagues first: the never-opening rule is read per league (`neverOpeningDraft`), so the
    // second read leaves out each league's drafts that can never open in one statement.
    const leagues = await this.prisma.contest.groupBy({
      by: ['leagueId'],
      where: { championshipYear: year, status: { not: ContestStatus.COMPLETED } },
      orderBy: { leagueId: 'asc' },
    });
    if (leagues.length === 0) return [];
    const rows = await this.prisma.contest.findMany({
      where: {
        championshipYear: year,
        status: { not: ContestStatus.COMPLETED },
        NOT: { OR: leagues.map(({ leagueId }) => ({ leagueId, ...neverOpeningDraft(now, leagueId) })) },
      },
      select: { id: true, leagueId: true, sportLeagueSeason: { select: { sportLeagueId: true } } },
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => ({ id: row.id, leagueId: row.leagueId, sportLeagueId: row.sportLeagueSeason.sportLeagueId }));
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
