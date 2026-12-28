/**
 * The one writer of a week's poll (#2165): the events sync's, and a root admin's fill (#3898), in
 * its unit of work under the Season's lock, which every write of the Season's slots takes first.
 * An events owner's adapter (#3975): its client holds the events tables only, so what a poll write
 * does to the root admins' fills it met is written by the admin overrides owner's writer, which the
 * composition root hands it, in the same unit of work.
 */
import type { AdminOverrideSyncEffectWriter, WeekPollFillEffects, WeekPollWrite, WeekPollWriter } from '@poolmaster/shared/db';
import type { ClientFor } from '../composition/model-owners';

export class PrismaWeekPollWriter implements WeekPollWriter {
  constructor(
    private readonly prisma: ClientFor<'events'>,
    private readonly overrides: AdminOverrideSyncEffectWriter,
  ) {}

  async writeWeekPolls(polls: readonly WeekPollWrite[], fills: WeekPollFillEffects): Promise<string[]> {
    // The poll fills the write met close or hold in its transaction (#3898), whatever is stored.
    if (fills.effects.length > 0) await this.overrides.applySyncEffects(fills.effects, fills.at);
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

  async clearWeekPoll(seasonSlotId: string): Promise<void> {
    await this.prisma.sportLeagueSeasonCompetitionSlotPollRank.deleteMany({ where: { seasonSlotId } });
  }
}
