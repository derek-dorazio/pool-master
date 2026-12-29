/**
 * Prisma adapter for an event slot's tiebreaker game (#2048): each slot of an event with its
 * Games, in a fixed number of statements however many slots and Games it has, and the write that
 * names each slot's tiebreaker game.
 */

import type { Prisma } from '@prisma/client';
import type { SlotTiebreakerChoice, SlotTiebreakerGameId, SlotTiebreakerRepository, SlotTiebreakerState, SlotTiebreakerWrite, TiebreakerGameStart } from '@poolmaster/shared/db';
import { kindMappingOf, kindSyncSelect } from './prisma-sync-provider';
import { gameKickoffOf, MatchStatus, ProviderSyncKind, slotTakesPoll, type SlotKind, SlotPollStatus, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import { insertBackgroundJobs } from './prisma-background-job-repository';
import type { RepositoryClient } from '../core/repository-client';

/** A Game's kickoff and status, which its match still decides in part (`playOf`). */
const GAME_PLAY_SELECT = {
  id: true,
  sportEventRoundMatchId: true,
  gameNumber: true,
  scheduledDate: true,
  status: true,
  movedToGameId: true,
  match: { select: { scheduledDate: true, status: true } },
} as const satisfies Prisma.SportEventRoundMatchGameSelect;

const GAMES_IN_ORDER = [{ sportEventRoundMatchId: 'asc' }, { gameNumber: 'asc' }] as const satisfies Prisma.SportEventRoundMatchGameOrderByWithRelationInput[];

/** The slot's own columns: its tiebreaker game and who chose it. */
const SLOT_COLUMNS = {
  id: true,
  sportEventId: true,
  sportLeagueSeasonCompetitionSlotId: true,
  tiebreakerGameId: true,
  tiebreakerGameChosenAt: true,
  tiebreakerGameChosenByUserId: true,
} as const satisfies Prisma.SportEventSlotSelect;

/** What a root admin chooses a slot's tiebreaker game from: the slot, its lock and its games. */
const SLOT_CHOICE_SELECT = {
  ...SLOT_COLUMNS,
  games: { select: GAME_PLAY_SELECT, orderBy: [...GAMES_IN_ORDER] },
  seasonSlot: { select: { locksAt: true } },
} as const satisfies Prisma.SportEventSlotSelect;

/** What the rule chooses a slot's tiebreaker game from: the slot, its games and its league's poll. */
const SLOT_TIEBREAKER_SELECT = {
  ...SLOT_COLUMNS,
  // The slot's own games with what the rule weighs, in the same read (#3830).
  games: {
    select: {
      ...GAME_PLAY_SELECT,
      match: { select: { scheduledDate: true, status: true, sportEventRound: { select: { roundNumber: true } }, sides: { select: { sportEventParticipant: { select: { participantId: true } } } } } },
    },
    orderBy: [...GAMES_IN_ORDER],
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
} as const satisfies Prisma.SportEventSlotSelect;

/**
 * When a Game kicks off and its status. Until slice 14 rolls status and schedule up from Games
 * (#2013), the schedule sync and the result writers keep a single game's kickoff and cancellation on
 * its match: Game 1 starts when its match does, and a cancelled match cancels its Games.
 */
function playOf({ match, ...game }: Pick<Prisma.SportEventRoundMatchGameGetPayload<{ select: typeof GAME_PLAY_SELECT }>, 'gameNumber' | 'scheduledDate' | 'status' | 'match'>): { scheduledDate: Date | null; status: MatchStatus } {
  return { scheduledDate: gameKickoffOf(game, match), status: match.status === MatchStatus.CANCELLED ? MatchStatus.CANCELLED : game.status };
}

function toSlotTiebreakerChoice(slot: Prisma.SportEventSlotGetPayload<{ select: typeof SLOT_CHOICE_SELECT }>): SlotTiebreakerChoice {
  return {
    sportEventId: slot.sportEventId,
    sportEventSlotId: slot.id,
    seasonSlotId: slot.sportLeagueSeasonCompetitionSlotId,
    tiebreakerGameId: slot.tiebreakerGameId,
    chosen: slot.tiebreakerGameChosenAt === null ? null : { at: slot.tiebreakerGameChosenAt, byUserId: slot.tiebreakerGameChosenByUserId },
    locksAt: slot.seasonSlot.locksAt,
    games: slot.games.map(({ id, sportEventRoundMatchId, gameNumber, movedToGameId, ...play }) => ({
      id, sportEventRoundMatchId, gameNumber, moved: movedToGameId !== null, ...playOf({ gameNumber, ...play }),
    })),
  };
}

function toSlotTiebreakerState(slot: Prisma.SportEventSlotGetPayload<{ select: typeof SLOT_TIEBREAKER_SELECT }>): SlotTiebreakerState {
  const ranked = new Set(slot.seasonSlot.pollRanks.map((rank) => rank.participantId));
  return {
    ...toSlotTiebreakerChoice(slot),
    sportLeagueId: slot.seasonSlot.sportLeagueId,
    pollStatus: pollStatusOf(slot.seasonSlot),
    games: slot.games.map(({ id, sportEventRoundMatchId, gameNumber, movedToGameId, match, ...play }) => ({
      id, sportEventRoundMatchId, gameNumber, moved: movedToGameId !== null, ...playOf({ gameNumber, match, ...play }),
      roundNumber: match.sportEventRound.roundNumber,
      ranked: match.sides.some((side) => side.sportEventParticipant !== null && ranked.has(side.sportEventParticipant.participantId)),
    })),
  };
}

export class PrismaSlotTiebreakerRepository implements SlotTiebreakerRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async findBySportEvents(sportEventIds: readonly string[]): Promise<SlotTiebreakerState[]> {
    if (sportEventIds.length === 0) return [];
    // One read: the events' slots, each with its games (#3830).
    const slots = await this.prisma.sportEventSlot.findMany({ where: { sportEventId: { in: [...sportEventIds] } }, select: SLOT_TIEBREAKER_SELECT, orderBy: { id: 'asc' } });
    return slots.map(toSlotTiebreakerState);
  }

  async findRuleSlot(sportEventId: string, seasonSlotId: string): Promise<SlotTiebreakerState | null> {
    const slot = await this.prisma.sportEventSlot.findFirst({ where: { sportEventId, sportLeagueSeasonCompetitionSlotId: seasonSlotId }, select: SLOT_TIEBREAKER_SELECT });
    return slot === null ? null : toSlotTiebreakerState(slot);
  }

  async findChoice(sportEventId: string, seasonSlotId: string): Promise<SlotTiebreakerChoice | null> {
    const slot = await this.prisma.sportEventSlot.findFirst({ where: { sportEventId, sportLeagueSeasonCompetitionSlotId: seasonSlotId }, select: SLOT_CHOICE_SELECT });
    return slot === null ? null : toSlotTiebreakerChoice(slot);
  }

  async findChoicesByEvent(sportEventId: string): Promise<SlotTiebreakerChoice[]> {
    const slots = await this.prisma.sportEventSlot.findMany({ where: { sportEventId }, select: SLOT_CHOICE_SELECT, orderBy: { id: 'asc' } });
    return slots.map(toSlotTiebreakerChoice);
  }

  async findTiebreakerGame(sportEventId: string, seasonSlotId: string): Promise<TiebreakerGameStart | null> {
    const slot = await this.prisma.sportEventSlot.findFirst({
      where: { sportEventId, sportLeagueSeasonCompetitionSlotId: seasonSlotId },
      select: { tiebreakerGame: { select: { id: true, gameNumber: true, scheduledDate: true, match: { select: { scheduledDate: true } } } } },
    });
    const game = slot?.tiebreakerGame ?? null;
    return game === null ? null : { gameId: game.id, scheduledDate: gameKickoffOf(game, game.match) };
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
