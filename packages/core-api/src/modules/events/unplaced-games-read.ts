/**
 * A root admin's read of the provider games an event's bracket holds no match for (#3737): what
 * the event's GAMES_UNPLACED finding is about, each game with its round, its two teams and why it
 * is unplaced. The games are the provider's, read now as the field sync reads them; the answer is
 * `ProviderGameSlateService.unplacedGames`, the one the field sync raises and resolves the finding by.
 * It writes nothing.
 */

import type { SportLeagueParticipantProviderMappingRepository, SportLeagueParticipantRepository, SportEventParticipantRepository, SportEventRepository, SportEventRoundMatchRepository } from '@poolmaster/shared/db';
import { eventFeedRef, feedEventIdOf, ProviderSyncKind, type UnplacedProviderGameReason } from '@poolmaster/shared/domain';
import type { ProviderRegistry } from '../ingestion/core/provider-registry';
import { feedOfEvent } from '../ingestion/persistence/ingestion-persistence';
import { SportEventError } from './errors';
import type { ProviderGameSlateService } from './provider-game-slate';
import { asScheduleError } from './provider-season-schedule-reader';

export interface UnplacedGamesReadDeps {
  sportEvents: Pick<SportEventRepository, 'findById' | 'findFeedScope' | 'findFieldSyncTarget'>;
  /** The provider the event's field sync reads (`EventFeedSync.fetchEventField`). */
  registry: Pick<ProviderRegistry, 'forEvent'>;
  providerGames: Pick<ProviderGameSlateService, 'unplacedGames'>;
  matches: Pick<SportEventRoundMatchRepository, 'findBySportEvent'>;
  /** The teams' names, for those on the event's field. */
  mappings: Pick<SportLeagueParticipantProviderMappingRepository, 'findByProviderExternalIds'>;
  field: Pick<SportEventParticipantRepository, 'findBySportEvent'>;
  participants: Pick<SportLeagueParticipantRepository, 'findByIds'>;
}

/** One team of an unplaced game: the provider's id for it, and its name where it is on the event's field. */
export interface UnplacedGameTeam {
  feedId: string;
  name: string | null;
}

/** One provider game no match of the event holds. */
export interface UnplacedGame {
  providerGameId: string | null;
  roundNumber: number | null;
  home: UnplacedGameTeam | null;
  away: UnplacedGameTeam | null;
  reason: UnplacedProviderGameReason;
}

export class UnplacedGamesRead {
  constructor(private readonly deps: UnplacedGamesReadDeps) {}

  /**
   * The event's provider games no match holds, and why, from the provider's games read now.
   * 404 SPORT_EVENT_NOT_FOUND; 422 SPORT_LEAGUE_NOT_SYNCED for an event no provider syncs the field
   * of, or one with no id there; 404 PROVIDER_NOT_FOUND when that provider does not run here; 422
   * PROVIDER_LEAGUE_REFUSED or PROVIDER_LEAGUE_UNKNOWN as the field sync.
   */
  async unplacedGames(sportEventId: string): Promise<UnplacedGame[]> {
    const event = await this.deps.sportEvents.findById(sportEventId);
    if (event === null) throw new SportEventError(`Sport event ${sportEventId} not found`, 'SPORT_EVENT_NOT_FOUND', 404);
    const feedRef = eventFeedRef(event, ProviderSyncKind.FIELD);
    const feedScope = feedRef === undefined ? null : await this.deps.sportEvents.findFeedScope(event.id, feedRef.providerCode, ProviderSyncKind.FIELD);
    const providerEventId = feedRef === undefined ? null : feedEventIdOf(feedRef, feedScope);
    if (feedRef === undefined || providerEventId === null) {
      throw new SportEventError(`Sport event ${event.id}'s field is synced by no provider it has an id at`, 'SPORT_LEAGUE_NOT_SYNCED', 422);
    }
    const provider = this.deps.registry.forEvent(feedScope);
    if (provider === null) throw new SportEventError(`Sport event ${event.id}'s provider ${feedRef.providerCode} does not run here`, 'PROVIDER_NOT_FOUND', 404);
    // Read before anything of ours: nothing leaves the process inside a unit of work (#3005), and this read opens none.
    const detail = await provider.getEventDetails(providerEventId, feedScope).catch(asScheduleError);
    const target = detail === null ? null : await this.deps.sportEvents.findFieldSyncTarget(event.id, feedRef.providerCode);
    if (detail === null || target === null) return [];
    const games = feedOfEvent(detail, target.slots).games ?? [];
    const unplaced = await this.deps.providerGames.unplacedGames(event, { providerCode: feedRef.providerCode, games }, await this.deps.matches.findBySportEvent(event.id));
    const names = await this.namesOnField(event.id, feedRef.providerCode, unplaced.flatMap((game) => (game.teams === null ? [] : [game.teams.homeExternalId, game.teams.awayExternalId])));
    const team = (feedId: string): UnplacedGameTeam => ({ feedId, name: names.get(feedId) ?? null });
    return unplaced.map((game) => ({
      providerGameId: game.providerGameId,
      roundNumber: game.roundNumber,
      home: game.teams === null ? null : team(game.teams.homeExternalId),
      away: game.teams === null ? null : team(game.teams.awayExternalId),
      reason: game.reason,
    }));
  }

  /** Each team's name by the provider's id, for the teams on the event's field: three reads, however many. */
  private async namesOnField(sportEventId: string, providerCode: Parameters<UnplacedGamesReadDeps['mappings']['findByProviderExternalIds']>[0], feedIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (feedIds.length === 0) return new Map();
    const [mappings, field] = await Promise.all([
      this.deps.mappings.findByProviderExternalIds(providerCode, { sportEventId }, [...new Set(feedIds)]),
      this.deps.field.findBySportEvent(sportEventId),
    ]);
    const onField = new Set(field.map((row) => row.participantId));
    const fielded = mappings.filter((mapping) => onField.has(mapping.participantId));
    const participants = new Map((await this.deps.participants.findByIds(fielded.map((mapping) => mapping.participantId))).map((participant) => [participant.id, participant.name]));
    return new Map(fielded.flatMap((mapping) => {
      const name = participants.get(mapping.participantId);
      return name === undefined ? [] : [[mapping.externalId, name] as const];
    }));
  }
}
