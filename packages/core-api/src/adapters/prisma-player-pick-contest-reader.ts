/** Prisma adapter for PlayerPickContestReader: the unfinished contests that pick players, on a sport league's Seasons, and the slots a settled one covers. */

import type { Prisma } from '@prisma/client';
import type { PlayerPickContestReader, UnfinishedPlayerPickContestRows } from '@poolmaster/shared/db';
import { ContestStatus, PLAYER_PICK_CONTEST_TYPES, STRANDED_CLUTCH_CARDS_NAMED, UNFINISHED_CONTEST_STATUSES } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';

function unfinishedOn(sportLeagueIds: readonly string[]) {
  return {
    status: { in: [...UNFINISHED_CONTEST_STATUSES] },
    contestType: { in: [...PLAYER_PICK_CONTEST_TYPES] },
    sportLeagueSeason: { sportLeagueId: { in: [...sportLeagueIds] } },
  } satisfies Prisma.ContestWhereInput;
}

export class PrismaPlayerPickContestReader implements PlayerPickContestReader {
  constructor(private readonly prisma: ClientFor<'contests'>) {}

  async findUnfinished(sportLeagueIds: readonly string[]): Promise<UnfinishedPlayerPickContestRows> {
    if (sportLeagueIds.length === 0) return { contests: [], total: 0 };
    const where = unfinishedOn(sportLeagueIds);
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
      where: unfinishedOn(sportLeagueIds),
      _count: { _all: true },
      orderBy: { sportLeagueSeasonId: 'asc' },
    });
    return new Map(rows.map((row) => [row.sportLeagueSeasonId, row._count._all]));
  }

  async findSettledSlotIds(seasonSlotIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (seasonSlotIds.length === 0) return new Set();
    const rows = await this.prisma.contestSeasonSlot.findMany({
      // Through the Season slot, whose key gives the Season its foreign key's index leads on.
      where: { seasonSlot: { id: { in: [...new Set(seasonSlotIds)] } }, contest: { contestType: { in: [...PLAYER_PICK_CONTEST_TYPES] }, status: ContestStatus.COMPLETED } },
      select: { sportLeagueSeasonCompetitionSlotId: true },
      distinct: ['sportLeagueSeasonCompetitionSlotId'],
    });
    return new Set(rows.map((row) => row.sportLeagueSeasonCompetitionSlotId));
  }
}
