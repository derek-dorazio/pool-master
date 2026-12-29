/**
 * The player rating job (#2028): rates every roster player of a
 * sport league's current Season from their own latest completed Games (`playerRating`), and
 * stores each rating on the roster row with the Season slot it is as of. Every reader takes the
 * stored value; nothing else computes a rating.
 *
 * A player's window is their latest Games, each a Game of the team they were on at the time
 * (#2342): the team in a Game they played is the side of their stat rows. A Game they did not play
 * counts as 0 when it falls inside one team's span: between two of their Games for that team, or
 * after their last Game when that team is their current roster team. So a player traded mid-season
 * is rated on their old team's Games up to the trade and their new team's from their first Game
 * for it. A player with no Games yet is rated on their current team's Games.
 *
 * Each completed Game of a window is one of three cases:
 * - scored under the league's composite: the player's score, or 0 when they did not play;
 * - with stat rows but no scores under the composite (the league's composite changed since):
 *   counted 0 for now, and the Game is queued for scoring, whose write rates the league again;
 * - with no stat rows at all: missing history, counted 0, and the team's
 *   PLAYER_RATING_HISTORY_MISSING finding of the team the player was on is raised. A run that
 *   finds none resolves it.
 * A window shorter than the profile's count fills the rest with the position's baseline; an empty
 * one is rated at the baseline and has nothing missing.
 *
 * The reads are a fixed set however many teams, players and Games the league has.
 */

import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type { PlayerRatingRepository, RatingGameScores, RatingPlayerSide, RatingWrite } from '@poolmaster/shared/db';
import {
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  playerRating,
  syncsOnSchedule,
  type ProviderSyncFindingRaise,
} from '@poolmaster/shared/domain';
import { DomainEventType } from '../domain-events/domain-event';
import type { DomainEvents } from '../domain-events/domain-events';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import type { RatingFacts, RatingRosterRow, RatingWeekSlot, RatingWindowGame } from './rating-facts-reader';

export interface PlayerRatingServiceDeps {
  /** What a league's players are rated by. */
  facts: RatingFacts;
  ratings: Pick<PlayerRatingRepository, 'writeRatings'>;
  /** The ratings write's follow-ups: Games unscored under the composite are scored. */
  domainEvents: Pick<DomainEvents, 'collect'>;
  findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveOfLeague'>;
  now: Clock;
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

  /**
   * Works out the rating of every player on a sport league's rosters from their latest Games and
   * stores the ones that changed, for the league's rating job. Queues scoring for Games not scored
   * yet and raises a finding for each team with a Game in the rating window that has no stats.
   * Answers why it skipped a league it cannot rate.
   */
  async rateLeague(sportLeagueId: string): Promise<RateLeagueResult> {
    const league = await this.deps.facts.findLeague(sportLeagueId);
    if (league === null) return { ...NOTHING, skipped: 'NO_LEAGUE' };
    const { ratingProfile, currentSeasonId, platformScoringProfileId } = league;
    if (ratingProfile === null) return { ...NOTHING, skipped: 'NO_RATING_PROFILE' };
    if (currentSeasonId === null) return { ...NOTHING, skipped: 'NO_CURRENT_SEASON' };
    if (platformScoringProfileId === null) {
      this.deps.logger?.warn({ sportLeagueId }, 'Skipped rating a league with a rating profile but no scoring profile');
      return { ...NOTHING, skipped: 'NO_SCORING_PROFILE' };
    }

    const [asOfSeasonSlotId, { rosterRows, windowByRow, gameIdsWithStats, scores }] = await Promise.all([
      this.deps.facts.findAsOfSeasonSlotId(sportLeagueId),
      this.readWindows({ sportLeagueId, currentSeasonId, platformScoringProfileId, gamesCounted: ratingProfile.gamesCounted }),
    ]);

    // Games with stats but no scores under the composite: scored again, by event.
    const unscoredByEvent = new Map<string, Set<string>>();
    const missingTeams = new Set<string>();
    for (const window of windowByRow.values()) {
      for (const { game, teamId } of window) {
        if (!gameIdsWithStats.has(game.sportEventRoundMatchGameId)) {
          missingTeams.add(teamId);
        } else if (!scores.gameIdsScored.has(game.sportEventRoundMatchGameId)) {
          unscoredByEvent.set(game.sportEventId, (unscoredByEvent.get(game.sportEventId) ?? new Set()).add(game.sportEventRoundMatchGameId));
        }
      }
    }

    const writes: RatingWrite[] = [];
    for (const row of rosterRows) {
      const window = windowByRow.get(row.rosterRowId) ?? [];
      const rating = playerRating({
        scores: window.map(({ game }) => scores.scoreByGameAndPlayer.get(game.sportEventRoundMatchGameId)?.get(row.participantId) ?? 0),
        baselineRating: row.baselineRating,
        profile: ratingProfile,
      });
      if (ratingChanged(row, rating, asOfSeasonSlotId)) writes.push({ rosterRowId: row.rosterRowId, rating });
    }
    const ratedAt = this.now();
    const boxScores = missingTeams.size === 0 ? null : await this.deps.facts.findBoxScoreProvider(sportLeagueId);
    const followUps = await this.deps.domainEvents.collect({
      type: DomainEventType.PLAYER_RATINGS_WRITTEN,
      sportLeagueId,
      unscoredGames: [...unscoredByEvent].map(([sportEventId, gameIds]) => ({ sportEventId, sportEventRoundMatchGameIds: [...gameIds] })),
      // A missing history is read from the league's provider only when the app starts its syncs: an
      // on-load provider's box scores come with its loaded documents (#3393).
      missingHistoryProviderCode: boxScores !== null && syncsOnSchedule(boxScores.syncStart) ? boxScores.providerCode : null,
      asOfSeasonSlotId,
      ratedAt,
    });
    await this.deps.ratings.writeRatings({ writes, ratingAsOfSeasonSlotId: asOfSeasonSlotId, ratedAt, jobs: followUps.jobs });
    followUps.queued();

    await this.deps.findings.raise([...missingTeams].map((participantId): ProviderSyncFindingRaise => ({
      kind: ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId,
      sportEventId: null,
      providerId: null,
      providerValue: null,
      providerValueName: null,
      participantId,
    })));
    await this.deps.findings.resolveOfLeague({
      kind: ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING,
      sportLeagueId,
      exceptParticipantIds: [...missingTeams],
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
   * backfill reads. They come player by player, each player's newest first, so the first is one
   * player's newest missing Game, not the league's. The windows are the ones `rateLeague` rates by;
   * empty for a league it would skip.
   */
  async findMissingWindowGames(sportLeagueId: string): Promise<RatingWindowGame[]> {
    const league = await this.deps.facts.findLeague(sportLeagueId);
    if (league?.ratingProfile == null || league.currentSeasonId === null || league.platformScoringProfileId === null) return [];
    const { windowByRow, gameIdsWithStats } = await this.readWindows({
      sportLeagueId,
      currentSeasonId: league.currentSeasonId,
      platformScoringProfileId: league.platformScoringProfileId,
      gamesCounted: league.ratingProfile.gamesCounted,
    });
    const missing = new Map<string, RatingWindowGame>();
    for (const window of windowByRow.values()) {
      for (const { game } of window) {
        if (!gameIdsWithStats.has(game.sportEventRoundMatchGameId)) missing.set(game.sportEventRoundMatchGameId, game);
      }
    }
    return [...missing.values()];
  }

  /**
   * The Season slots the league's rating windows still need Games from (#2030, 26.4), newest week
   * first: while any roster row's window holds fewer Games than the profile counts, each slot of
   * the current or the previous Season matched by calendar week whose rule week (#2142) has ended
   * and that is not yet COMPLETED or CANCELLED, with its event where it has one. None once every
   * window is full, and none for a league `rateLeague` would skip. The events sync makes an
   * unreleased event for the newest slot with none, and reads the Games and scores of the newest
   * slot whose event has not completed it, so the windows fill slot by slot, newest first; a slot
   * needs no dates to be named. The windows are the ones `rateLeague` rates by: nothing else works
   * out a team's last Games.
   *
   * A row that can never fill its window (a rookie, a player back from a season-long injury) keeps
   * every such slot named, so the list is bounded only by the two Seasons' calendar weeks (about 50
   * for the NBA). Its reader bounds the cost: the events sync makes one slot's event a sync, the
   * newest, and asks again on the next.
   */
  async windowSlotsNeeded(sportLeagueId: string): Promise<RatingWeekSlot[]> {
    const league = await this.deps.facts.findLeague(sportLeagueId);
    if (league?.ratingProfile == null || league.currentSeasonId === null || league.platformScoringProfileId === null) return [];
    const { gamesCounted } = league.ratingProfile;
    const [{ rosterRows, windowByRow }, slots] = await Promise.all([
      this.readWindows({ sportLeagueId, currentSeasonId: league.currentSeasonId, platformScoringProfileId: league.platformScoringProfileId, gamesCounted }),
      this.deps.facts.findUnfilledWeekSlots(sportLeagueId, league.currentSeasonId),
    ]);
    if (!rosterRows.some((row) => (windowByRow.get(row.rosterRowId)?.length ?? 0) < gamesCounted)) return [];
    const now = this.now();
    return slots
      .filter((slot) => slot.week.endsAt <= now)
      .sort((left, right) => right.week.startsAt.getTime() - left.week.startsAt.getTime() || left.seasonSlotId.localeCompare(right.seasonSlotId));
  }

  /** Each roster row's window of the current Season and the one before, by row, the Games with stat rows, and the window Games' scores. */
  private async readWindows(input: { sportLeagueId: string; currentSeasonId: string; platformScoringProfileId: string; gamesCounted: number }) {
    const [rosterRows, { games, playerSides }] = await Promise.all([
      this.deps.facts.findRosterRows(input.sportLeagueId, input.currentSeasonId),
      this.deps.facts.findWindowGames(input.sportLeagueId, input.currentSeasonId),
    ]);
    const teamByPlayerAndGame = playedTeams(games, playerSides);
    const gameIdsWithStats: ReadonlySet<string> = new Set(playerSides.map((row) => row.sportEventRoundMatchGameId));
    const windowByRow = new Map(rosterRows.map((row) => [
      row.rosterRowId,
      playerWindow({ games, gameIdsWithStats, teamByGame: teamByPlayerAndGame.get(row.participantId), currentTeamId: row.teamId, gamesCounted: input.gamesCounted }),
    ]));
    const windowGameIds = [...new Set([...windowByRow.values()].flatMap((window) => window.map(({ game }) => game.sportEventRoundMatchGameId)))];
    const scores: RatingGameScores = windowGameIds.length === 0
      ? { gameIdsScored: new Set<string>(), scoreByGameAndPlayer: new Map<string, Map<string, number>>() }
      : await this.deps.facts.findGameScores(windowGameIds, input.platformScoringProfileId);
    return { rosterRows, windowByRow, gameIdsWithStats, scores };
  }

  private now(): Date {
    return this.deps.now();
  }
}

/** One Game of a player's window, with the team they were on in it. */
interface WindowEntry {
  game: RatingWindowGame;
  teamId: string;
}

/** The team each player played for in each Game they have stat rows in: the team holding their rows' side. */
function playedTeams(games: readonly RatingWindowGame[], playerSides: readonly RatingPlayerSide[]): Map<string, Map<string, string>> {
  const teamBySide = new Map(games.map((game) => [game.sportEventRoundMatchGameId, new Map(game.sides.map((side) => [side.sportEventRoundMatchSideId, side.teamId]))]));
  const teamByPlayerAndGame = new Map<string, Map<string, string>>();
  for (const row of playerSides) {
    const teamId = teamBySide.get(row.sportEventRoundMatchGameId)?.get(row.sportEventRoundMatchSideId);
    if (teamId === undefined) continue;
    const played = teamByPlayerAndGame.get(row.participantId) ?? new Map<string, string>();
    teamByPlayerAndGame.set(row.participantId, played.set(row.sportEventRoundMatchGameId, teamId));
  }
  return teamByPlayerAndGame;
}

/**
 * A player's window: their latest `gamesCounted` Games, newest first, from Games given newest
 * first, each a Game of the team they were on at the time. With no Games of their own, their
 * current team's Games.
 *
 * A Game with no box score at all is not known to be one they missed, so it counts for the team of
 * their nearest Game on either side (after their last Game, their current team in its place)
 * until its box score arrives and settles it: the backfill reads the Games a window needs.
 */
function playerWindow(input: {
  games: readonly RatingWindowGame[];
  gameIdsWithStats: ReadonlySet<string>;
  /** The team of each Game the player has stat rows in; undefined for a player with none. */
  teamByGame: ReadonlyMap<string, string> | undefined;
  currentTeamId: string;
  gamesCounted: number;
}): WindowEntry[] {
  const { games, gameIdsWithStats, teamByGame, currentTeamId, gamesCounted } = input;
  const window: WindowEntry[] = [];
  if (teamByGame === undefined) {
    for (const game of games) {
      if (window.length === gamesCounted) break;
      if (hasTeam(game, currentTeamId)) window.push({ game, teamId: currentTeamId });
    }
    return window;
  }
  // The team of the player's nearest Game strictly older than each one.
  const olderTeams: (string | undefined)[] = [];
  let older: string | undefined;
  for (const game of [...games].reverse()) {
    olderTeams.unshift(older);
    older = teamByGame.get(game.sportEventRoundMatchGameId) ?? older;
  }
  let newer: string | undefined;
  for (const [index, game] of games.entries()) {
    if (window.length === gamesCounted) break;
    const played = teamByGame.get(game.sportEventRoundMatchGameId);
    const teamIds = played !== undefined
      ? [played]
      : gameIdsWithStats.has(game.sportEventRoundMatchGameId)
        ? [spanTeam(newer, olderTeams[index], currentTeamId)]
        : [newer ?? currentTeamId, olderTeams[index]];
    if (played !== undefined) newer = played;
    const teamId = teamIds.find((candidate) => candidate !== undefined && hasTeam(game, candidate));
    if (teamId !== undefined) window.push({ game, teamId });
  }
  return window;
}

/**
 * The team whose span holds a Game the player did not play, from the teams of their nearest Games
 * either side: the same team on both sides, or, after their last Game, their current team when
 * that Game was for it. A Game between two teams, or before their first Game, is in no span.
 */
function spanTeam(newerTeamId: string | undefined, olderTeamId: string | undefined, currentTeamId: string): string | undefined {
  if (newerTeamId === undefined) return olderTeamId === currentTeamId ? currentTeamId : undefined;
  return newerTeamId === olderTeamId ? newerTeamId : undefined;
}

function hasTeam(game: RatingWindowGame, teamId: string): boolean {
  return game.sides.some((side) => side.teamId === teamId);
}

function ratingChanged(row: RatingRosterRow, rating: number, asOfSeasonSlotId: string | null): boolean {
  return row.rating !== rating || row.ratingAsOfSeasonSlotId !== asOfSeasonSlotId;
}
