/**
 * A week's stored poll (#2165), the events owner's (#3975): the rows of
 * `SportLeagueSeasonCompetitionSlotPollRank`, written once by the events sync or a root admin's
 * fill. These two interfaces are everything code outside the events owner can ask of the poll rows:
 * the composition root builds their adapters in the events owner (`composition/owners.ts`) and
 * hands out only these. Inside the owner, the week's tiebreaker adapter also reads which teams a
 * week's poll ranks, with the slot it chooses for.
 *
 * Don't use for: how many teams a league's poll ranks, which is a fact of the league's feed, not of
 * a week's rows (`LeaguePollSizes`); or the ranked contests that run on a week, which are the
 * contests owner's (`ContestRepository.findRankedWeeksPastRemoval`, `lockRankedContestsOfWeek`).
 */
import type { AdminOverrideSyncEffect, SeasonSlotPoll } from '../domain';

export interface WeekPollReader {
  /**
   * The stored polls of the events' Season slots as a ranked pick'em reads them, each team ranked
   * by its row in the slot's event's field: a ranked team not in that field plays no game of the
   * week and is left out. A slot with no poll yet has no entry. One read of the poll rows and one
   * of the field rows they name, however many events.
   * Called by: a ranked pick'em's pick sheet, standings and settlement, and whether its weeks still
   * take picks (`slotsTakingPicks`), all of which set the week's slate from it (`rankedSlate`).
   * Don't use for: a poll by our participants, as a root admin's fill or the feed comparison holds
   * it (`findWeekPolls`); or whether a week has a poll at all (`findPolledSeasonSlotIds`).
   */
  findForEvents(sportEventIds: readonly string[]): Promise<SeasonSlotPoll[]>;
  /**
   * Which of these Season slots hold a stored poll. One read.
   * Called by: the events sync, which stops asking the provider for a week's poll once it is stored.
   * Don't use for: reading a poll's ranks (`findWeekPolls`, `findForEvents`).
   */
  findPolledSeasonSlotIds(seasonSlotIds: readonly string[]): Promise<Set<string>>;
  /**
   * The stored poll of each of these Season slots, each team by our participant with its rank,
   * best rank first (#3898). A slot with no poll has no entry. One read.
   * Called by: a root admin's poll fill (what the week holds, and what an override shows as its
   * value) and the events sync (what the feed's poll is compared with).
   * Don't use for: a ranked pick'em's slate, which needs each rank on the event's field row
   * (`findForEvents`).
   */
  findWeekPolls(seasonSlotIds: readonly string[]): Promise<Map<string, WeekPollWrite['ranks']>>;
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
export interface WeekPollWriter {
  /**
   * Stores each week's poll whose slot holds none, every rank of every poll in one statement, and
   * applies `fills` to the poll fills the write met; answers the Season slots stored. A poll with
   * no rank, or for a slot that already holds one, is not written. The database's
   * one-row-per-slot-and-team key holds a second write of the same team out.
   * Called by: the events sync's poll step and a root admin's poll fill.
   */
  writeWeekPolls(polls: readonly WeekPollWrite[], fills: WeekPollFillEffects): Promise<string[]>;
  /**
   * Deletes the week's poll, every rank of it (#3898), which leaves the week waiting again.
   * Called by: a root admin's removed or replaced poll fill.
   */
  clearWeekPoll(seasonSlotId: string): Promise<void>;
}
