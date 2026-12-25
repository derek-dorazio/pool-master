import type { PollRankReader } from '@poolmaster/shared/db';
import type { SeasonSlotPoll } from '@poolmaster/shared/domain';
import type { WeekPollRead } from '../../packages/core-api/src/modules/events/week-poll-sync';

/**
 * A week's stored polls as a ranked pick'em reads them (#2165), held in the test: `polls` for the
 * events asked about, and each league's poll size in `counts`. No poll and no poll size by default,
 * as every league but one with a weekly poll has.
 */
export function pollRanksOf(polls: readonly SeasonSlotPoll[] = [], counts: Readonly<Record<string, number>> = {}): PollRankReader {
  return {
    findPollRankCounts: async (ids) => new Map(Object.entries(counts).filter(([id]) => ids.includes(id))),
    findPollRankCountOfSeason: async () => null,
    findPollRankCountOfProviderLeague: async () => null,
    findUnfinishedRankedContests: async () => [],
    findForEvents: async () => [...polls],
    findPolledSeasonSlotIds: async (ids) => new Set(polls.map((poll) => poll.seasonSlotId).filter((id) => ids.includes(id))),
    findWeekPolls: async () => new Map(),
    findRankedWeeksPastRemoval: async () => new Set(),
  };
}

/** No league sends a poll, and no week has one (#2165): every pick'em picks every game. */
export const NO_POLLS: PollRankReader = pollRanksOf();

/** A league events sync's polls for a league whose feed sends none (#2165): nothing read, nothing written. */
export const NO_WEEK_POLLS = {
  read: async (_sportLeagueId: string, _provider: unknown, season: { id: string }): Promise<WeekPollRead> => ({ sportLeagueSeasonId: season.id, pollRankCount: null, ask: [], notWaitingSeasonSlotIds: [], answers: [] }),
  write: async () => ({ rows: [] }),
};
