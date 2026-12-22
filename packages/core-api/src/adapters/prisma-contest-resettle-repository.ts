/**
 * Prisma adapter for a root admin's Re-settle of a Season slot (18.B): the contests it reaches in
 * a fixed number of statements however many there are, counted the same way for its consequence
 * (#3300), and each contest's re-settle recorded on it with its follow-up jobs.
 */

import type { Prisma } from '@prisma/client';
import type { ContestResettleRepository, ResettleCandidate, ResettleCandidateFilter, SeasonSlotOfSeason, SlotCandidateCounts, SlotCandidatesAsked } from '@poolmaster/shared/db';
import { ContestStatus, type BackgroundJobRequest, type SlotResettleConsequence } from '@poolmaster/shared/domain';
import { insertBackgroundJobs } from './prisma-background-job-repository';
import { contestReachOf, updateContest } from './prisma-contest-repository';
import type { RepositoryClient } from '../core/repository-client';

/**
 * The contests a Re-settle of the slot reaches: those covering it that match `contests`, which each
 * method forks on its own filter (every one past DRAFT, or one type in one status). The one filter the Re-settle's job lists them by and a root admin's
 * consequence counts them by (#3300).
 */
function resettleCandidatesWhere(slot: SeasonSlotOfSeason, contests: Prisma.ContestWhereInput): Prisma.ContestWhereInput {
  return {
    ...contests,
    seasonSlots: { some: { sportLeagueSeasonId: slot.sportLeagueSeasonId, sportLeagueSeasonCompetitionSlotId: slot.seasonSlotId } },
  };
}

/** The every-started case: every contest past DRAFT, which never settled. */
const EVERY_STARTED_CONTEST: Prisma.ContestWhereInput = { status: { not: ContestStatus.DRAFT } };

/** The one-type-status case: only the contests of the named type in the named status. */
function oneTypeStatusWhere(only: ResettleCandidateFilter): Prisma.ContestWhereInput {
  return { contestType: only.contestType, status: only.status };
}

/**
 * A league's close of the championship year of the slot's Season (#2021): every contest covering
 * the slot counts toward that year (its year is its Season's, by the contest's Season foreign key),
 * so a league that closed it has its contests' results stand. Shared by the job's list and the count.
 */
function closedYearOfSeasonWhere(sportLeagueSeasonId: string): Prisma.LeagueChampionshipYearWhereInput {
  return { year: { seasons: { some: { id: sportLeagueSeasonId } } } };
}

export class PrismaContestResettleRepository implements ContestResettleRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async findCandidates(seasonSlotId: string, only?: ResettleCandidateFilter): Promise<ResettleCandidate[]> {
    // The slot's Season first, so the contests' slot rows are found by their (Season, slot) index.
    const slot = await this.prisma.sportLeagueSeasonCompetitionSlot.findUnique({ where: { id: seasonSlotId }, select: { sportLeagueSeasonId: true } });
    if (slot === null) return [];
    const contests = await this.prisma.contest.findMany({
      where: resettleCandidatesWhere(
        { seasonSlotId, sportLeagueSeasonId: slot.sportLeagueSeasonId },
        only === undefined ? EVERY_STARTED_CONTEST : oneTypeStatusWhere(only),
      ),
      select: { id: true, name: true, contestType: true, championshipYear: true, resettledAt: true, league: { select: { id: true, name: true } } },
      orderBy: { id: 'asc' },
    });
    // The leagues among them that closed the Season's year, in one read.
    const closed = contests.length === 0 ? [] : await this.prisma.leagueChampionshipYear.findMany({
      where: { leagueId: { in: [...new Set(contests.map((contest) => contest.league.id))] }, ...closedYearOfSeasonWhere(slot.sportLeagueSeasonId) },
      select: { leagueId: true },
    });
    const closedLeagueIds = new Set(closed.map((row) => row.leagueId));
    return contests.map((contest) => ({
      contestId: contest.id,
      contestName: contest.name,
      contestType: contest.contestType,
      leagueId: contest.league.id,
      leagueName: contest.league.name,
      championshipYear: contest.championshipYear,
      yearClosed: closedLeagueIds.has(contest.league.id),
      resettledAt: contest.resettledAt,
    }));
  }

  async countCandidates(slot: SeasonSlotOfSeason, only?: ResettleCandidateFilter): Promise<Pick<SlotResettleConsequence, 'resettles' | 'standsYearClosed'>> {
    const candidates = resettleCandidatesWhere(slot, only === undefined ? EVERY_STARTED_CONTEST : oneTypeStatusWhere(only));
    const yearClosed: Prisma.ContestWhereInput = { league: { closedYears: { some: closedYearOfSeasonWhere(slot.sportLeagueSeasonId) } } };
    const [resettles, standsYearClosed] = await Promise.all([
      contestReachOf(this.prisma, { AND: [candidates, { NOT: yearClosed }] }),
      contestReachOf(this.prisma, { AND: [candidates, yearClosed] }),
    ]);
    return { resettles, standsYearClosed };
  }

  async countCandidatesOfSlots(asked: SlotCandidatesAsked): Promise<ReadonlyMap<string, SlotCandidateCounts>> {
    const slots = [...asked.everyStarted, ...asked.narrowed];
    if (slots.length === 0) return new Map();
    const slotIds = slots.map((slot) => slot.seasonSlotId);
    const select = { id: true, leagueId: true, seasonSlots: { where: { sportLeagueSeasonCompetitionSlotId: { in: slotIds } }, select: { sportLeagueSeasonCompetitionSlotId: true, sportLeagueSeasonId: true } } } as const;
    // The contests of each kind of slot by its own filter: every one past DRAFT, or only the narrowed type in its status.
    const [everyStarted, narrowed] = await Promise.all([
      asked.everyStarted.length === 0 ? [] : this.prisma.contest.findMany({ where: { OR: asked.everyStarted.map((slot) => resettleCandidatesWhere(slot, EVERY_STARTED_CONTEST)) }, select }),
      asked.narrowed.length === 0 ? [] : this.prisma.contest.findMany({ where: { OR: asked.narrowed.map((slot) => resettleCandidatesWhere(slot, oneTypeStatusWhere(asked.only))) }, select }),
    ]);
    // The leagues among them that closed a Season's year, in one read: which Seasons each league closed.
    const leagueIds = [...new Set([...everyStarted, ...narrowed].map((contest) => contest.leagueId))];
    const seasonIds = [...new Set(slots.map((slot) => slot.sportLeagueSeasonId))];
    const closed = leagueIds.length === 0 ? [] : await this.prisma.leagueChampionshipYear.findMany({
      where: { leagueId: { in: leagueIds }, OR: seasonIds.map(closedYearOfSeasonWhere) },
      select: { leagueId: true, year: { select: { seasons: { where: { id: { in: seasonIds } }, select: { id: true } } } } },
    });
    const closedSeasonsOf = new Map<string, Set<string>>();
    for (const row of closed) {
      const seasons = closedSeasonsOf.get(row.leagueId) ?? new Set<string>();
      for (const season of row.year.seasons) seasons.add(season.id);
      closedSeasonsOf.set(row.leagueId, seasons);
    }
    const counts = new Map<string, SlotCandidateCounts>(slots.map((slot) => [slot.seasonSlotId, { resettles: 0, standsYearClosed: 0 }]));
    // Each contest counts for the slots of its own kind it covers: one filter's contest says nothing of another's slots.
    const tally = (contests: typeof everyStarted, ofKind: readonly SeasonSlotOfSeason[]) => {
      const kindIds = new Set(ofKind.map((slot) => slot.seasonSlotId));
      for (const contest of contests) {
        for (const link of contest.seasonSlots) {
          const count = counts.get(link.sportLeagueSeasonCompetitionSlotId);
          if (count === undefined || !kindIds.has(link.sportLeagueSeasonCompetitionSlotId)) continue;
          if (closedSeasonsOf.get(contest.leagueId)?.has(link.sportLeagueSeasonId) === true) count.standsYearClosed += 1;
          else count.resettles += 1;
        }
      }
    };
    tally(everyStarted, asked.everyStarted);
    tally(narrowed, asked.narrowed);
    return counts;
  }

  async findResettledAt(contestId: string): Promise<Date | null> {
    const row = await this.prisma.contest.findUnique({ where: { id: contestId }, select: { resettledAt: true } });
    return row?.resettledAt ?? null;
  }

  async markResettled(contestId: string, resettledAt: Date, jobs: readonly BackgroundJobRequest[]): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await updateContest(tx, contestId, { resettledAt });
      await insertBackgroundJobs(tx, jobs);
    });
  }
}
