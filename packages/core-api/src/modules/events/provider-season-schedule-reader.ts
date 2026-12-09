/**
 * ProviderSeasonScheduleReader: the one place a sync reads a provider for a sport league's Season,
 * through the provider registry: the events sync its schedule (#2003), the roster sync its roster
 * (#2025), the box score sync its games' box scores (#2026), and a root admin's load of a Season's
 * playoff seeds (#2182). The sync alone gives an event its provider
 * id (#2004): there is no manual linking of an event to a provider event.
 */

import type { PrismaClient } from '@prisma/client';
import { SELECTED_PROVIDER_MAPPING_INCLUDE, toSelectedProviderMapping } from '../../adapters/prisma-sport-catalog-repositories';
import { readMappedSeasonTypes, readSeasonDateWindow } from '../../adapters/prisma-slot-provider-place';
import { LeagueProviderNotResolvedError, ProviderRegistry, type LeagueProviderSource } from '../ingestion/core/provider-registry';
import { ProviderLeagueRefusedError, ProviderLeagueUnknownError, type ProviderRegularSeasonGame, type ProviderSeasonGame, type ProviderParticipant, type ProviderPlayerGameStats, type ProviderPlayoffSeed, type ProviderRosterPlayer, type SportDataProvider } from '../ingestion/core/provider-interface';
import type { ApiErrorCode } from '@poolmaster/shared/dto';
import { ParticipantType, type CompetitionFormat, type ProviderDateSpan, type ProviderEventIdKind, type ProviderSession, type ProviderSlotPlay, type Sport, type SportLeagueProviderMapping } from '@poolmaster/shared/domain';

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

/** A provider event's own name, venue and dates, and the places its games are in, as a Season's slate lists it. */
export interface ProviderEventDetailSummary {
  /** What its id names (#2338): one of our events, or a Season's slate whose events are found by their slots. */
  idKind: ProviderEventIdKind;
  /** The feed's own name for one of our events; null for a Season's slate, which names none (#2442). */
  name: string | null;
  venue: string | null;
  startDate: Date;
  endDate: Date | null;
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
    private readonly prisma: PrismaClient,
    private readonly providerRegistry: ProviderRegistry = new ProviderRegistry(),
  ) {}

  /**
   * One Season's slate, for the league's events sync (#2003): the events of the provider league its
   * selected provider mapping names (#1997), by the code the provider stamps on each, never by a
   * name, asked for by the provider's own id for the Season and the season types the league's slot
   * mappings name (#2442). The provider is asked for that league
   * alone, and a refusal of it by the provider's plan is a `PROVIDER_LEAGUE_REFUSED` error (#1797);
   * a code the provider does not read is a `PROVIDER_LEAGUE_UNKNOWN` error, with nothing read (#2005).
   * The provider is the one that mapping names (#2073): 422 SPORT_LEAGUE_NOT_SYNCED when the league
   * has no selected mapping, 404 PROVIDER_NOT_FOUND when its provider is not running here.
   */
  async listSeasonEvents(
    sportLeagueId: string,
    providerSeasonId: string,
  ): Promise<Array<ProviderEventDetailSummary & { externalId: string }>> {
    const sportLeague = await this.prisma.sportLeague.findUnique({
      where: { id: sportLeagueId },
      include: { sport: true, ...SELECTED_PROVIDER_MAPPING_INCLUDE },
    });
    if (!sportLeague) {
      throw new ProviderSeasonScheduleError(`Sport league ${sportLeagueId} was not found.`, 'SPORT_LEAGUE_NOT_FOUND', 404);
    }
    const { provider, mapping } = this.providerFor({ name: sportLeague.name, selectedProviderMapping: toSelectedProviderMapping(sportLeague.selectedProviderMapping) });
    const providerLeagueCode = mapping.providerLeagueCode;
    // Only the season types the league's slot mappings name are asked for (#2442), and games no
    // place names only in the Season's date windows (#2155).
    const [seasonTypes, dateWindow] = await Promise.all([
      readMappedSeasonTypes(this.prisma, mapping.id),
      readSeasonDateWindow(this.prisma, mapping.id, providerSeasonId),
    ]);

    const events = await provider.getUpcomingEvents(sportLeague.sport.sport, undefined, { providerLeagueCode, providerSeasonId, seasonTypes, dateWindow }).catch(asScheduleError);
    return events
      .filter((event) => event.providerLeagueCode === providerLeagueCode)
      .map((event) => ({
        externalId: event.externalId,
        idKind: event.idKind,
        name: event.name ?? null,
        venue: event.venue ?? null,
        startDate: event.startDate,
        endDate: event.endDate ?? null,
        providerSlots: event.providerSlots,
        ...(event.teams !== undefined && { teams: event.teams }),
        ...(event.sessions !== undefined && { sessions: event.sessions }),
        ...(event.rounds !== undefined && { rounds: event.rounds }),
        ...(event.format !== undefined && { format: event.format }),
      }));
  }

  /**
   * The league's roster for one Season (#2025), from the provider league its selected mapping
   * names, asked for by the provider's own id for the Season. Errors as `listSeasonEvents`.
   */
  async listSeasonRoster(sportLeagueId: string, providerSeasonId: string): Promise<ProviderRosterPlayer[]> {
    const sportLeague = await this.prisma.sportLeague.findUnique({
      where: { id: sportLeagueId },
      include: { sport: true, ...SELECTED_PROVIDER_MAPPING_INCLUDE },
    });
    if (!sportLeague) {
      throw new ProviderSeasonScheduleError(`Sport league ${sportLeagueId} was not found.`, 'SPORT_LEAGUE_NOT_FOUND', 404);
    }
    const { provider, mapping } = this.providerFor({ name: sportLeague.name, selectedProviderMapping: toSelectedProviderMapping(sportLeague.selectedProviderMapping) });
    if (provider.getRoster === undefined) return [];
    return provider.getRoster(sportLeague.sport.sport, { providerLeagueCode: mapping.providerLeagueCode, providerSeasonId }).catch(asScheduleError);
  }

  /**
   * The league's regular-season games starting in a span of one Season (#2142, slice 26.4), for
   * the first-game read: each game's start and whether it is completed, from the provider league its
   * selected mapping names, asked for by the provider's own id for the Season. None from a provider
   * that reads no regular season. Errors as `listSeasonEvents`.
   */
  async listRegularSeasonGames(sportLeagueId: string, providerSeasonId: string, span: ProviderDateSpan): Promise<ProviderRegularSeasonGame[]> {
    const sportLeague = await this.prisma.sportLeague.findUnique({
      where: { id: sportLeagueId },
      include: { sport: true, ...SELECTED_PROVIDER_MAPPING_INCLUDE },
    });
    if (!sportLeague) {
      throw new ProviderSeasonScheduleError(`Sport league ${sportLeagueId} was not found.`, 'SPORT_LEAGUE_NOT_FOUND', 404);
    }
    const { provider, mapping } = this.providerFor({ name: sportLeague.name, selectedProviderMapping: toSelectedProviderMapping(sportLeague.selectedProviderMapping) });
    if (provider.getRegularSeasonGames === undefined) return [];
    return provider.getRegularSeasonGames(sportLeague.sport.sport, span, { providerLeagueCode: mapping.providerLeagueCode, providerSeasonId }).catch(asScheduleError);
  }

  /**
   * Every game of one Season at a provider league the sport league is mapped to, whether or not it
   * syncs from it yet (#2032): a provider switch's re-map reads the league it will switch to. None
   * from a provider that lists no Season's games. Errors as `listSeasonEvents`.
   */
  async listSeasonGamesAt(league: { name: string; sport: Sport }, mapping: SportLeagueProviderMapping, providerSeasonId: string): Promise<ProviderSeasonGame[]> {
    const { provider } = this.providerFor({ name: league.name, selectedProviderMapping: mapping });
    if (provider.getSeasonGames === undefined) return [];
    return provider.getSeasonGames(league.sport, { providerLeagueCode: mapping.providerLeagueCode, providerSeasonId }).catch(asScheduleError);
  }

  /**
   * One Season's roster at a provider league the sport league is mapped to, whether or not it
   * syncs from it yet (#2032): a provider switch's re-map reads the league it will switch to.
   * Errors as `listSeasonEvents`.
   */
  async listSeasonRosterAt(league: { name: string; sport: Sport }, mapping: SportLeagueProviderMapping, providerSeasonId: string): Promise<ProviderRosterPlayer[]> {
    const { provider } = this.providerFor({ name: league.name, selectedProviderMapping: mapping });
    if (provider.getRoster === undefined) return [];
    return provider.getRoster(league.sport, { providerLeagueCode: mapping.providerLeagueCode, providerSeasonId }).catch(asScheduleError);
  }

  /**
   * The league's teams (#2182, 10h.2c.3), for its Season team list: the provider league its selected
   * mapping names, read whole, with each team's conference and division codes. None for a league
   * whose participants are not teams, or whose provider reads no team list. Errors as `listSeasonEvents`.
   */
  async listLeagueTeams(sportLeagueId: string): Promise<ProviderParticipant[]> {
    const sportLeague = await this.prisma.sportLeague.findUnique({
      where: { id: sportLeagueId },
      include: { sport: true, ...SELECTED_PROVIDER_MAPPING_INCLUDE },
    });
    if (!sportLeague) {
      throw new ProviderSeasonScheduleError(`Sport league ${sportLeagueId} was not found.`, 'SPORT_LEAGUE_NOT_FOUND', 404);
    }
    if (sportLeague.participantType !== ParticipantType.TEAM) return [];
    const { provider, mapping } = this.providerFor({ name: sportLeague.name, selectedProviderMapping: toSelectedProviderMapping(sportLeague.selectedProviderMapping) });
    if (provider.getLeagueParticipants === undefined) return [];
    return provider.getLeagueParticipants(sportLeague.sport.sport, { providerLeagueCode: mapping.providerLeagueCode }).catch(asScheduleError);
  }

  /**
   * The league's playoff seeds for one Season (#2182, 10h.2c.4), from the provider league its
   * selected mapping names, asked for by the provider's own id for the Season. Read only when a root
   * admin loads the Season's seats. None from a provider that reads no seeds. Errors as `listSeasonEvents`.
   */
  async listPlayoffSeeds(sportLeagueId: string, providerSeasonId: string): Promise<ProviderPlayoffSeed[]> {
    const sportLeague = await this.prisma.sportLeague.findUnique({
      where: { id: sportLeagueId },
      include: { sport: true, ...SELECTED_PROVIDER_MAPPING_INCLUDE },
    });
    if (!sportLeague) {
      throw new ProviderSeasonScheduleError(`Sport league ${sportLeagueId} was not found.`, 'SPORT_LEAGUE_NOT_FOUND', 404);
    }
    const { provider, mapping } = this.providerFor({ name: sportLeague.name, selectedProviderMapping: toSelectedProviderMapping(sportLeague.selectedProviderMapping) });
    if (provider.getPlayoffSeeds === undefined) return [];
    return provider.getPlayoffSeeds(sportLeague.sport.sport, { providerLeagueCode: mapping.providerLeagueCode, providerSeasonId }).catch(asScheduleError);
  }

  /**
   * The league's box scores for some of its games (#2026), from the provider league its selected
   * mapping names, asked for by the provider's own ids for the games. Errors as `listSeasonEvents`.
   */
  async listBoxScores(sportLeagueId: string, providerGameIds: readonly string[]): Promise<ProviderPlayerGameStats[]> {
    const sportLeague = await this.prisma.sportLeague.findUnique({
      where: { id: sportLeagueId },
      include: { sport: true, ...SELECTED_PROVIDER_MAPPING_INCLUDE },
    });
    if (!sportLeague) {
      throw new ProviderSeasonScheduleError(`Sport league ${sportLeagueId} was not found.`, 'SPORT_LEAGUE_NOT_FOUND', 404);
    }
    const { provider, mapping } = this.providerFor({ name: sportLeague.name, selectedProviderMapping: toSelectedProviderMapping(sportLeague.selectedProviderMapping) });
    if (provider.getBoxScores === undefined) return [];
    return provider.getBoxScores(sportLeague.sport.sport, { providerLeagueCode: mapping.providerLeagueCode, providerGameIds }).catch(asScheduleError);
  }

  /** The league's provider, through its selected mapping (#2073), as this reader's error. */
  private providerFor<M extends SportLeagueProviderMapping>(league: LeagueProviderSource<M>): { provider: SportDataProvider; mapping: M } {
    try {
      return this.providerRegistry.forLeague(league);
    } catch (error) {
      if (error instanceof LeagueProviderNotResolvedError) throw new ProviderSeasonScheduleError(error.message, error.code, error.statusCode);
      throw error;
    }
  }
}

/** A provider's refusal of a league as this reader's error; anything else as it came. */
function asScheduleError(error: unknown): never {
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
