import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { MATCH_INITIAL_STATUS, MatchStatus, type StartPrecision } from '@poolmaster/shared/domain';
import { createGames, createMatches } from '../../packages/core-api/src/adapters/match-status';
import { adaptersOver, seedUnit } from './adapters-over';
import { FED_FACTS } from './fed-facts';

// A Game's facts as the feed's score sync writes them (`SportEventRoundMatchGameRepository.applySync`),
// for a test that reads a Game in a state the sync leaves it in without running the sync itself.

/** The Game a feed write names: its id, its event and its Match. */
export interface FeedGame {
  id: string;
  sportEventId: string;
  sportEventRoundMatchId: string;
}

/** No Game created, mapped, moved, rescheduled or scored, and no enterable fact: a write names what it changes. */
const NOTHING = { providerCode: null, created: [], mapped: [], moved: [], scores: [], rescheduled: [], periods: [], enterableFacts: null } as const;

/** No Game created, mapped, moved or rescheduled, and no periods: a feed's Game status or score write, which names its source (#3284). */
const NOTHING_BUT_SCORES = { providerCode: null, created: [], mapped: [], moved: [], rescheduled: [], periods: [], enterableFacts: FED_FACTS } as const;

/**
 * Moves a Game to `status` as the score sync does (a declared move of the Match status table), with
 * no side scores; `completedAt` only for a COMPLETED one. The write's moment, which a Game moved
 * IN_PROGRESS takes as its play start (#3558), is `at`, or else the Game's kickoff: a feed that
 * moved it live when it kicked off.
 */
export async function syncGameStatus(prisma: PrismaClient, game: FeedGame, status: MatchStatus, completedAt: Date | null = null, at?: Date): Promise<void> {
  const stored = await prisma.sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: game.id }, select: { scheduledDate: true, match: { select: { scheduledDate: true } } } });
  await seedUnit(prisma, async () => adaptersOver(prisma).sportEventRoundMatchGames.applySync({
    ...NOTHING_BUT_SCORES,
    enterableFacts: { ...FED_FACTS, at: at ?? stored.scheduledDate ?? stored.match.scheduledDate ?? FED_FACTS.at },
    sportEventId: game.sportEventId,
    scores: [{ id: game.id, sportEventRoundMatchId: game.sportEventRoundMatchId, status, sides: [], completedAt }],
  }));
}

/** Records that the provider moved a Game to another week's Game, as the score sync records it. */
export async function syncGameMoved(prisma: PrismaClient, game: FeedGame, movedToGameId: string): Promise<void> {
  await seedUnit(prisma, async () => adaptersOver(prisma).sportEventRoundMatchGames.applySync({ ...NOTHING, sportEventId: game.sportEventId, moved: [{ id: game.id, movedToGameId }] }));
}

/** The statuses the sync's live-status write (`applyStatuses`) moves a Match to. */
const LIVE_MATCH_STATUSES = [MatchStatus.IN_PROGRESS, MatchStatus.POSTPONED] as const;

/** A Match and its Game 1 as a feed's Game sync adds one: no sides, its kickoff on both. */
export interface FeedGameCreate {
  sportEventId: string;
  sportEventRoundId: string;
  sportEventSlotId: string;
  matchNumber: number;
  kickoff?: { scheduledDate: Date; scheduledDatePrecision: StartPrecision } | null;
  /** The status the score sync has moved the Game to (a live one its Match too); unplayed when left out. */
  status?: MatchStatus;
}

/**
 * Creates a Match and its Game 1 through their status owner (`createMatches`/`createGames`), unplayed,
 * then moves the Game to `status` as the score sync does, and a live status to its Match as the
 * sync's live statuses do (a decided Match is a result writer's). Answers the Game.
 */
export async function createFeedGame(prisma: PrismaClient, game: FeedGameCreate) {
  const matchId = randomUUID();
  const gameId = randomUUID();
  const kickoff = game.kickoff ?? { scheduledDate: null, scheduledDatePrecision: null };
  await createMatches(prisma, [{ id: matchId, sportEventId: game.sportEventId, sportEventRoundId: game.sportEventRoundId, matchNumber: game.matchNumber, status: MATCH_INITIAL_STATUS, ...kickoff }]);
  await createGames(prisma, [{ id: gameId, sportEventId: game.sportEventId, sportEventRoundMatchId: matchId, sportEventSlotId: game.sportEventSlotId, gameNumber: 1, status: MATCH_INITIAL_STATUS, ...kickoff }]);
  if (game.status !== undefined && game.status !== MATCH_INITIAL_STATUS) {
    const live = LIVE_MATCH_STATUSES.find((status) => status === game.status);
    if (live !== undefined) await seedUnit(prisma, async () => adaptersOver(prisma).sportEventRoundMatches.applyStatuses([{ id: matchId, status: live }]));
    await syncGameStatus(prisma, { id: gameId, sportEventId: game.sportEventId, sportEventRoundMatchId: matchId }, game.status);
  }
  return prisma.sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: gameId } });
}
