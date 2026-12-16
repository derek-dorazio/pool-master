/**
 * Prisma adapter for an event slot's tiebreaker game (#2048): each slot of an event with its
 * Games, in a fixed number of statements however many slots and Games it has, and the write that
 * names each slot's tiebreaker game.
 */

import type { SlotTiebreakerGame, SlotTiebreakerRepository, SlotTiebreakerState, SlotTiebreakerWrite } from '@poolmaster/shared/db';
import { kindMappingOf, kindSyncSelect } from './prisma-sync-provider';
import { gameKickoffOf, MatchStatus, ProviderSyncKind, SlotKind, SlotPollStatus, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import { backgroundJobsInsert } from './prisma-background-job-repository';
import type { RepositoryClient } from '../core/repository-client';

export class PrismaSlotTiebreakerRepository implements SlotTiebreakerRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async findBySportEvents(sportEventIds: readonly string[]): Promise<SlotTiebreakerState[]> {
    if (sportEventIds.length === 0) return [];
    const sportEventId = { in: [...sportEventIds] };
    const [slots, games] = await Promise.all([
      this.prisma.sportEventSlot.findMany({
        where: { sportEventId },
        select: {
          id: true,
          sportEventId: true,
          sportLeagueSeasonCompetitionSlotId: true,
          tiebreakerGameId: true,
          tiebreakerGameChosenAt: true,
          tiebreakerGameChosenByUserId: true,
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
      }),
      this.prisma.sportEventRoundMatchGame.findMany({
        where: { sportEventId },
        select: {
          id: true,
          sportEventSlotId: true,
          sportEventRoundMatchId: true,
          gameNumber: true,
          scheduledDate: true,
          status: true,
          movedToGameId: true,
          match: { select: { scheduledDate: true, status: true, sportEventRound: { select: { roundNumber: true } }, sides: { select: { sportEventParticipant: { select: { participantId: true } } } } } },
        },
        orderBy: [{ sportEventRoundMatchId: 'asc' }, { gameNumber: 'asc' }],
      }),
    ]);
    const rankedBySlot = new Map(slots.map((slot) => [slot.id, new Set(slot.seasonSlot.pollRanks.map((rank) => rank.participantId))]));
    const gamesBySlot = new Map<string, SlotTiebreakerGame[]>();
    for (const { sportEventSlotId, match, movedToGameId, ...game } of games) {
      const ranked = rankedBySlot.get(sportEventSlotId) ?? new Set<string>();
      // Until slice 14 rolls status and schedule up from Games (#2013), the schedule sync and the
      // result writers keep a single game's kickoff and cancellation on its match: Game 1 starts
      // when its match does, and a cancelled match cancels its Games.
      const candidate: SlotTiebreakerGame = {
        ...game,
        scheduledDate: gameKickoffOf(game, match),
        status: match.status === MatchStatus.CANCELLED ? MatchStatus.CANCELLED : game.status,
        moved: movedToGameId !== null,
        roundNumber: match.sportEventRound.roundNumber,
        ranked: match.sides.some((side) => side.sportEventParticipant !== null && ranked.has(side.sportEventParticipant.participantId)),
      };
      const slotGames = gamesBySlot.get(sportEventSlotId);
      if (slotGames) slotGames.push(candidate);
      else gamesBySlot.set(sportEventSlotId, [candidate]);
    }
    return slots.map((slot) => ({
      sportEventId: slot.sportEventId,
      sportEventSlotId: slot.id,
      seasonSlotId: slot.sportLeagueSeasonCompetitionSlotId,
      sportLeagueId: slot.seasonSlot.sportLeagueId,
      pollStatus: pollStatusOf(slot.seasonSlot),
      tiebreakerGameId: slot.tiebreakerGameId,
      chosen: slot.tiebreakerGameChosenAt === null ? null : { at: slot.tiebreakerGameChosenAt, byUserId: slot.tiebreakerGameChosenByUserId },
      locksAt: slot.seasonSlot.locksAt,
      games: gamesBySlot.get(slot.id) ?? [],
    }));
  }

  async saveTiebreakerGames(writes: readonly SlotTiebreakerWrite[], jobs: readonly BackgroundJobRequest[]): Promise<void> {
    if (writes.length === 0) return;
    await this.prisma.$transaction([
      // poolmaster-allow-query-in-loop: one event's slots, each row its own value (waits on #2836)
      ...writes.map(({ sportEventSlotId, tiebreakerGameId, chosen }) => this.prisma.sportEventSlot.update({
        where: { id: sportEventSlotId },
        data: { tiebreakerGameId, tiebreakerGameChosenAt: chosen?.at ?? null, tiebreakerGameChosenByUserId: chosen?.byUserId ?? null },
      })),
      ...(jobs.length > 0 ? [backgroundJobsInsert(this.prisma, jobs)] : []),
    ]);
  }
}

/** Whether a Season slot takes a weekly poll (#2165): a week of a league whose feed sends one; set once its rows are stored. */
function pollStatusOf(seasonSlot: { definition: { slotKind: SlotKind }; season: { sportLeague: { syncProviders: readonly { sportLeagueProviderMapping: { providerLeague: { pollRankCount: number | null } } }[] } }; pollRanks: readonly unknown[] }): SlotPollStatus {
  const polled = seasonSlot.definition.slotKind === SlotKind.WEEK
    && (kindMappingOf(seasonSlot.season.sportLeague.syncProviders)?.providerLeague.pollRankCount ?? null) !== null;
  if (!polled) return SlotPollStatus.NOT_POLLED;
  return seasonSlot.pollRanks.length > 0 ? SlotPollStatus.SET : SlotPollStatus.AWAITED;
}
