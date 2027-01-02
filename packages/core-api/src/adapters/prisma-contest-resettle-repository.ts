/**
 * Prisma adapter for a root admin's Re-settle of a Season slot (18.B): the contests it reaches in
 * a fixed number of statements however many there are, counted the same way for its consequence
 * (#3300).
 */

import type { Prisma } from '@prisma/client';
import type { ContestResettleRepository, ResettleCandidate, ResettleCandidateFilter, SeasonSlotOfSeason } from '@poolmaster/shared/db';
import { ContestStatus, type SlotResettleConsequence } from '@poolmaster/shared/domain';
import type { ContestClient } from '../composition/model-owners';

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

/** The narrowed case: only the contests of the named types in the named status. */
function typesInStatusWhere(only: ResettleCandidateFilter): Prisma.ContestWhereInput {
  return { contestType: { in: [...only.contestTypes] }, status: only.status };
}

export class PrismaContestResettleRepository implements ContestResettleRepository {
  constructor(private readonly prisma: ContestClient) {}

  async findCandidates(slot: SeasonSlotOfSeason, only?: ResettleCandidateFilter): Promise<ResettleCandidate[]> {
    const contests = await this.prisma.contest.findMany({
      where: resettleCandidatesWhere(slot, only === undefined ? EVERY_STARTED_CONTEST : typesInStatusWhere(only)),
      select: {
        id: true,
        name: true,
        leagueId: true,
        seasonSlots: { where: { sportLeagueSeasonCompetitionSlotId: slot.seasonSlotId }, select: { settledResultsRevision: true } },
      },
      orderBy: { id: 'asc' },
    });
    return contests.map(({ id, name, leagueId, seasonSlots }) => ({ contestId: id, contestName: name, leagueId, settledResultsRevision: seasonSlots.at(0)?.settledResultsRevision ?? null }));
  }

  async countCandidates(slot: SeasonSlotOfSeason, only?: ResettleCandidateFilter): Promise<SlotResettleConsequence['resettles']> {
    // One row per league holding one of them, with how many it holds.
    const byLeague = await this.prisma.contest.groupBy({
      by: ['leagueId'],
      where: resettleCandidatesWhere(slot, only === undefined ? EVERY_STARTED_CONTEST : typesInStatusWhere(only)),
      _count: { _all: true },
    });
    return { contests: byLeague.reduce((sum, league) => sum + league._count._all, 0), leagues: byLeague.length };
  }
}
