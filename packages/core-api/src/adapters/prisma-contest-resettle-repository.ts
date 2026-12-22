/**
 * Prisma adapter for a root admin's Re-settle of a Season slot (18.B): the contests it reaches in
 * a fixed number of statements however many there are, counted the same way for its consequence
 * (#3300), and each contest's re-settle recorded on it with its follow-up jobs.
 */

import type { Prisma } from '@prisma/client';
import type { ContestResettleRepository, ResettleCandidate, ResettleCandidateFilter, SeasonSlotOfSeason, SlotCandidateCounts, SlotCandidatesAsked } from '@poolmaster/shared/db';
import { ContestStatus, type BackgroundJobRequest, type SlotResettleConsequence } from '@poolmaster/shared/domain';
import { insertBackgroundJobs } from './prisma-background-job-repository';
import { updateContest } from './prisma-contest-repository';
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

/** Slots counted by one filter. */
interface CandidateGroup {
  slots: readonly SeasonSlotOfSeason[];
  filter: Prisma.ContestWhereInput;
}

/** A contest whose league closed the championship year of the slot's Season: the one split every count of candidates uses. */
function yearClosedOfSlotWhere(slot: SeasonSlotOfSeason): Prisma.ContestWhereInput {
  return { league: { closedYears: { some: closedYearOfSeasonWhere(slot.sportLeagueSeasonId) } } };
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
    const filter = only === undefined ? EVERY_STARTED_CONTEST : oneTypeStatusWhere(only);
    // The contests by the batch count's one split; the leagues they are in by the same where.
    const [counts, resettlesLeagues, standsYearClosedLeagues] = await Promise.all([
      this.countCandidateLinks([{ slots: [slot], filter }]),
      this.prisma.league.count({ where: { contests: { some: { AND: [resettleCandidatesWhere(slot, filter), { NOT: yearClosedOfSlotWhere(slot) }] } } } }),
      this.prisma.league.count({ where: { contests: { some: { AND: [resettleCandidatesWhere(slot, filter), yearClosedOfSlotWhere(slot)] } } } }),
    ]);
    const count = counts.get(slot.seasonSlotId) ?? { resettles: 0, standsYearClosed: 0 };
    return { resettles: { contests: count.resettles, leagues: resettlesLeagues }, standsYearClosed: { contests: count.standsYearClosed, leagues: standsYearClosedLeagues } };
  }

  async countCandidatesOfSlots(asked: SlotCandidatesAsked): Promise<ReadonlyMap<string, SlotCandidateCounts>> {
    return this.countCandidateLinks([{ slots: asked.everyStarted, filter: EVERY_STARTED_CONTEST }, { slots: asked.narrowed, filter: oneTypeStatusWhere(asked.only) }]);
  }

  /**
   * The one count of Re-settle candidates: each slot's contest links counted in the database,
   * grouped by slot, apart for a closed championship year, for each group of slots by its own
   * filter. Two grouped counts for each group asked (at most two groups), however many slots and
   * contests; none for a group with no slots.
   */
  private async countCandidateLinks(groups: readonly [CandidateGroup, CandidateGroup?]): Promise<ReadonlyMap<string, SlotCandidateCounts>> {
    const [first, second] = groups;
    const asked = groups.flatMap((group) => group?.slots ?? []);
    const counts = new Map<string, SlotCandidateCounts>(asked.map((slot) => [slot.seasonSlotId, { resettles: 0, standsYearClosed: 0 }]));
    const [firstOpen, firstClosed, secondOpen, secondClosed] = await Promise.all([
      this.countLinksBySlot(first, false),
      this.countLinksBySlot(first, true),
      this.countLinksBySlot(second, false),
      this.countLinksBySlot(second, true),
    ]);
    for (const [bySlot, yearClosed] of [[firstOpen, false], [firstClosed, true], [secondOpen, false], [secondClosed, true]] as const) {
      for (const [seasonSlotId, contests] of bySlot) {
        const count = counts.get(seasonSlotId);
        if (count === undefined) continue;
        if (yearClosed) count.standsYearClosed += contests;
        else count.resettles += contests;
      }
    }
    return counts;
  }

  /** How many of the group's candidates cover each of its slots, those whose league closed the slot's year or the rest: one grouped count, none for no slots. */
  private async countLinksBySlot(group: CandidateGroup | undefined, yearClosed: boolean): Promise<ReadonlyMap<string, number>> {
    if (group === undefined || group.slots.length === 0) return new Map();
    const rows = await this.prisma.contestSeasonSlot.groupBy({
      by: ['sportLeagueSeasonCompetitionSlotId'],
      where: {
        OR: group.slots.map((slot) => ({
          sportLeagueSeasonId: slot.sportLeagueSeasonId,
          sportLeagueSeasonCompetitionSlotId: slot.seasonSlotId,
          contest: { AND: [group.filter, yearClosed ? yearClosedOfSlotWhere(slot) : { NOT: yearClosedOfSlotWhere(slot) }] },
        })),
      },
      _count: { _all: true },
    });
    return new Map(rows.map((row) => [row.sportLeagueSeasonCompetitionSlotId, row._count._all] as const));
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
