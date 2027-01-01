/** Prisma adapter for PlayerPickContestReader: the unfinished contests that pick players, on a sport league's Seasons, and the slots a settled one covers. */

import type { Prisma } from '@prisma/client';
import type { ContestTypeDefinitionReader, PlayerPickContestReader, UnfinishedPlayerPickContestRows } from '@poolmaster/shared/db';
import { ContestStatus, type ContestType, playerPickContestTypes, STRANDED_CLUTCH_CARDS_NAMED, UNFINISHED_CONTEST_STATUSES } from '@poolmaster/shared/domain';
import type { ContestClient } from '../composition/model-owners';

function unfinishedOn(playerPickTypes: readonly ContestType[], sportLeagueIds: readonly string[]) {
  return {
    status: { in: [...UNFINISHED_CONTEST_STATUSES] },
    contestType: { in: [...playerPickTypes] },
    sportLeagueSeason: { sportLeagueId: { in: [...sportLeagueIds] } },
  } satisfies Prisma.ContestWhereInput;
}

export class PrismaPlayerPickContestReader implements PlayerPickContestReader {
  private readonly playerPickTypes: readonly ContestType[];

  constructor(private readonly prisma: ContestClient, typeDefinitions: Pick<ContestTypeDefinitionReader, 'allDefinitions'>) {
    this.playerPickTypes = playerPickContestTypes(typeDefinitions.allDefinitions());
  }

  async findUnfinished(sportLeagueIds: readonly string[]): Promise<UnfinishedPlayerPickContestRows> {
    if (sportLeagueIds.length === 0) return { contests: [], total: 0 };
    const where = unfinishedOn(this.playerPickTypes, sportLeagueIds);
    const [contests, total] = await Promise.all([
      this.prisma.contest.findMany({ where, select: { id: true, name: true, sportLeagueSeasonId: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: STRANDED_CLUTCH_CARDS_NAMED }),
      this.prisma.contest.count({ where }),
    ]);
    return { contests, total };
  }

  async countUnfinishedBySeason(sportLeagueIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
    if (sportLeagueIds.length === 0) return new Map();
    const rows = await this.prisma.contest.groupBy({
      by: ['sportLeagueSeasonId'],
      where: unfinishedOn(this.playerPickTypes, sportLeagueIds),
      _count: { _all: true },
      orderBy: { sportLeagueSeasonId: 'asc' },
    });
    return new Map(rows.map((row) => [row.sportLeagueSeasonId, row._count._all]));
  }

  async findSettledSlotIds(seasonSlotIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (seasonSlotIds.length === 0) return new Set();
    const rows = await this.prisma.contestSeasonSlot.findMany({
      // Through the Season slot, whose key gives the Season its foreign key's index leads on.
      where: { seasonSlot: { id: { in: [...new Set(seasonSlotIds)] } }, contest: { contestType: { in: [...this.playerPickTypes] }, status: ContestStatus.COMPLETED } },
      select: { sportLeagueSeasonCompetitionSlotId: true },
      distinct: ['sportLeagueSeasonCompetitionSlotId'],
    });
    return new Set(rows.map((row) => row.sportLeagueSeasonCompetitionSlotId));
  }

  async findCompositesOnSlots(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
    const bySlot = new Map<string, Set<string>>();
    if (seasonSlotIds.length === 0) return bySlot;
    const rows = await this.prisma.contestSeasonSlot.findMany({
      where: {
        // Through the Season slot, whose key gives the Season its foreign key's index leads on.
        seasonSlot: { id: { in: [...new Set(seasonSlotIds)] } },
        contest: { status: { in: [...UNFINISHED_CONTEST_STATUSES] }, platformScoringProfileId: { not: null } },
      },
      select: { sportLeagueSeasonCompetitionSlotId: true, contest: { select: { platformScoringProfileId: true } } },
    });
    for (const { sportLeagueSeasonCompetitionSlotId, contest: { platformScoringProfileId } } of rows) {
      if (platformScoringProfileId === null) continue;
      bySlot.set(sportLeagueSeasonCompetitionSlotId, (bySlot.get(sportLeagueSeasonCompetitionSlotId) ?? new Set<string>()).add(platformScoringProfileId));
    }
    return bySlot;
  }

  async findCompositeScope(contestId: string): Promise<{ platformScoringProfileId: string; seasonSlotIds: string[] } | null> {
    const contest = await this.prisma.contest.findUnique({
      where: { id: contestId },
      select: { platformScoringProfileId: true, seasonSlots: { select: { sportLeagueSeasonCompetitionSlotId: true } } },
    });
    if (contest === null || contest.platformScoringProfileId === null) return null;
    return { platformScoringProfileId: contest.platformScoringProfileId, seasonSlotIds: contest.seasonSlots.map((slot) => slot.sportLeagueSeasonCompetitionSlotId) };
  }
}
