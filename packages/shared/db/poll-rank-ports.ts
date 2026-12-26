/**
 * The port for a week's stored poll (#2165): what a ranked pick'em reads of each week's poll, and
 * which leagues' feeds send one. The poll's rows are written once, by the events sync.
 */
import type { AdminOverrideSyncEffect, SeasonSlotPoll } from '../domain';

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
  /**
   * Which of these Season slots hold a stored poll: the weeks the events sync no longer asks for one. One read.
   * Don't use for: whether a week's poll can still be removed (`findRankedWeeksPastRemoval`).
   */
  findPolledSeasonSlotIds(seasonSlotIds: readonly string[]): Promise<Set<string>>;
  /**
   * The stored poll of each of these Season slots, each team by our participant with its rank
   * (#3898): what a root admin's fill holds, and what the feed's poll is compared with. A slot with
   * no poll has no entry. One read.
   */
  findWeekPolls(seasonSlotIds: readonly string[]): Promise<Map<string, WeekPollWrite['ranks']>>;
  /**
   * Which of these Season slots a ranked pick'em (`rankedTopN` set) runs on that has locked by
   * `now` or holds an entry (#3898): a week whose poll its contests have been played or picked on,
   * so a root admin's poll fill there can no longer be removed. One read, by each week's Season and
   * slot, the keys a contest's covered slot is indexed by.
   * Due: a ranked contest's covered slot lock passes (#3078): the lock is a time no status holds, and the week's poll fill stops being removable then.
   * Don't use for: whether a week holds a poll (`findPolledSeasonSlotIds`).
   */
  findRankedWeeksPastRemoval(weeks: ReadonlyArray<{ sportLeagueSeasonId: string; seasonSlotId: string }>, now: Date): Promise<Set<string>>;
}

/** A week's poll to store (#2165): each ranked team, by our participant, with its rank (1 best). */
export interface WeekPollWrite {
  seasonSlotId: string;
  ranks: readonly { participantId: string; rank: number }[];
}

/** What a poll write does to the root admins' poll fills it meets (#3898), in the same transaction: closes or holds each. */
export interface WeekPollFillEffects {
  at: Date;
  effects: readonly AdminOverrideSyncEffect[];
}

/**
 * The one writer of a week's poll (#2165): the events sync's, and a root admin's fill (#3898), each
 * in its unit of work under the Season's lock. A poll is written once, whole, and never changed or
 * added to; a removed fill clears it whole.
 */
export interface PollRankWriter {
  /**
   * Stores each week's poll whose slot holds none, every rank of every poll in one statement, and
   * applies `fills` to the poll fills the write met; answers the Season slots stored. A poll with
   * no rank, or for a slot that already holds one, is not written. The database's
   * one-row-per-slot-and-team key holds a second write of the same team out.
   */
  writeWeekPolls(polls: readonly WeekPollWrite[], fills: WeekPollFillEffects): Promise<string[]>;
  /**
   * Takes the rows of the ranked pick'ems (`rankedTopN` set) the week runs on, in id order (#3908):
   * the lock a new entry takes on its contest, so a removed fill's clear and a first entry on the
   * week wait for each other. Taken after the Season's, in the lock order (`architecture-rules.md` §5).
   */
  lockRankedContestsOfWeek(week: { sportLeagueSeasonId: string; seasonSlotId: string }): Promise<void>;
  /** Deletes the week's poll, every rank of it (#3898): a root admin's removed fill, which leaves the week waiting again. */
  clearWeekPoll(seasonSlotId: string): Promise<void>;
}
