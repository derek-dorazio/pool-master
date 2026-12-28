/** Prisma adapter for CupContestReader (#3998): the contests a league's cups can count. */

import type { Prisma } from '@prisma/client';
import type { CupContestReader, CupContestRow } from '@poolmaster/shared/db';
import { ContestStatus } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';

const CUP_CONTEST_SELECT = {
  id: true,
  leagueId: true,
  championshipYear: true,
  sportLeagueSeasonId: true,
  name: true,
  status: true,
  contestType: true,
  endsAt: true,
  seasonSlots: { select: { sportLeagueSeasonCompetitionSlotId: true } },
  // Whether its setup can count in a cup (#2036), read through its template.
  configuration: { select: { template: { select: { countsInCups: true } } } },
} as const satisfies Prisma.ContestSelect;

/** A contest one of whose covered slots has its event: until then it has no start, and no cup lists it. */
const HAS_EVENT = { seasonSlots: { some: { seasonSlot: { eventSlot: { isNot: null } } } } } as const satisfies Prisma.ContestWhereInput;

/** The league's contests of the Seasons named that a cup can list, drafts left out. */
function listedOfSeasons(leagueId: string, sportLeagueSeasonIds: readonly string[]) {
  return { leagueId, sportLeagueSeasonId: { in: [...new Set(sportLeagueSeasonIds)] }, status: { not: ContestStatus.DRAFT } } satisfies Prisma.ContestWhereInput;
}

export class PrismaCupContestReader implements CupContestReader {
  constructor(private readonly prisma: ClientFor<'contests'>) {}

  async findContest(contestId: string): Promise<CupContestRow | null> {
    const row = await this.prisma.contest.findUnique({ where: { id: contestId, ...HAS_EVENT }, select: CUP_CONTEST_SELECT });
    return row === null ? null : cupContestOf(row);
  }

  async findOfSeasons(leagueId: string, sportLeagueSeasonIds: readonly string[]): Promise<CupContestRow[]> {
    if (sportLeagueSeasonIds.length === 0) return [];
    const rows = await this.prisma.contest.findMany({ where: { ...listedOfSeasons(leagueId, sportLeagueSeasonIds), ...HAS_EVENT }, select: CUP_CONTEST_SELECT });
    return rows.map(cupContestOf);
  }

  async findListedYears(leagueId: string, sportLeagueSeasonIds: readonly string[]): Promise<number[]> {
    if (sportLeagueSeasonIds.length === 0) return [];
    const rows = await this.prisma.contest.findMany({
      where: listedOfSeasons(leagueId, sportLeagueSeasonIds),
      select: { championshipYear: true },
      distinct: ['championshipYear'],
      orderBy: { championshipYear: 'desc' },
    });
    return rows.map((row) => row.championshipYear);
  }
}

function cupContestOf({ seasonSlots, configuration, endsAt, ...row }: Prisma.ContestGetPayload<{ select: typeof CUP_CONTEST_SELECT }>): CupContestRow {
  return {
    ...row,
    countsInCups: configuration?.template.countsInCups ?? false,
    seasonSlotIds: seasonSlots.map((slot) => slot.sportLeagueSeasonCompetitionSlotId),
    completedAt: row.status === ContestStatus.COMPLETED ? endsAt : null,
  };
}
