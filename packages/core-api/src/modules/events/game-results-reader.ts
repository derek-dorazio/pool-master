/**
 * A Game's score as the rest of the app asks about it (#3964, #4052): the results of one slot of
 * one event, of one match, or of the Games a row or a route names. The scores are facts of the event, so this reader
 * owns the questions about them, beside the event games reader, which answers everything about the
 * games that needs no score.
 *
 * A score is read only for play under way, for settling it, and for a Game a row names. A settled
 * week, event or contest never asks here: what its picks and entries came to was saved when it
 * settled, and its board reads that (`ContestEntrySlotStandingRepository`'s settled reads). No
 * method answers for a season or for several events.
 */

import type { SlotResultsBatchRepository, SportEventRoundMatchRepository } from '@poolmaster/shared/db';
import { atMostOne, type GameResult, type SportEventRoundMatchGame, type SportEventRoundMatchResults } from '@poolmaster/shared/domain';
import { BatchedRead } from '../../core/batched-read';

/** What a contest's leaderboard asks of the scores: one slot's while it is played, and one match's. */
export interface LeaderboardResultsReads {
  /**
   * One event's matches in one Season slot with their results, in round and match-number order.
   * Called by the pick'em and survivor boards for a week being played, and by settlement for the
   * pick'em week it settles.
   *
   * Don't use for: a settled week (its board reads what settlement saved); who won, or who is out
   * (`EventGamesReads.slotShapes`, `eventShapes`); kickoffs (`slotSchedules`); a whole event.
   */
  slotResults(sportEventId: string, seasonSlotId: string): Promise<SportEventRoundMatchResults[]>;
  /**
   * One match with every Game of it and their results (#4195); null when there is no such match.
   * Called by a bracket, live and at settlement, for the combined score of its tiebreaker match
   * once it is played.
   *
   * Don't use for: a named Game (`gameResult`); a slot's matches (`slotResults`); a match found by
   * walking an event.
   */
  matchResults(sportEventRoundMatchId: string): Promise<SportEventRoundMatchResults | null>;
}

export interface GameResultsReads extends LeaderboardResultsReads {
  /**
   * The named Game's result with its match's shape; null when there is no such Game. The id comes
   * from the caller's own row, or its route. Called by a squares contest's board and settlement,
   * whose row names its Game, and by a root admin's entry of a side's line.
   *
   * Don't use for: a Game found by walking an event; a Game's lock (`EventGamesReads.gameLocks`);
   * a score shown without its match (`eventGameResult`).
   */
  gameResult(gameId: string): Promise<GameResult | null>;
  /**
   * One Game of one event with its sides' scores, and nothing of its match; null when the event has
   * no such Game. Called by the route that answers one Game's result (`getGameResult`, #4177).
   *
   * Don't use for: a Game with its match, its sides or its slot (`gameResult`); a Game's status or
   * kickoff (`EventGamesReads.scheduledGames`).
   */
  eventGameResult(sportEventId: string, gameId: string): Promise<SportEventRoundMatchGame | null>;
  /**
   * `gameResult` for the Games several rows name, in id order; an id with no Game leaves nothing. One
   * statement however many ids. Called by the overrides of a side's score or period scores, whose
   * rows name their Games (#4052).
   *
   * Don't use for: ids gathered by walking an event; a kickoff or a status (`EventGamesReads.scheduledGames`).
   */
  gameResults(gameIds: readonly string[]): Promise<GameResult[]>;
  /**
   * Whether any Game of one round holds a period score, so the round has begun though its games'
   * statuses may not say so yet. Called by the bracket service before it places a reseeded round (#4052).
   *
   * Don't use for: a round's results; whether a round is final (its matches' shape says it).
   */
  roundHoldsPeriodScore(sportEventId: string, roundNumber: number): Promise<boolean>;
  /**
   * The named matches with every Game of them and their results; an id with no match leaves nothing.
   * One statement however many ids. Called for the decided series whose Games' scores overrides
   * hold (#4622): whether a Game's score is part of the total the slot's tiebreakers were measured
   * against is decided over all its series' Games.
   *
   * Don't use for: one match (`matchResults`); a named Game (`gameResults`); a single game's match,
   * whose shape says all of it.
   */
  resultsOfMatches(sportEventRoundMatchIds: readonly string[]): Promise<SportEventRoundMatchResults[]>;
  /**
   * `slotResults` and `matchResults` for one fan-out over many contests' leaderboards (#1315): the
   * slots, or the matches, asked for together are read in one statement, each asker given its own. Build one for a fan-out and let
   * it go with it.
   *
   * Don't use for: one contest's leaderboard, or settling one (use `slotResults` or `matchResults`).
   */
  batchedForLeaderboards(): LeaderboardResultsReads;
}

export interface GameResultsReaderDeps {
  matches: Pick<SportEventRoundMatchRepository, 'findResultsInSeasonSlot' | 'findMatchResults' | 'findResultsByGameIds' | 'findGameInEvent' | 'roundHoldsPeriodScore'>;
  /** The one statement over several slots, for `batchedForLeaderboards` alone, or over several matches. */
  slotsBatch: SlotResultsBatchRepository;
}

export class GameResultsReader implements GameResultsReads {
  constructor(private readonly deps: GameResultsReaderDeps) {}

  async slotResults(sportEventId: string, seasonSlotId: string): Promise<SportEventRoundMatchResults[]> {
    return this.deps.matches.findResultsInSeasonSlot(sportEventId, seasonSlotId);
  }

  async matchResults(sportEventRoundMatchId: string): Promise<SportEventRoundMatchResults | null> {
    return this.deps.matches.findMatchResults(sportEventRoundMatchId);
  }

  async gameResult(gameId: string): Promise<GameResult | null> {
    return atMostOne(await this.deps.matches.findResultsByGameIds([gameId]), 'a named Game') ?? null;
  }

  async eventGameResult(sportEventId: string, gameId: string): Promise<SportEventRoundMatchGame | null> {
    return this.deps.matches.findGameInEvent(sportEventId, gameId);
  }

  async gameResults(gameIds: readonly string[]): Promise<GameResult[]> {
    return this.deps.matches.findResultsByGameIds(gameIds);
  }

  async resultsOfMatches(sportEventRoundMatchIds: readonly string[]): Promise<SportEventRoundMatchResults[]> {
    return sportEventRoundMatchIds.length === 0 ? [] : this.deps.slotsBatch.findResultsOfMatches(sportEventRoundMatchIds);
  }

  async roundHoldsPeriodScore(sportEventId: string, roundNumber: number): Promise<boolean> {
    return this.deps.matches.roundHoldsPeriodScore(sportEventId, roundNumber);
  }

  batchedForLeaderboards(): LeaderboardResultsReads {
    const slots = new BatchedRead(async (asks: readonly { sportEventId: string; seasonSlotId: string }[]) => {
      const matches = await this.deps.slotsBatch.findResultsOfSlots(asks);
      return asks.map((ask) => matches.filter((match) => match.sportEventId === ask.sportEventId && match.slot.seasonSlotId === ask.seasonSlotId));
    });
    const byMatch = new BatchedRead(async (matchIds: readonly string[]) => {
      const matches = new Map((await this.deps.slotsBatch.findResultsOfMatches(matchIds)).map((match) => [match.id, match]));
      return matchIds.map((matchId) => matches.get(matchId) ?? null);
    });
    return {
      slotResults: (sportEventId, seasonSlotId) => slots.load({ sportEventId, seasonSlotId }),
      matchResults: (sportEventRoundMatchId) => byMatch.load(sportEventRoundMatchId),
    };
  }
}
