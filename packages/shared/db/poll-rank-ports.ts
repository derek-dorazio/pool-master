/**
 * The port for a week's stored poll (#2165): what a ranked pick'em reads of each week's poll, and
 * which leagues' feeds send one. The poll's rows are written once, by the events sync.
 */
import type { BackgroundJobRequest, SeasonSlotPoll } from '../domain';

/** A ranked pick'em contest of a sport league not yet final (set up, open or live), as the provider switch gate names it (#2567). */
export interface UnfinishedRankedContest {
  id: string;
  name: string;
  rankedTopN: number;
}

export interface PollRankReader {
  /**
   * How many teams each league's weekly poll ranks (`ProviderLeague.pollRankCount` of its selected
   * provider league), for the leagues asked about whose feed sends a poll; a league that sends
   * none is left out. One read however many.
   */
  findPollRankCounts(sportLeagueIds: readonly string[]): Promise<Map<string, number>>;
  /** How many teams the weekly poll of the Season's league ranks, as `findPollRankCounts`; null when it sends none. */
  findPollRankCountOfSeason(sportLeagueSeasonId: string): Promise<number | null>;
  /** How many teams a provider league's weekly poll ranks (`ProviderLeague.pollRankCount`); null when it sends none (#2567). */
  findPollRankCountOfProviderLeague(providerLeagueId: string): Promise<number | null>;
  /**
   * The sport league's pick'em contests not yet final (set up, open or live) that count only ranked
   * games (`rankedTopN` set), each with its top N (#2567): the contests whose weeks wait on the
   * league's poll. A set up one counts too: opening it does not check its top N again.
   */
  findUnfinishedRankedContests(sportLeagueId: string): Promise<UnfinishedRankedContest[]>;
  /**
   * The stored polls of the events' Season slots, each team ranked by its row in the slot's
   * event's field: a ranked team not in that field plays no game of the week and is left out. A
   * slot with no poll yet has no entry. One read however many events.
   */
  findForEvents(sportEventIds: readonly string[]): Promise<SeasonSlotPoll[]>;
  /** Which of these Season slots hold a stored poll: the weeks the events sync no longer asks for one. One read. */
  findPolledSeasonSlotIds(seasonSlotIds: readonly string[]): Promise<Set<string>>;
}

/** A week's poll to store (#2165): each ranked team, by our participant, with its rank (1 best). */
export interface WeekPollWrite {
  seasonSlotId: string;
  ranks: readonly { participantId: string; rank: number }[];
}

/**
 * The one writer of a week's poll (#2165), the events sync's, in its unit of work under the
 * Season's lock. A poll is written once, whole, and never changed or added to.
 */
export interface PollRankWriter {
  /**
   * Stores each week's poll whose slot holds none, every rank of every poll in one statement, with
   * the jobs `followUps` gives for the weeks stored, in the same transaction; answers the Season
   * slots stored. A poll with no rank, or for a slot that already holds one, is not written. The
   * database's one-row-per-slot-and-team key holds a second write of the same team out.
   */
  writeWeekPolls(polls: readonly WeekPollWrite[], followUps: (storedSeasonSlotIds: readonly string[]) => readonly BackgroundJobRequest[]): Promise<string[]>;
}
