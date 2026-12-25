/**
 * A week's stored poll as a ranked pick'em reads it (#2165): each Season slot's poll rows, keyed
 * by the slot's event's field rows, and each league's poll size from its selected provider league.
 */
import type { UnfinishedRankedContest, PollRankReader, WeekPollWrite } from '@poolmaster/shared/db';
import { kindMappingOf, kindSyncSelect } from './prisma-sync-provider';
import { ProviderSyncKind, type SeasonSlotPoll, UNFINISHED_CONTEST_STATUSES } from '@poolmaster/shared/domain';
import type { RepositoryClient } from '../core/repository-client';
import { slotLockedWhere } from './prisma-lock';

export class PrismaPollRankReader implements PollRankReader {
  constructor(private readonly prisma: RepositoryClient) {}

  async findPollRankCounts(sportLeagueIds: readonly string[]): Promise<Map<string, number>> {
    if (sportLeagueIds.length === 0) return new Map();
    const leagues = await this.prisma.sportLeague.findMany({
      // A league with no feed, or a feed that sends no poll, comes back and is left out below.
      where: { id: { in: [...new Set(sportLeagueIds)] } },
      select: { id: true, syncProviders: kindSyncSelect(ProviderSyncKind.EVENTS, { providerLeague: { select: { pollRankCount: true } } }) },
    });
    return new Map(leagues.flatMap((league) => {
      const count = kindMappingOf(league.syncProviders)?.providerLeague.pollRankCount ?? null;
      return count === null ? [] : [[league.id, count] as const];
    }));
  }

  async findPollRankCountOfSeason(sportLeagueSeasonId: string): Promise<number | null> {
    const season = await this.prisma.sportLeagueSeason.findUnique({
      where: { id: sportLeagueSeasonId },
      select: { sportLeague: { select: { syncProviders: kindSyncSelect(ProviderSyncKind.EVENTS, { providerLeague: { select: { pollRankCount: true } } }) } } },
    });
    return season === null ? null : kindMappingOf(season.sportLeague.syncProviders)?.providerLeague.pollRankCount ?? null;
  }

  async findPollRankCountOfProviderLeague(providerLeagueId: string): Promise<number | null> {
    const league = await this.prisma.providerLeague.findUnique({ where: { id: providerLeagueId }, select: { pollRankCount: true } });
    return league?.pollRankCount ?? null;
  }

  async findUnfinishedRankedContests(sportLeagueId: string): Promise<UnfinishedRankedContest[]> {
    const contests = await this.prisma.contest.findMany({
      where: {
        status: { in: [...UNFINISHED_CONTEST_STATUSES] },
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
      // Every row of a poll is written in one transaction; its earliest row, read first, is when it arrived.
      orderBy: { createdAt: 'asc' },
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
      const sportEventId = row.seasonSlot.eventSlot?.sportEventId;
      const fieldRowId = sportEventId === undefined ? undefined : fieldRowOf.get(sportEventId)?.get(row.participantId);
      if (fieldRowId !== undefined) poll.ranks.set(fieldRowId, row.rank);
    }
    return [...polls.values()];
  }

  async findPolledSeasonSlotIds(seasonSlotIds: readonly string[]): Promise<Set<string>> {
    if (seasonSlotIds.length === 0) return new Set();
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlotPollRank.findMany({
      where: { seasonSlotId: { in: [...new Set(seasonSlotIds)] } },
      select: { seasonSlotId: true },
      distinct: ['seasonSlotId'],
    });
    return new Set(rows.map((row) => row.seasonSlotId));
  }

  async findWeekPolls(seasonSlotIds: readonly string[]): Promise<Map<string, WeekPollWrite['ranks']>> {
    if (seasonSlotIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlotPollRank.findMany({
      where: { seasonSlotId: { in: [...new Set(seasonSlotIds)] } },
      select: { seasonSlotId: true, participantId: true, rank: true },
      orderBy: [{ rank: 'asc' }, { participantId: 'asc' }],
    });
    const polls = new Map<string, Array<{ participantId: string; rank: number }>>();
    for (const row of rows) polls.set(row.seasonSlotId, [...(polls.get(row.seasonSlotId) ?? []), { participantId: row.participantId, rank: row.rank }]);
    return polls;
  }

  async findRankedWeeksPastRemoval(weeks: ReadonlyArray<{ sportLeagueSeasonId: string; seasonSlotId: string }>, now: Date): Promise<Set<string>> {
    if (weeks.length === 0) return new Set();
    const slots = await this.prisma.contestSeasonSlot.findMany({
      where: {
        sportLeagueSeasonId: { in: [...new Set(weeks.map((week) => week.sportLeagueSeasonId))] },
        sportLeagueSeasonCompetitionSlotId: { in: [...new Set(weeks.map((week) => week.seasonSlotId))] },
        contest: { configuration: { is: { rulesConfiguration: { pickEm: { is: { rankedTopN: { not: null } } } } } } },
        OR: [{ entrySlots: { some: {} } }, { seasonSlot: slotLockedWhere(now) }],
      },
      select: { sportLeagueSeasonCompetitionSlotId: true },
      distinct: ['sportLeagueSeasonCompetitionSlotId'],
    });
    return new Set(slots.map((slot) => slot.sportLeagueSeasonCompetitionSlotId));
  }
}
