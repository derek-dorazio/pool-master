/**
 * A Game's score as the rest of the app asks about it (#3964, #4052): the results of one slot of
 * one event, of the Games a row names, or of the one match an edit changed. The scores are facts of the event, so this reader
 * owns the questions about them, beside the event games reader, which answers everything about the
 * games that needs no score.
 *
 * A score is read only for play under way, for settling it, and for a Game a row names. A settled
 * week, event or contest never asks here: what its picks and entries came to was saved when it
 * settled, and its board reads that (`ContestEntrySlotStandingRepository`'s settled reads). No
 * method answers for a season or for several events.
 */

import type { SlotResultsBatchRepository, SportEventRoundMatchRepository } from '@poolmaster/shared/db';
import { atMostOne, type GameResult, type SportEventRoundMatchResults } from '@poolmaster/shared/domain';
import { BatchedRead } from '../../core/batched-read';

/** What a contest's leaderboard asks of the scores: one slot's, while it is played. */
export interface LeaderboardResultsReads {
  /**
   * One event's matches in one Season slot with their results, in round and match-number order.
   * Called by the pick'em and survivor boards for a week being played, by settlement for the
   * pick'em week it settles, and by a bracket, live and at settlement, for its final's combined
   * score once the final is played.
   *
   * Don't use for: a settled week (its board reads what settlement saved); who won, or who is out
   * (`EventGamesReads.slotShapes`, `eventShapes`); kickoffs (`slotSchedules`); a whole event.
   */
  slotResults(sportEventId: string, seasonSlotId: string): Promise<SportEventRoundMatchResults[]>;
}

export interface GameResultsReads extends LeaderboardResultsReads {
  /**
   * The named Game's result with its match's shape; null when there is no such Game. The id comes
   * from the caller's own row, or its route. Called by a squares contest's board and settlement,
   * whose row names its Game, and by a root admin's entry of a side's line.
   *
   * Don't use for: a Game found by walking an event; a Game's lock (`EventGamesReads.gameLocks`).
   */
  gameResult(gameId: string): Promise<GameResult | null>;
  /**
   * `gameResult` for the Games several rows name, in id order; an id with no Game leaves nothing. One
   * statement however many ids. Called by the overrides of a side's score or period scores, whose
   * rows name their Games (#4052).
   *
   * Don't use for: ids gathered by walking an event; a kickoff or a status (`EventGamesReads.scheduledGames`).
   */
  gameResults(gameIds: readonly string[]): Promise<GameResult[]>;
  /**
   * One match with every Game of it and their results; a match that is gone is an error, since the
   * caller holds its id. Called by a root admin's edits, whose answer is the one match changed (#4052).
   *
   * Don't use for: one Game (use `gameResult`); an event's or a slot's matches.
   */
  matchResults(sportEventRoundMatchId: string): Promise<SportEventRoundMatchResults>;
  /**
   * One event's matches with their results. Called by the event's games route (`getEventBracket`).
   *
   * Don't use for: a slot (use `slotResults`), a Game or a match (use `gameResult`, `matchResults`),
   * or any question that reads no score (the event games reader).
   */
  eventResults(sportEventId: string): Promise<SportEventRoundMatchResults[]>;
  /**
   * Whether any Game of one round holds a period score, so the round has begun though its games'
   * statuses may not say so yet. Called by the bracket service before it places a reseeded round (#4052).
   *
   * Don't use for: a round's results; whether a round is final (its matches' shape says it).
   */
  roundHoldsPeriodScore(sportEventId: string, roundNumber: number): Promise<boolean>;
  /**
   * `slotResults` for one fan-out over many contests' leaderboards (#1315): the slots asked for
   * together are read in one statement, each asker given its own. Build one for a fan-out and let
   * it go with it.
   *
   * Don't use for: one contest's leaderboard, or settling one (use `slotResults`).
   */
  batchedForLeaderboards(): LeaderboardResultsReads;
}

export interface GameResultsReaderDeps {
  matches: Pick<SportEventRoundMatchRepository, 'findResultsInSeasonSlot' | 'findResultsByGameIds' | 'findMatchResults' | 'findResultsBySportEvent' | 'roundHoldsPeriodScore'>;
  /** The one statement over several slots, for `batchedForLeaderboards` alone. */
  slotsBatch: SlotResultsBatchRepository;
}

export class GameResultsReader implements GameResultsReads {
  constructor(private readonly deps: GameResultsReaderDeps) {}

  async slotResults(sportEventId: string, seasonSlotId: string): Promise<SportEventRoundMatchResults[]> {
    return this.deps.matches.findResultsInSeasonSlot(sportEventId, seasonSlotId);
  }

  async gameResult(gameId: string): Promise<GameResult | null> {
    return atMostOne(await this.deps.matches.findResultsByGameIds([gameId]), 'a named Game') ?? null;
  }

  async gameResults(gameIds: readonly string[]): Promise<GameResult[]> {
    return this.deps.matches.findResultsByGameIds(gameIds);
  }

  async matchResults(sportEventRoundMatchId: string): Promise<SportEventRoundMatchResults> {
    const match = await this.deps.matches.findMatchResults(sportEventRoundMatchId);
    if (match === null) throw new Error(`Match ${sportEventRoundMatchId} was not found.`);
    return match;
  }

  async eventResults(sportEventId: string): Promise<SportEventRoundMatchResults[]> {
    return this.deps.matches.findResultsBySportEvent(sportEventId);
  }

  async roundHoldsPeriodScore(sportEventId: string, roundNumber: number): Promise<boolean> {
    return this.deps.matches.roundHoldsPeriodScore(sportEventId, roundNumber);
  }

  batchedForLeaderboards(): LeaderboardResultsReads {
    const slots = new BatchedRead(async (asks: readonly { sportEventId: string; seasonSlotId: string }[]) => {
      const matches = await this.deps.slotsBatch.findResultsOfSlots(asks);
      return asks.map((ask) => matches.filter((match) => match.sportEventId === ask.sportEventId && match.slot.seasonSlotId === ask.seasonSlotId));
    });
    return { slotResults: (sportEventId, seasonSlotId) => slots.load({ sportEventId, seasonSlotId }) };
  }
}
