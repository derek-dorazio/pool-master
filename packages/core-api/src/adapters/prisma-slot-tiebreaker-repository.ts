/**
 * Prisma adapter for an event slot's tiebreaker game (#2048): each slot of an event with its
 * Games, in a fixed number of statements however many slots and Games it has, and the write that
 * names each slot's tiebreaker game.
 */

import type { SlotTiebreakerGameId, SlotTiebreakerRepository, SlotTiebreakerState, SlotTiebreakerWrite } from '@poolmaster/shared/db';
import { kindMappingOf, kindSyncSelect } from './prisma-sync-provider';
import { gameKickoffOf, MatchStatus, ProviderSyncKind, slotTakesPoll, type SlotKind, SlotPollStatus, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import { insertBackgroundJobs } from './prisma-background-job-repository';
import type { RepositoryClient } from '../core/repository-client';

export class PrismaSlotTiebreakerRepository implements SlotTiebreakerRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async findBySportEvents(sportEventIds: readonly string[]): Promise<SlotTiebreakerState[]> {
    if (sportEventIds.length === 0) return [];
    const sportEventId = { in: [...sportEventIds] };
    // One read: the event's slots, each with its games (#3830).
    const slots = await this.prisma.sportEventSlot.findMany({
      where: { sportEventId },
      select: {
        id: true,
        sportEventId: true,
        sportLeagueSeasonCompetitionSlotId: true,
        tiebreakerGameId: true,
        tiebreakerGameChosenAt: true,
        tiebreakerGameChosenByUserId: true,
        // The slot's own games with what the rule weighs, in the same read (#3830).
        games: {
          select: {
            id: true,
            sportEventRoundMatchId: true,
            gameNumber: true,
            scheduledDate: true,
            status: true,
            movedToGameId: true,
            match: { select: { scheduledDate: true, status: true, sportEventRound: { select: { roundNumber: true } }, sides: { select: { sportEventParticipant: { select: { participantId: true } } } } } },
          },
          orderBy: [{ sportEventRoundMatchId: 'asc' }, { gameNumber: 'asc' }],
        },
        seasonSlot: {
          select: {
            sportLeagueId: true,
            locksAt: true,
            // A week of a league whose feed sends a poll takes one (#2165): its stored rows, if any.
            definition: { select: { slotKind: true } },
            season: { select: { sportLeague: { select: { syncProviders: kindSyncSelect(ProviderSyncKind.EVENTS, { providerLeague: { select: { pollRankCount: true } } }) } } } },
            pollRanks: { select: { participantId: true } },
          },
        },
      },
      orderBy: { id: 'asc' },
    });
    return slots.map((slot) => {
      const ranked = new Set(slot.seasonSlot.pollRanks.map((rank) => rank.participantId));
      return {
        sportEventId: slot.sportEventId,
        sportEventSlotId: slot.id,
        seasonSlotId: slot.sportLeagueSeasonCompetitionSlotId,
        sportLeagueId: slot.seasonSlot.sportLeagueId,
        pollStatus: pollStatusOf(slot.seasonSlot),
        tiebreakerGameId: slot.tiebreakerGameId,
        chosen: slot.tiebreakerGameChosenAt === null ? null : { at: slot.tiebreakerGameChosenAt, byUserId: slot.tiebreakerGameChosenByUserId },
        locksAt: slot.seasonSlot.locksAt,
        // Until slice 14 rolls status and schedule up from Games (#2013), the schedule sync and the
        // result writers keep a single game's kickoff and cancellation on its match: Game 1 starts
        // when its match does, and a cancelled match cancels its Games.
        games: slot.games.map(({ match, movedToGameId, ...game }) => ({
          ...game,
          scheduledDate: gameKickoffOf(game, match),
          status: match.status === MatchStatus.CANCELLED ? MatchStatus.CANCELLED : game.status,
          moved: movedToGameId !== null,
          roundNumber: match.sportEventRound.roundNumber,
          ranked: match.sides.some((side) => side.sportEventParticipant !== null && ranked.has(side.sportEventParticipant.participantId)),
        })),
      };
    });
  }

  async findTiebreakerGameIds(sportEventId: string): Promise<SlotTiebreakerGameId[]> {
    const slots = await this.prisma.sportEventSlot.findMany({
      where: { sportEventId, tiebreakerGameId: { not: null } },
      select: { id: true, tiebreakerGameId: true },
      orderBy: { id: 'asc' },
    });
    return slots.flatMap(({ id, tiebreakerGameId }) => (tiebreakerGameId === null ? [] : [{ sportEventSlotId: id, gameId: tiebreakerGameId }]));
  }

  async saveTiebreakerGames<W extends SlotTiebreakerWrite>(
    writes: readonly W[],
    followUps: (written: readonly W[]) => Promise<readonly BackgroundJobRequest[]>,
  ): Promise<W[]> {
    if (writes.length === 0) return [];
    return this.prisma.$transaction(async (tx) => {
      const written: W[] = [];
      for (const write of writes) {
        // poolmaster-allow-query-in-loop: one event's slots, each row its own value and guard (waits on #2836)
        const { count } = await tx.sportEventSlot.updateMany({
          // A rule's write lands only while the slot holds what the rule read (#3401): a root
          // admin's choice, or another run's write, made since is left as it is.
          where: write.chosen === null
            ? { id: write.sportEventSlotId, tiebreakerGameId: write.read.tiebreakerGameId, tiebreakerGameChosenAt: write.read.chosenAt }
            : { id: write.sportEventSlotId },
          data: { tiebreakerGameId: write.tiebreakerGameId, tiebreakerGameChosenAt: write.chosen?.at ?? null, tiebreakerGameChosenByUserId: write.chosen?.byUserId ?? null },
        });
        if (count === 1) written.push(write);
      }
      if (written.length > 0) await insertBackgroundJobs(tx, await followUps(written));
      return written;
    });
  }
}

/** Whether a Season slot takes a weekly poll (#2165): a week of a league whose feed sends one; set once its rows are stored. */
function pollStatusOf(seasonSlot: { definition: { slotKind: SlotKind }; season: { sportLeague: { syncProviders: readonly { sportLeagueProviderMapping: { providerLeague: { pollRankCount: number | null } } }[] } }; pollRanks: readonly unknown[] }): SlotPollStatus {
  const polled = slotTakesPoll(seasonSlot.definition.slotKind, kindMappingOf(seasonSlot.season.sportLeague.syncProviders)?.providerLeague.pollRankCount ?? null);
  if (!polled) return SlotPollStatus.NOT_POLLED;
  return seasonSlot.pollRanks.length > 0 ? SlotPollStatus.SET : SlotPollStatus.AWAITED;
}
