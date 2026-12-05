/**
 * A week's stored poll as a ranked pick'em reads it (#2165): each Season slot's poll rows, keyed
 * by the slot's event's field rows, and each league's poll size from its selected provider league.
 */
import type { PrismaClient } from '@prisma/client';
import type { UnfinishedRankedContest, PollRankReader } from '@poolmaster/shared/db';
import { ContestStatus, type SeasonSlotPoll } from '@poolmaster/shared/domain';

export class PrismaPollRankReader implements PollRankReader {
  constructor(private readonly prisma: PrismaClient) {}

  async findPollRankCounts(sportLeagueIds: readonly string[]): Promise<Map<string, number>> {
    if (sportLeagueIds.length === 0) return new Map();
    const leagues = await this.prisma.sportLeague.findMany({
      where: { id: { in: [...new Set(sportLeagueIds)] }, selectedProviderMapping: { is: { providerLeague: { pollRankCount: { not: null } } } } },
      select: { id: true, selectedProviderMapping: { select: { providerLeague: { select: { pollRankCount: true } } } } },
    });
    return new Map(leagues.flatMap((league) => {
      const count = league.selectedProviderMapping?.providerLeague.pollRankCount ?? null;
      return count === null ? [] : [[league.id, count] as const];
    }));
  }

  async findPollRankCountOfSeason(sportLeagueSeasonId: string): Promise<number | null> {
    const season = await this.prisma.sportLeagueSeason.findUnique({
      where: { id: sportLeagueSeasonId },
      select: { sportLeague: { select: { selectedProviderMapping: { select: { providerLeague: { select: { pollRankCount: true } } } } } } },
    });
    return season?.sportLeague.selectedProviderMapping?.providerLeague.pollRankCount ?? null;
  }

  async findPollRankCountOfProviderLeague(providerLeagueId: string): Promise<number | null> {
    const league = await this.prisma.providerLeague.findUnique({ where: { id: providerLeagueId }, select: { pollRankCount: true } });
    return league?.pollRankCount ?? null;
  }

  async findUnfinishedRankedContests(sportLeagueId: string): Promise<UnfinishedRankedContest[]> {
    const contests = await this.prisma.contest.findMany({
      where: {
        status: { in: [ContestStatus.DRAFT, ContestStatus.OPEN, ContestStatus.ACTIVE] },
        sportLeagueSeason: { sportLeagueId },
        configuration: { is: { rulesConfiguration: { pickEm: { is: { rankedTopN: { not: null } } } } } },
      },
      select: { id: true, name: true, configuration: { select: { rulesConfiguration: { select: { pickEm: { select: { rankedTopN: true } } } } } } },
      orderBy: { name: 'asc' },
    });
    return contests.flatMap((contest) => {
      const rankedTopN = contest.configuration?.rulesConfiguration.pickEm?.rankedTopN ?? null;
      return rankedTopN === null ? [] : [{ id: contest.id, name: contest.name, rankedTopN }];
    });
  }

  async findForEvents(sportEventIds: readonly string[]): Promise<SeasonSlotPoll[]> {
    if (sportEventIds.length === 0) return [];
    const eventIds = [...new Set(sportEventIds)];
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlotPollRank.findMany({
      where: { seasonSlot: { eventSlot: { is: { sportEventId: { in: eventIds } } } } },
      select: { seasonSlotId: true, participantId: true, rank: true, createdAt: true, seasonSlot: { select: { eventSlot: { select: { sportEventId: true } } } } },
    });
    if (rows.length === 0) return [];
    // The poll ranks teams; a week's games name its event's field rows.
    const field = await this.prisma.sportEventParticipant.findMany({
      where: { sportEventId: { in: eventIds }, participantId: { in: [...new Set(rows.map((row) => row.participantId))] } },
      select: { id: true, sportEventId: true, participantId: true },
    });
    const fieldRowOf = new Map<string, Map<string, string>>();
    for (const row of field) {
      const byParticipant = fieldRowOf.get(row.sportEventId) ?? new Map<string, string>();
      fieldRowOf.set(row.sportEventId, byParticipant.set(row.participantId, row.id));
    }
    const polls = new Map<string, { seasonSlotId: string; setAt: Date; ranks: Map<string, number> }>();
    for (const row of rows) {
      const poll = polls.get(row.seasonSlotId) ?? { seasonSlotId: row.seasonSlotId, setAt: row.createdAt, ranks: new Map<string, number>() };
      polls.set(row.seasonSlotId, poll);
      // Every row of a poll is written in one transaction; the earliest is when it arrived.
      if (row.createdAt < poll.setAt) poll.setAt = row.createdAt;
      const sportEventId = row.seasonSlot.eventSlot?.sportEventId;
      const fieldRowId = sportEventId === undefined ? undefined : fieldRowOf.get(sportEventId)?.get(row.participantId);
      if (fieldRowId !== undefined) poll.ranks.set(fieldRowId, row.rank);
    }
    return [...polls.values()];
  }
}
