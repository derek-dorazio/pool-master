import type { WeekPollReader } from '@poolmaster/shared/db';
import type { SeasonSlotPoll } from '@poolmaster/shared/domain';
import { LeaguePollSizes } from '../../packages/core-api/src/modules/sport-catalog/league-poll-sizes';
import type { WeekPollRead } from '../../packages/core-api/src/modules/events/week-poll-sync';

/**
 * A week's stored polls as a ranked pick'em reads them (#2165), held in the test: `polls` for the
 * events asked about. No poll by default, as every league but one with a weekly poll has.
 */
export function weekPollsOf(polls: readonly SeasonSlotPoll[] = []): WeekPollReader {
  return {
    findForEvents: async () => [...polls],
    findPolledSeasonSlotIds: async (ids) => new Set(polls.map((poll) => poll.seasonSlotId).filter((id) => ids.includes(id))),
    findWeekPolls: async () => new Map(),
  };
}

/** No week has a poll (#2165): every pick'em picks every game. */
export const NO_POLLS: WeekPollReader = weekPollsOf();

/** The provider league a test's sport league is synced to, in `leaguePollSizesOf`. */
const providerLeagueOf = (sportLeagueId: string): string => `provider-league-of-${sportLeagueId}`;

/**
 * The real poll size reader (#3975) over the two owners' answers held in the test: each sport
 * league in `sizes` syncs its events from a provider league of its own whose poll ranks that many
 * teams, and a Season in `seasonLeagues` belongs to the sport league it names. A league not named
 * has no poll, as most have.
 */
export function leaguePollSizesOf(sizes: Readonly<Record<string, number>> = {}, seasonLeagues: Readonly<Record<string, string>> = {}): LeaguePollSizes {
  return new LeaguePollSizes({
    sportLeagues: { findEventsProviderLeagueIds: async (ids) => new Map(ids.flatMap((id) => (id in sizes ? [[id, providerLeagueOf(id)] as const] : []))) },
    seasons: {
      findEventsProviderLeagueIdOfSeason: async (seasonId) => {
        const sportLeagueId = new Map(Object.entries(seasonLeagues)).get(seasonId);
        return sportLeagueId !== undefined && sportLeagueId in sizes ? providerLeagueOf(sportLeagueId) : null;
      },
    },
    providers: {
      findPollRankCounts: async (ids) => new Map(Object.entries(sizes).flatMap(([sportLeagueId, size]) => (ids.includes(providerLeagueOf(sportLeagueId)) ? [[providerLeagueOf(sportLeagueId), size] as const] : []))),
    },
  });
}

/**
 * The real poll size reader (#3975) for a test that asks by Season: every Season's league syncs
 * its events from one provider league, whose poll ranks `size` teams (null: it sends no poll).
 * `seasonRead` is the sport catalog's read of the Season, for a test that asserts it was not made.
 */
export function seasonPollSizeOf(size: number | null): { pollSizes: LeaguePollSizes; seasonRead: jest.Mock<Promise<string>, [string]> } {
  const providerLeagueId = 'provider-league-of-every-season';
  const seasonRead = jest.fn(async (_sportLeagueSeasonId: string) => providerLeagueId);
  const pollSizes = new LeaguePollSizes({
    sportLeagues: { findEventsProviderLeagueIds: async () => new Map() },
    seasons: { findEventsProviderLeagueIdOfSeason: seasonRead },
    providers: { findPollRankCounts: async () => new Map(size === null ? [] : [[providerLeagueId, size]]) },
  });
  return { pollSizes, seasonRead };
}

/** No league's feed sends a poll (#2165): no ranked pick'em is offered anywhere. */
export const NO_POLL_SIZES: LeaguePollSizes = leaguePollSizesOf();

/** A league events sync's polls for a league whose feed sends none (#2165): nothing read, nothing written. */
export const NO_WEEK_POLLS = {
  read: async (_sportLeagueId: string, _provider: unknown, season: { id: string }): Promise<WeekPollRead> => ({ sportLeagueSeasonId: season.id, pollRankCount: null, ask: [], notWaitingSeasonSlotIds: [], answers: [] }),
  write: async () => ({ rows: [] }),
};
