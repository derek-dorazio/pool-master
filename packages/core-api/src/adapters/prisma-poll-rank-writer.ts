/**
 * The one writer of a week's poll (#2165): the events sync's, in its unit of work under the
 * Season's lock, which every write of the Season's slots takes first.
 */
import type { PollRankWriter, WeekPollWrite } from '@poolmaster/shared/db';
import type { BackgroundJobRequest } from '@poolmaster/shared/domain';
import { insertBackgroundJobs } from './prisma-background-job-repository';
import type { RepositoryClient } from '../core/repository-client';

export class PrismaPollRankWriter implements PollRankWriter {
  constructor(private readonly prisma: RepositoryClient) {}

  async writeWeekPolls(polls: readonly WeekPollWrite[], followUps: (storedSeasonSlotIds: readonly string[]) => readonly BackgroundJobRequest[]): Promise<string[]> {
    const ranked = polls.filter((poll) => poll.ranks.length > 0);
    if (ranked.length === 0) return [];
    // Read under the Season's lock the caller holds: a poll is never added to.
    const held = await this.prisma.sportLeagueSeasonCompetitionSlotPollRank.findMany({
      where: { seasonSlotId: { in: ranked.map((poll) => poll.seasonSlotId) } },
      select: { seasonSlotId: true },
      distinct: ['seasonSlotId'],
    });
    const heldIds = new Set(held.map((row) => row.seasonSlotId));
    const stored = ranked.filter((poll) => !heldIds.has(poll.seasonSlotId));
    if (stored.length === 0) return [];
    // Every rank in one statement, so every row has the one createdAt: when the poll arrived.
    await this.prisma.sportLeagueSeasonCompetitionSlotPollRank.createMany({
      data: stored.flatMap((poll) => poll.ranks.map(({ participantId, rank }) => ({ seasonSlotId: poll.seasonSlotId, participantId, rank }))),
    });
    const storedIds = stored.map((poll) => poll.seasonSlotId);
    await insertBackgroundJobs(this.prisma, followUps(storedIds));
    return storedIds;
  }
}
