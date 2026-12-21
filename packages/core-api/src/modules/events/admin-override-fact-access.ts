/**
 * Where each fact a root admin may override lives on a Game, for the override actions (#3281):
 * each fact's value read from the bracket and written through the fact's own owner writer, the
 * one the admin's entry uses. A kickoff through `writeAdminGameKickoff`, a side's period scores
 * and its final score through the match results' one-side writes. Built once, in the events assembly.
 */
import type { SportEventRoundMatchRepository } from '@poolmaster/shared/db';
import { AdminOverrideFact, gameKickoffWithPrecisionOf, ProviderSyncKind, type AdminOverrideRecord, type SportEventRoundMatch, type SportEventRoundMatchGame } from '@poolmaster/shared/domain';
import type { AdminOverrideFactAccesses, AdminOverrideWhere } from '../admin-overrides/admin-override-actions';
import type { MatchResultService } from '../scoring-families/head-to-head/match-result-service';
import { SportEventError } from './errors';
import { writeAdminGameKickoff, type GameKickoffWriterDeps } from './game-kickoff-writer';
import { sideFinalScoreOf, sidePeriodScoresOf } from '../admin-overrides/fact-policies';

export interface AdminOverrideFactAccessDeps extends GameKickoffWriterDeps {
  matches: Pick<SportEventRoundMatchRepository, 'findBySportEvent' | 'findBySportEvents'>;
  results: Pick<MatchResultService, 'saveSidePeriodScores' | 'sidePeriodScoresSettledSlot' | 'saveSideFinal' | 'sideFinalSettledSlot'>;
}

/** The override's Game in its event's bracket. An override's Game goes only with the override, so a miss is a broken read. */
async function gameOf(deps: Pick<AdminOverrideFactAccessDeps, 'matches'>, override: AdminOverrideRecord): Promise<{ match: SportEventRoundMatch; game: SportEventRoundMatchGame }> {
  for (const match of await deps.matches.findBySportEvent(override.sportEventId)) {
    const game = match.games.find((each) => each.id === override.gameId);
    if (game !== undefined) return { match, game };
  }
  throw new SportEventError(`Sport event ${override.sportEventId} has no Game ${override.gameId}.`, 'BRACKET_MATCH_NOT_FOUND', 404);
}

/**
 * Each override with its Game in its event's bracket: the brackets of all their events in one
 * read. An override's Game goes only with the override, so a miss is a broken row, which fails
 * the read rather than answering for every override it reads.
 */
async function gamesOf(deps: Pick<AdminOverrideFactAccessDeps, 'matches'>, overrides: readonly AdminOverrideWhere[]): Promise<{ override: AdminOverrideWhere; match: SportEventRoundMatch; game: SportEventRoundMatchGame }[]> {
  if (overrides.length === 0) return [];
  const matches = await deps.matches.findBySportEvents([...new Set(overrides.map((override) => override.sportEventId))]);
  const gameById = new Map(matches.flatMap((match) => match.games.map((game) => [game.id, { match, game }] as const)));
  return overrides.map((override) => {
    const found = gameById.get(override.gameId);
    if (found === undefined) throw new Error(`Override ${override.id} names Game ${override.gameId}, which sport event ${override.sportEventId} does not hold.`);
    return { override, ...found };
  });
}

/** The side an override of one side's value is about. The database pairs these facts with a side result (a CHECK), so one with no side is a broken row. */
function sideOf(override: Pick<AdminOverrideRecord, 'id' | 'sideNumber'>): number {
  if (override.sideNumber === null) throw new Error(`Admin override ${override.id} of a side's value names no side of its Game.`);
  return override.sideNumber;
}

export function createAdminOverrideFactAccesses(deps: AdminOverrideFactAccessDeps): AdminOverrideFactAccesses {
  return {
    [AdminOverrideFact.GAME_KICKOFF]: {
      read: async (override) => {
        const { match, game } = await gameOf(deps, override);
        // A kickoff settles nothing: contests settle on results.
        return { value: gameKickoffWithPrecisionOf(game, match), settledSlot: () => Promise.resolve(null) };
      },
      readValues: async (overrides) => new Map((await gamesOf(deps, overrides)).map(({ override, match, game }) => [override.id, gameKickoffWithPrecisionOf(game, match)] as const)),
      write: async (override, kickoff, source, at) => {
        const { match, game } = await gameOf(deps, override);
        await writeAdminGameKickoff(deps, { sportEventId: override.sportEventId, match, game }, kickoff, source, at);
      },
      // A kickoff comes with its league's game slate, which no event's Sync now runs; it is fill-only, so no removal waits on the feed.
      syncKinds: [],
    },
    [AdminOverrideFact.GAME_PERIOD_SCORES]: {
      read: async (override) => {
        const { match, game } = await gameOf(deps, override);
        return { value: sidePeriodScoresOf(game, sideOf(override)), settledSlot: () => deps.results.sidePeriodScoresSettledSlot(match, game.id) };
      },
      readValues: async (overrides) => new Map((await gamesOf(deps, overrides)).map(({ override, game }) => [override.id, sidePeriodScoresOf(game, sideOf(override))] as const)),
      write: async (override, periods, source) => {
        // The side's periods of play as a whole; its shoot-out is the final's, and the write keeps it.
        await deps.results.saveSidePeriodScores(override.sportEventId, override.gameId, sideOf(override), periods ?? [], source);
      },
      syncKinds: [ProviderSyncKind.SCORES],
    },
    [AdminOverrideFact.GAME_SIDE_SCORE]: {
      read: async (override) => {
        const { match, game } = await gameOf(deps, override);
        return { value: sideFinalScoreOf(game, sideOf(override)), settledSlot: () => deps.results.sideFinalSettledSlot(match, game.id) };
      },
      readValues: async (overrides) => new Map((await gamesOf(deps, overrides)).map(({ override, game }) => [override.id, sideFinalScoreOf(game, sideOf(override))] as const)),
      write: async (override, final, source) => {
        await deps.results.saveSideFinal(override.sportEventId, override.gameId, sideOf(override), final, source);
      },
      syncKinds: [ProviderSyncKind.SCORES],
    },
  };
}
