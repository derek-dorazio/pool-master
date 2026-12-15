/**
 * Where each fact a root admin may override lives on a Game, for the override actions (#3281):
 * each fact's value read from the bracket and written through the fact's own owner writer, the
 * one the admin's entry uses. A kickoff through `writeAdminGameKickoff`, a side's period scores
 * through the match results' one-side write. Built once, in the events assembly.
 */
import type { SportEventRoundMatchRepository } from '@poolmaster/shared/db';
import { AdminOverrideFact, gameKickoffWithPrecisionOf, PeriodKind, ProviderSyncKind, type AdminOverrideRecord, type GamePeriodScore, type SportEventRoundMatch, type SportEventRoundMatchGame } from '@poolmaster/shared/domain';
import type { AdminOverrideFactAccesses } from '../admin-overrides/admin-override-actions';
import type { MatchResultService } from '../scoring-families/head-to-head/match-result-service';
import { SportEventError } from './errors';
import { writeAdminGameKickoff, type GameKickoffWriterDeps } from './game-kickoff-writer';

export interface AdminOverrideFactAccessDeps extends GameKickoffWriterDeps {
  matches: Pick<SportEventRoundMatchRepository, 'findBySportEvent'>;
  results: Pick<MatchResultService, 'saveSidePeriodScores' | 'sidePeriodScoresResettle'>;
}

/** The override's Game in its event's bracket. An override's Game goes only with the override, so a miss is a broken read. */
async function gameOf(deps: Pick<AdminOverrideFactAccessDeps, 'matches'>, override: AdminOverrideRecord): Promise<{ match: SportEventRoundMatch; game: SportEventRoundMatchGame }> {
  for (const match of await deps.matches.findBySportEvent(override.sportEventId)) {
    const game = match.games.find((each) => each.id === override.gameId);
    if (game !== undefined) return { match, game };
  }
  throw new SportEventError(`Sport event ${override.sportEventId} has no Game ${override.gameId}.`, 'BRACKET_MATCH_NOT_FOUND', 404);
}

/** The periods of the override's side as the Game holds them: its periods of play, and its shoot-out apart. */
function sidePeriodsOf(game: SportEventRoundMatchGame, override: AdminOverrideRecord): { played: GamePeriodScore[]; shootout: GamePeriodScore[] } {
  const all = game.sideResults.find((result) => result.sideNumber === override.sideNumber)?.periodScores ?? [];
  return { played: all.filter((period) => period.kind !== PeriodKind.SHOOTOUT), shootout: all.filter((period) => period.kind === PeriodKind.SHOOTOUT) };
}

export function createAdminOverrideFactAccesses(deps: AdminOverrideFactAccessDeps): AdminOverrideFactAccesses {
  return {
    [AdminOverrideFact.GAME_KICKOFF]: {
      read: async (override) => {
        const { match, game } = await gameOf(deps, override);
        return gameKickoffWithPrecisionOf(game, match);
      },
      write: async (override, kickoff, source, at) => {
        const { match, game } = await gameOf(deps, override);
        await writeAdminGameKickoff(deps, { sportEventId: override.sportEventId, match, game }, kickoff, source, at);
      },
      // A kickoff settles nothing: contests settle on results.
      resettles: () => Promise.resolve(false),
      // A kickoff comes with its league's game slate, which no event's Sync now runs; it is fill-only, so no removal waits on the feed.
      syncKinds: [],
    },
    [AdminOverrideFact.GAME_PERIOD_SCORES]: {
      read: async (override) => {
        const { played } = sidePeriodsOf((await gameOf(deps, override)).game, override);
        return played.length === 0 ? null : played;
      },
      write: async (override, periods) => {
        if (override.sideNumber === null) throw new SportEventError(`Admin override ${override.id} names no side of its Game.`, 'ADMIN_OVERRIDE_NO_SUBJECT', 409);
        // The override is of the side's periods of play: its shoot-out, the result's own, stays as it is.
        const { shootout } = sidePeriodsOf((await gameOf(deps, override)).game, override);
        await deps.results.saveSidePeriodScores(override.sportEventId, override.gameId, override.sideNumber, [...(periods ?? []), ...shootout]);
      },
      resettles: (override) => deps.results.sidePeriodScoresResettle(override.sportEventId, override.gameId),
      syncKinds: [ProviderSyncKind.SCORES],
    },
  };
}
