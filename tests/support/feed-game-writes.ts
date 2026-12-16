import type { PrismaClient } from '@prisma/client';
import type { MatchStatus } from '@poolmaster/shared/domain';
import { adaptersOver } from './adapters-over';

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

/**
 * Moves a Game to `status` as the score sync does (a declared move of the Match status table), with
 * no side scores; `completedAt` only for a COMPLETED one.
 */
export async function syncGameStatus(prisma: PrismaClient, game: FeedGame, status: MatchStatus, completedAt: Date | null = null): Promise<void> {
  await adaptersOver(prisma).sportEventRoundMatchGames.applySync({
    ...NOTHING,
    sportEventId: game.sportEventId,
    scores: [{ id: game.id, sportEventRoundMatchId: game.sportEventRoundMatchId, status, sides: [], completedAt }],
  });
}

/** Records that the provider moved a Game to another week's Game, as the score sync records it. */
export async function syncGameMoved(prisma: PrismaClient, game: FeedGame, movedToGameId: string): Promise<void> {
  await adaptersOver(prisma).sportEventRoundMatchGames.applySync({ ...NOTHING, sportEventId: game.sportEventId, moved: [{ id: game.id, movedToGameId }] });
}
