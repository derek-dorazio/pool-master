/**
 * ProviderSeasonScheduleReader: the one place a sync reads a provider for a sport league's Season,
 * through the provider registry, handing each read the provider league and provider rows the
 * league's own read joined (#3383): the events sync its schedule (#2003), the roster sync its roster
 * (#2025), the box score sync its games' box scores (#2026), and a root admin's load of a Season's
 * playoff seeds (#2182). The sync alone gives an event its provider
 * id (#2004): there is no manual linking of an event to a provider event.
 */

import type { SportLeagueFeedSource, ProviderDefinitionMappingRepository, SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import { LeagueProviderNotResolvedError, ProviderRegistry, type LeagueProviderSource } from '../ingestion/core/provider-registry';
import { ProviderLeagueRefusedError, ProviderLeagueUnknownError, type ProviderRegularSeasonGame, type ProviderSeasonGame, type ProviderParticipant, type ProviderPlayerGameStats, type ProviderPlayoffSeed, type ProviderRosterPlayer, type SportDataProvider } from '../ingestion/core/provider-interface';
import type { ApiErrorCode } from '@poolmaster/contract';
import { ParticipantType, ProviderSyncKind, type StartWithPrecision, type CompetitionFormat, type ProviderCode, type ProviderDateSpan, type ProviderEventIdKind, type ProviderSession, type ProviderSlotPlay, type ProviderPlace, type ProviderTimedStart, type ProviderWeekPoll, type SeasonScheduleState, type Sport, type SportLeagueFeedMapping } from '@poolmaster/shared/domain';
import type { SportLeagueSyncReads } from '../sport-catalog/sport-league-sync-reader';

export class ProviderSeasonScheduleError extends Error {
  constructor(
    message: string,
    readonly code: ApiErrorCode,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = 'ProviderSeasonScheduleError';
  }
}

/** A provider event's own name, venue, location and dates, and the places its games are in, as a Season's slate lists it. */
export interface ProviderEventDetailSummary {
  /** What its id names (#2338): one of our events, or a Season's slate whose events are found by their slots. */
  idKind: ProviderEventIdKind;
  /** The feed's own name for one of our events; null for a Season's slate, which names none (#2442). */
  name: string | null;
  venue: string | null;
  /** Where it is played, as its adapter maps the feed's (#3710); null where the feed states none. */
  location: string | null;
  startDate: Date;
  /** Its end with its precision (#3570); null where the provider states none. */
  end: StartWithPrecision | null;
  providerSlots: ProviderSlotPlay[];
  /** The feed ids of the teams its games name, where the provider read games with teams (#2907). */
  teams?: readonly string[];
  /** Its sessions, where the provider lists them (#2045). */
  sessions?: ProviderSession[];
  /** How many rounds the provider lists for it (a golf tournament's), where it lists them (#2355). */
  rounds?: number;
  /** How it is decided, where the provider names it (#2430). */
  format?: CompetitionFormat;
}

export class ProviderSeasonScheduleReader {
  constructor(
    private readonly ports: { syncs: Pick<SportLeagueSyncReads, 'findFeedSource'>; definitionMappings: Pick<ProviderDefinitionMappingRepository, 'findSeasonTypes'>; seasons: Pick<SportLeagueSeasonRepository, 'findDateWindowSpan'> },
    private readonly providerRegistry: ProviderRegistry = new ProviderRegistry(),
  ) {}

  /**
   * One Season's slate, for the league's events sync (#2003): the events of the provider league its
   * selected provider mapping names (#1997), by the code the provider stamps on each, never by a
   * name, asked for by the provider's own id for the Season and the season types the league's slot
   * mappings name (#2442). The provider is asked for that league
   * alone, and a refusal of it by the provider's plan is a `PROVIDER_LEAGUE_REFUSED` error (#1797);
   * a code the provider does not read is a `PROVIDER_LEAGUE_UNKNOWN` error, with nothing read (#2005).
   * The provider is the one that mapping names (#2073): 409 SPORT_LEAGUE_NOT_SYNCED when the league
   * has no selected mapping, 409 PROVIDER_NOT_RUNNING when its provider is switched off or has no adapter here.
   */
  async listSeasonEvents(
    sportLeagueId: string,
    providerSeasonId: string,
  ): Promise<Array<ProviderEventDetailSummary & { externalId: string }>> {
    const sportLeague = await this.feedSourceOf(sportLeagueId);
    const { provider, mapping } = this.providerFor(sportLeague, ProviderSyncKind.EVENTS);
    const { providerLeague, providerLeagueCode } = mapping;
    // Only the season types the league's slot mappings name are asked for (#2442), and games no
    // place names only in the Season's date windows (#2155).
    const [seasonTypes, dateWindow] = await Promise.all([
      this.ports.definitionMappings.findSeasonTypes(mapping.id),
      this.ports.seasons.findDateWindowSpan(mapping.id, providerSeasonId),
    ]);

    const events = await provider.getUpcomingEvents(sportLeague.sport, undefined, { providerLeague, providerSeasonId, seasonTypes, dateWindow }).catch(asScheduleError);
    return events
      .filter((event) => event.providerLeagueCode === providerLeagueCode)
      .map((event) => ({
        externalId: event.externalId,
        idKind: event.idKind,
        name: event.name ?? null,
        venue: event.venue ?? null,
        location: event.location ?? null,
        startDate: event.startDate,
        end: event.end ?? null,
        providerSlots: event.providerSlots,
        ...(event.teams !== undefined && { teams: event.teams }),
        ...(event.sessions !== undefined && { sessions: event.sessions }),
        ...(event.rounds !== undefined && { rounds: event.rounds }),
        ...(event.format !== undefined && { format: event.format }),
      }));
  }

  /**
   * The timed starts of the Season's slots the events sync names by these codes (#2781), from the
   * provider league the league's events mapping names: none for no codes, or from a provider that
   * reads none, which is known by the sync's provider code before anything is read. Errors as
   * `listSeasonEvents`.
   */
  async listTimedStarts(sportLeagueId: string, providerCode: ProviderCode, providerSeasonId: string, codes: readonly string[]): Promise<ProviderTimedStart[]> {
    if (codes.length === 0 || this.providerRegistry.byCode(providerCode)?.getTimedStarts === undefined) return [];
    const sportLeague = await this.feedSourceOf(sportLeagueId);
    const { provider, mapping } = this.providerFor(sportLeague, ProviderSyncKind.EVENTS);
    if (provider.getTimedStarts === undefined) return [];
    return provider.getTimedStarts(sportLeague.sport, codes, { providerLeague: mapping.providerLeague, providerSeasonId }).catch(asScheduleError);
  }

  /**
   * The weekly polls of the Season's weeks the events sync names by these places (#2165), from the
   * provider league the league's events mapping names: one answer per place, published or not. None
   * for no places, or from a provider that reads no poll, which is known by the sync's provider code
   * before anything is read. Errors as `listSeasonEvents`: a failed read is never answered as no poll.
   */
  async listWeekPolls(sportLeagueId: string, providerCode: ProviderCode, providerSeasonId: string, places: readonly ProviderPlace[]): Promise<ProviderWeekPoll[]> {
    if (places.length === 0 || this.providerRegistry.byCode(providerCode)?.getWeekPolls === undefined) return [];
    const sportLeague = await this.feedSourceOf(sportLeagueId);
    const { provider, mapping } = this.providerFor(sportLeague, ProviderSyncKind.EVENTS);
    if (provider.getWeekPolls === undefined) return [];
    return provider.getWeekPolls(sportLeague.sport, places, { providerLeague: mapping.providerLeague, providerSeasonId }).catch(asScheduleError);
  }

  /**
   * The league's roster for one Season (#2025), from the provider league its selected mapping
   * names, asked for by the provider's own id for the Season. Errors as `listSeasonEvents`.
   */
  async listSeasonRoster(sportLeagueId: string, providerSeasonId: string): Promise<ProviderRosterPlayer[]> {
    const sportLeague = await this.feedSourceOf(sportLeagueId);
    const { provider, mapping } = this.providerFor(sportLeague, ProviderSyncKind.ROSTER);
    if (provider.getRoster === undefined) return [];
    return provider.getRoster(sportLeague.sport, { providerLeague: mapping.providerLeague, providerSeasonId }).catch(asScheduleError);
  }

  /**
   * The league's regular-season games starting in a span of one Season (#2142, slice 26.4), for
   * the first-game read: each game's start and whether it is completed, from the provider league its
   * selected mapping names, asked for by the provider's own id for the Season. None from a provider
   * that reads no regular season. Errors as `listSeasonEvents`.
   */
  async listRegularSeasonGames(sportLeagueId: string, providerSeasonId: string, span: ProviderDateSpan): Promise<ProviderRegularSeasonGame[]> {
    const sportLeague = await this.feedSourceOf(sportLeagueId);
    const { provider, mapping } = this.providerFor(sportLeague, ProviderSyncKind.EVENTS);
    if (provider.getRegularSeasonGames === undefined) return [];
    return provider.getRegularSeasonGames(sportLeague.sport, span, { providerLeague: mapping.providerLeague, providerSeasonId }).catch(asScheduleError);
  }

  /**
   * Every game of one Season at a provider league the sport league is mapped to, whether or not it
   * syncs from it yet (#2032): a provider switch's re-map reads the league it will switch to. None
   * from a provider that lists no Season's games. Errors as `listSeasonEvents`.
   */
  async listSeasonGamesAt(league: { name: string; sport: Sport }, mapping: SportLeagueFeedMapping, providerSeasonId: string): Promise<ProviderSeasonGame[]> {
    const { provider } = this.mappingProvider(league.name, mapping);
    if (provider.getSeasonGames === undefined) return [];
    return provider.getSeasonGames(league.sport, { providerLeague: mapping.providerLeague, providerSeasonId }).catch(asScheduleError);
  }

  /**
   * One Season's roster at a provider league the sport league is mapped to, whether or not it
   * syncs from it yet (#2032): a provider switch's re-map reads the league it will switch to.
   * Errors as `listSeasonEvents`.
   */
  async listSeasonRosterAt(league: { name: string; sport: Sport }, mapping: SportLeagueFeedMapping, providerSeasonId: string): Promise<ProviderRosterPlayer[]> {
    const { provider } = this.mappingProvider(league.name, mapping);
    if (provider.getRoster === undefined) return [];
    return provider.getRoster(league.sport, { providerLeague: mapping.providerLeague, providerSeasonId }).catch(asScheduleError);
  }

  /**
   * The league's teams (#2182, 10h.2c.3), for its Season team list: the provider league its selected
   * mapping names, read whole for the Season the provider's id names, with each team's conference and division codes. None for a league
   * whose participants are not teams, or whose provider reads no team list. Errors as `listSeasonEvents`.
   */
  async listLeagueTeams(sportLeagueId: string, providerSeasonId: string): Promise<ProviderParticipant[]> {
    const sportLeague = await this.feedSourceOf(sportLeagueId);
    if (sportLeague.participantType !== ParticipantType.TEAM) return [];
    const { provider, mapping } = this.providerFor(sportLeague, ProviderSyncKind.EVENTS);
    if (provider.getLeagueParticipants === undefined) return [];
    return provider.getLeagueParticipants(sportLeague.sport, { providerLeague: mapping.providerLeague, providerSeasonId }).catch(asScheduleError);
  }

  /**
   * Whether one Season's events, as the league's selected EVENTS provider lists them, are its whole
   * schedule (#2644), asked for by the provider's own id for the Season. Null from a provider that
   * does not say: no feed of a licensed vendor does, so its leagues' Seasons are stated by a root
   * admin. Errors as `listSeasonEvents`.
   */
  async readSeasonScheduleState(sportLeagueId: string, providerSeasonId: string): Promise<SeasonScheduleState | null> {
    const sportLeague = await this.feedSourceOf(sportLeagueId);
    const { provider, mapping } = this.providerFor(sportLeague, ProviderSyncKind.EVENTS);
    if (provider.getSeasonScheduleState === undefined) return null;
    return provider.getSeasonScheduleState(sportLeague.sport, { providerLeague: mapping.providerLeague, providerSeasonId }).catch(asScheduleError);
  }

  /**
   * The league's playoff seeds for one Season (#2182, 10h.2c.4), from the provider league its
   * selected mapping names, asked for by the provider's own id for the Season. Read only when a root
   * admin loads the Season's seats. None from a provider that reads no seeds. Errors as `listSeasonEvents`.
   */
  async listPlayoffSeeds(sportLeagueId: string, providerSeasonId: string): Promise<ProviderPlayoffSeed[]> {
    const sportLeague = await this.feedSourceOf(sportLeagueId);
    const { provider, mapping } = this.providerFor(sportLeague, ProviderSyncKind.EVENTS);
    if (provider.getPlayoffSeeds === undefined) return [];
    return provider.getPlayoffSeeds(sportLeague.sport, { providerLeague: mapping.providerLeague, providerSeasonId }).catch(asScheduleError);
  }

  /**
   * The league's box scores for some of its games (#2026), from the provider league its selected
   * mapping names, asked for by the provider's own ids for the games and the id their event is read
   * by (`feedEventIdOf`). Errors as `listSeasonEvents`.
   */
  async listBoxScores(sportLeagueId: string, eventReadId: string, providerGameIds: readonly string[]): Promise<ProviderPlayerGameStats[]> {
    const sportLeague = await this.feedSourceOf(sportLeagueId);
    const { provider, mapping } = this.providerFor(sportLeague, ProviderSyncKind.BOX_SCORES);
    if (provider.getBoxScores === undefined) return [];
    return provider.getBoxScores(sportLeague.sport, { providerLeague: mapping.providerLeague, eventReadId, providerGameIds }).catch(asScheduleError);
  }

  /** The league as a sync reads its provider; 404 SPORT_LEAGUE_NOT_FOUND when there is none. */
  private async feedSourceOf(sportLeagueId: string): Promise<SportLeagueFeedSource> {
    const sportLeague = await this.ports.syncs.findFeedSource(sportLeagueId);
    if (sportLeague === null) {
      throw new ProviderSeasonScheduleError(`Sport league ${sportLeagueId} was not found.`, 'SPORT_LEAGUE_NOT_FOUND', 404);
    }
    return sportLeague;
  }

  /** The provider the league's sync of `kind` reads, through that kind's mapping (#2073, #3288), as this reader's error. */
  private providerFor<M extends SportLeagueFeedMapping>(league: LeagueProviderSource<M>, kind: ProviderSyncKind): { provider: SportDataProvider; mapping: M } {
    return asReaderError(() => this.providerRegistry.forLeague(league, kind));
  }

  /** The provider of one of the league's mappings, synced from or not, as this reader's error. */
  private mappingProvider<M extends SportLeagueFeedMapping>(leagueName: string, mapping: M): { provider: SportDataProvider; mapping: M } {
    return asReaderError(() => this.providerRegistry.forMapping(leagueName, mapping));
  }
}

/** A provider that cannot be resolved, as this reader's error; anything else as it came. */
function asReaderError<T>(resolve: () => T): T {
  try {
    return resolve();
  } catch (error) {
    if (error instanceof LeagueProviderNotResolvedError) throw new ProviderSeasonScheduleError(error.message, error.code, error.statusCode);
    throw error;
  }
}

/** A provider's refusal of a league as this reader's error, and a root admin's read's (#3737); anything else as it came. */
export function asScheduleError(error: unknown): never {
  // #1797 — the provider's plan leaves this league out: say so, not "something went wrong".
  if (error instanceof ProviderLeagueRefusedError) {
    throw new ProviderSeasonScheduleError(error.message, 'PROVIDER_LEAGUE_REFUSED', 422);
  }
  // #2005 — the mapping names a league the provider does not read: nothing was read.
  if (error instanceof ProviderLeagueUnknownError) {
    throw new ProviderSeasonScheduleError(error.message, 'PROVIDER_LEAGUE_UNKNOWN', 422);
  }
  throw error;
}
