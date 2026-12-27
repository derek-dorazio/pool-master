/**
 * A week's stored poll as its readers ask for it (#2165): each Season slot's poll rows, by our
 * participants or keyed by the slot's event's field rows. An events owner's adapter (#3975): its
 * client holds the events tables only, so it reads the poll rows and the field rows and nothing of
 * a league, a provider or a contest.
 */
import type { WeekPollReader, WeekPollWrite } from '@poolmaster/shared/db';
import type { SeasonSlotPoll } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';

export class PrismaWeekPollReader implements WeekPollReader {
  constructor(private readonly prisma: ClientFor<'events'>) {}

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
}
