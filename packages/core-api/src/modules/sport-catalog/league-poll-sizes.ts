/**
 * How many teams a sport league's weekly poll ranks (#2165): the size of the poll its feed sends,
 * which bounds a ranked pick'em's top N and a root admin's poll fill. A league whose feed sends no
 * poll has no size.
 *
 * The size is a fact of the provider league (`ProviderLeague.pollRankCount`, the providers'
 * owner), and which provider league a sport league's events sync reads is the sport catalog's. So
 * this reader asks each owner its own question and joins the two answers by id (#3975): one call
 * to each however many leagues, and no adapter reads the other owner's table.
 *
 * Don't use for: a week's stored poll or whether one has arrived (`WeekPollReader`); or the poll
 * size of a provider league a sport league is not synced to, such as the feed a switch would move
 * to (`ProviderSettingsRepository.findPollRankCounts`).
 */
import type { ProviderSettingsRepository, SportLeagueRepository, SportLeagueSeasonRepository } from '@poolmaster/shared/db';

export interface LeaguePollSizesDeps {
  sportLeagues: Pick<SportLeagueRepository, 'findEventsProviderLeagueIds'>;
  seasons: Pick<SportLeagueSeasonRepository, 'findEventsProviderLeagueIdOfSeason'>;
  providers: Pick<ProviderSettingsRepository, 'findPollRankCounts'>;
}

export class LeaguePollSizes {
  constructor(private readonly deps: LeaguePollSizesDeps) {}

  /**
   * The poll size of each of these sport leagues, by sport league id; a league whose feed sends no
   * poll, or whose events are not synced, is left out. One call to each owner however many leagues (three
   * statements), and none to the providers when no league asked about is synced.
   * Called by: contest setups and event page offers (each offer's top N bound), contest
   * creation and rules edits (refusing a top N the league's poll cannot rank), and
   * `SlotTiebreakerReader` (whether a week waits on a poll).
   * Don't use for: a caller that holds a Season and not its league (`ofSeason`).
   */
  async ofLeagues(sportLeagueIds: readonly string[]): Promise<Map<string, number>> {
    const providerLeagueOf = await this.deps.sportLeagues.findEventsProviderLeagueIds(sportLeagueIds);
    if (providerLeagueOf.size === 0) return new Map();
    const sizes = await this.deps.providers.findPollRankCounts([...new Set(providerLeagueOf.values())]);
    return new Map([...providerLeagueOf].flatMap(([sportLeagueId, providerLeagueId]) => {
      const size = sizes.get(providerLeagueId);
      return size === undefined ? [] : [[sportLeagueId, size] as const];
    }));
  }

  /**
   * The poll size of the Season's sport league; null when its feed sends no poll, its events are
   * not synced or there is no such Season. One call to each owner, and none to the providers when
   * the league is not synced.
   * Called by: the events sync's poll step and a root admin's poll fill (how many teams a week's
   * poll must rank), and a pick'em contest's view and edit (its top N bound).
   * Don't use for: several leagues at once (`ofLeagues`).
   */
  async ofSeason(sportLeagueSeasonId: string): Promise<number | null> {
    const providerLeagueId = await this.deps.seasons.findEventsProviderLeagueIdOfSeason(sportLeagueSeasonId);
    if (providerLeagueId === null) return null;
    return (await this.deps.providers.findPollRankCounts([providerLeagueId])).get(providerLeagueId) ?? null;
  }
}
