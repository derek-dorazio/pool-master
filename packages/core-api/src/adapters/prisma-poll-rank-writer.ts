/**
 * The one writer of a week's poll (#2165): the events sync's, and a root admin's fill (#3898), in
 * its unit of work under the Season's lock, which every write of the Season's slots takes first.
 */
import type { PollRankWriter, WeekPollFillEffects, WeekPollWrite } from '@poolmaster/shared/db';
import type { RepositoryClient } from '../core/repository-client';
import { applyAdminOverrideSyncEffects } from './prisma-admin-override-repository';
import type { RowLocks } from './row-locks';

export class PrismaPollRankWriter implements PollRankWriter {
  constructor(
    private readonly prisma: RepositoryClient,
    private readonly locks: Pick<RowLocks, 'contestsAtOnce'>,
  ) {}

  async writeWeekPolls(polls: readonly WeekPollWrite[], fills: WeekPollFillEffects): Promise<string[]> {
    // The poll fills the write met close or hold in its transaction (#3898), whatever is stored.
    if (fills.effects.length > 0) await applyAdminOverrideSyncEffects(this.prisma, fills.effects, fills.at);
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
    return stored.map((poll) => poll.seasonSlotId);
  }

  async lockRankedContestsOfWeek(week: { sportLeagueSeasonId: string; seasonSlotId: string }): Promise<void> {
    // By the week's Season and slot, the keys a contest's covered slot is indexed by.
    const covered = await this.prisma.contestSeasonSlot.findMany({
      where: {
        sportLeagueSeasonId: week.sportLeagueSeasonId,
        sportLeagueSeasonCompetitionSlotId: week.seasonSlotId,
        contest: { configuration: { is: { rulesConfiguration: { pickEm: { is: { rankedTopN: { not: null } } } } } } },
      },
      select: { contestId: true },
      distinct: ['contestId'],
    });
    if (covered.length > 0) await this.locks.contestsAtOnce(covered.map((slot) => slot.contestId));
  }

  async clearWeekPoll(seasonSlotId: string): Promise<void> {
    await this.prisma.sportLeagueSeasonCompetitionSlotPollRank.deleteMany({ where: { seasonSlotId } });
  }
}
