/**
 * The player rating job (#2028, plans/league-model-redesign.md §5): rates every roster player of a
 * sport league's current Season from their team's latest completed Games (`playerRating`), and
 * stores each rating on the roster row with the Season slot it is as of. Every reader takes the
 * stored value; nothing else computes a rating.
 *
 * Each completed Game of a team's window is one of three cases:
 * - scored under the league's composite: the player's score, or 0 when they did not play;
 * - with stat rows but no scores under the composite (the league's composite changed since):
 *   counted 0 for now, and the Game is queued for scoring, whose write rates the league again;
 * - with no stat rows at all: missing history, counted 0, and the team's
 *   PLAYER_RATING_HISTORY_MISSING finding is raised. A run that finds it resolves it.
 * A team that has played fewer Games than the window fills the rest with the position's baseline;
 * one with no Games at all is rated at the baseline and has nothing missing.
 *
 * A player is rated on their current team's Games, so a player traded mid-season counts 0 in the
 * Games before the trade (plan §5, settled).
 *
 * The reads are a fixed set however many teams and players the league has.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { PlayerRatingRepository, RatingGameScores, RatingRosterRow, RatingWindowGame, RatingWrite } from '@poolmaster/shared/db';
import {
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  playerRating,
  type ProviderSyncFindingRaise,
} from '@poolmaster/shared/domain';
import { DomainEventType } from '../domain-events/domain-event';
import type { DomainEvents } from '../domain-events/domain-events';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';

export interface PlayerRatingServiceDeps {
  ratings: PlayerRatingRepository;
  /** The ratings write's follow-ups: Games unscored under the composite are scored. */
  domainEvents: Pick<DomainEvents, 'collect'>;
  findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveOfLeague'>;
  now?: () => Date;
  logger?: FastifyBaseLogger;
}

/** What one run did, for the job's record. */
export interface RateLeagueResult {
  /** Why nothing was rated, when nothing was. */
  skipped?: 'NO_LEAGUE' | 'NO_RATING_PROFILE' | 'NO_CURRENT_SEASON' | 'NO_SCORING_PROFILE';
  playersRated: number;
  ratingsChanged: number;
  teamsMissingHistory: number;
  gamesQueuedForScoring: number;
}

const NOTHING: Omit<RateLeagueResult, 'skipped'> = { playersRated: 0, ratingsChanged: 0, teamsMissingHistory: 0, gamesQueuedForScoring: 0 };

/**
 * The one writer of player ratings on roster rows (`playerRating`); readers take the stored value.
 */
export class PlayerRatingService {
  constructor(private readonly deps: PlayerRatingServiceDeps) {}

  async rateLeague(sportLeagueId: string): Promise<RateLeagueResult> {
    const league = await this.deps.ratings.findLeague(sportLeagueId);
    if (league === null) return { ...NOTHING, skipped: 'NO_LEAGUE' };
    const { ratingProfile, currentSeasonId, platformScoringProfileId } = league;
    if (ratingProfile === null) return { ...NOTHING, skipped: 'NO_RATING_PROFILE' };
    if (currentSeasonId === null) return { ...NOTHING, skipped: 'NO_CURRENT_SEASON' };
    if (platformScoringProfileId === null) {
      this.deps.logger?.warn({ sportLeagueId }, 'Skipped rating a league with a rating profile but no scoring profile');
      return { ...NOTHING, skipped: 'NO_SCORING_PROFILE' };
    }

    const [asOfSeasonSlotId, { rosterRows, windowByTeam, scores }] = await Promise.all([
      this.deps.ratings.findAsOfSeasonSlotId(sportLeagueId),
      this.readWindows({ sportLeagueId, currentSeasonId, platformScoringProfileId, gamesCounted: ratingProfile.gamesCounted }),
    ]);

    // Games with stats but no scores under the composite: scored again, by event.
    const unscoredByEvent = new Map<string, Set<string>>();
    const missingTeams = new Map<string, string>();
    const teamNameById = new Map(rosterRows.map((row) => [row.teamParticipantId, row.teamName]));
    for (const [teamId, window] of windowByTeam) {
      for (const game of window) {
        if (!scores.gameIdsWithStats.has(game.sportEventRoundMatchGameId)) {
          missingTeams.set(teamId, teamNameById.get(teamId) ?? '');
        } else if (!scores.gameIdsScored.has(game.sportEventRoundMatchGameId)) {
          unscoredByEvent.set(game.sportEventId, (unscoredByEvent.get(game.sportEventId) ?? new Set()).add(game.sportEventRoundMatchGameId));
        }
      }
    }

    const writes: RatingWrite[] = [];
    for (const row of rosterRows) {
      const window = windowByTeam.get(row.teamParticipantId) ?? [];
      const rating = playerRating({
        scores: window.map((game) => scores.scoreByGameAndPlayer.get(game.sportEventRoundMatchGameId)?.get(row.participantId) ?? 0),
        baselineRating: row.baselineRating,
        profile: ratingProfile,
      });
      if (ratingChanged(row, rating, asOfSeasonSlotId)) writes.push({ rosterRowId: row.rosterRowId, rating });
    }
    const followUps = await this.deps.domainEvents.collect({
      type: DomainEventType.PLAYER_RATINGS_WRITTEN,
      sportLeagueId,
      unscoredGames: [...unscoredByEvent].map(([sportEventId, gameIds]) => ({ sportEventId, sportEventRoundMatchGameIds: [...gameIds] })),
      missingHistoryProviderCode: missingTeams.size === 0 ? null : league.providerCode,
    });
    await this.deps.ratings.writeRatings({ writes, ratingAsOfSeasonSlotId: asOfSeasonSlotId, ratedAt: this.now(), jobs: followUps.jobs });
    followUps.queued();

    await this.deps.findings.raise([...missingTeams].map(([teamParticipantId, teamName]): ProviderSyncFindingRaise => ({
      kind: ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId,
      sportEventId: null,
      providerId: null,
      providerValue: teamParticipantId,
      providerValueName: teamName,
    })));
    await this.deps.findings.resolveOfLeague({
      kind: ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING,
      sportLeagueId,
      exceptProviderValues: [...missingTeams.keys()],
    });

    const result = {
      playersRated: rosterRows.length,
      ratingsChanged: writes.length,
      teamsMissingHistory: missingTeams.size,
      gamesQueuedForScoring: [...unscoredByEvent.values()].reduce((total, ids) => total + ids.size, 0),
    };
    this.deps.logger?.info({ sportLeagueId, asOfSeasonSlotId, ...result }, 'Rated a sport league\'s players');
    return result;
  }

  /**
   * The Games of the league's rating windows with no stat rows at all (#2029): what its box score
   * backfill reads. They come team by team, each team's newest first, so the first is one team's
   * newest missing Game, not the league's. The windows are the ones `rateLeague` rates by; empty
   * for a league it would skip.
   */
  async findMissingWindowGames(sportLeagueId: string): Promise<RatingWindowGame[]> {
    const league = await this.deps.ratings.findLeague(sportLeagueId);
    if (league?.ratingProfile == null || league.currentSeasonId === null || league.platformScoringProfileId === null) return [];
    const { windowByTeam, scores } = await this.readWindows({
      sportLeagueId,
      currentSeasonId: league.currentSeasonId,
      platformScoringProfileId: league.platformScoringProfileId,
      gamesCounted: league.ratingProfile.gamesCounted,
    });
    const missing = new Map<string, RatingWindowGame>();
    for (const window of windowByTeam.values()) {
      for (const game of window) {
        if (!scores.gameIdsWithStats.has(game.sportEventRoundMatchGameId)) missing.set(game.sportEventRoundMatchGameId, game);
      }
    }
    return [...missing.values()];
  }

  /** Each rostered team's window of the current Season and the one before, and the box score state of their Games. */
  private async readWindows(input: { sportLeagueId: string; currentSeasonId: string; platformScoringProfileId: string; gamesCounted: number }) {
    const [rosterRows, games] = await Promise.all([
      this.deps.ratings.findRosterRows(input.currentSeasonId),
      this.deps.ratings.findWindowGames(input.sportLeagueId, input.currentSeasonId),
    ]);
    const windowByTeam = teamWindows(games, new Set(rosterRows.map((row) => row.teamParticipantId)), input.gamesCounted);
    const windowGameIds = [...new Set([...windowByTeam.values()].flatMap((window) => window.map((game) => game.sportEventRoundMatchGameId)))];
    const scores: RatingGameScores = windowGameIds.length === 0
      ? { gameIdsWithStats: new Set<string>(), gameIdsScored: new Set<string>(), scoreByGameAndPlayer: new Map<string, Map<string, number>>() }
      : await this.deps.ratings.findGameScores(windowGameIds, input.platformScoringProfileId);
    return { rosterRows, windowByTeam, scores };
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }
}

/** Each rostered team's window: its latest `gamesCounted` Games, newest first, from Games given newest first. */
function teamWindows(games: readonly RatingWindowGame[], teamIds: ReadonlySet<string>, gamesCounted: number): Map<string, RatingWindowGame[]> {
  const windows = new Map<string, RatingWindowGame[]>();
  for (const game of games) {
    for (const teamId of game.teamParticipantIds) {
      if (!teamIds.has(teamId)) continue;
      const window = windows.get(teamId) ?? [];
      if (window.length < gamesCounted) window.push(game);
      windows.set(teamId, window);
    }
  }
  return windows;
}

function ratingChanged(row: RatingRosterRow, rating: number, asOfSeasonSlotId: string | null): boolean {
  return row.rating !== rating || row.ratingAsOfSeasonSlotId !== asOfSeasonSlotId;
}
