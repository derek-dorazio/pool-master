/**
 * Which provider document a sport league's sync asks for (#3282, #3283): the one scope resolution
 * every download of a document uses (the last loaded, the sample) and the Syncs rows' offer of
 * them. A sync of a kind reads the provider league its kind syncs from (`syncProviderOf`); an
 * event's kind reads the id that event's syncs read it by (`feedEventIdOf`), a Season's kind the
 * provider's id for the Season asked for, the league's current one when none is.
 */
import type { EventDocumentKind, ProviderDocumentRepository, ProviderDocumentScope, SeasonDocumentKind, SportEventRepository, SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import {
  eventFeedRef,
  feedEventIdOf,
  ProviderDocumentDownload,
  syncProviderOf,
  syncsOnSchedule,
  type ProviderSyncKind,
  type SportLeagueSyncProviders,
  type SportLeagueProviderMapping,
} from '@poolmaster/shared/domain';
import { documentCoversOneEvent } from '@poolmaster/shared/dto';
import type { SportLeagueSyncReads } from '../sport-catalog/sport-league-sync-reader';

type ProviderDocumentReadErrorCode =
  | 'SPORT_LEAGUE_NOT_FOUND'
  | 'SPORT_LEAGUE_NOT_SYNCED'
  | 'SPORT_EVENT_NOT_FOUND'
  | 'SPORT_LEAGUE_SEASON_NOT_FOUND'
  | 'PROVIDER_DOCUMENT_EVENT_REQUIRED'
  | 'PROVIDER_TAKES_NO_DOCUMENTS'
  | 'PROVIDER_DOCUMENT_SCOPE_NOT_NAMED'
  | 'PROVIDER_DOCUMENT_NOT_LOADED'
  | 'PROVIDER_DOCUMENT_UNREADABLE';

const STATUS_BY_CODE: Record<ProviderDocumentReadErrorCode, number> = {
  SPORT_LEAGUE_NOT_FOUND: 404,
  SPORT_LEAGUE_NOT_SYNCED: 422,
  SPORT_EVENT_NOT_FOUND: 404,
  SPORT_LEAGUE_SEASON_NOT_FOUND: 404,
  PROVIDER_DOCUMENT_EVENT_REQUIRED: 422,
  PROVIDER_TAKES_NO_DOCUMENTS: 422,
  PROVIDER_DOCUMENT_SCOPE_NOT_NAMED: 422,
  PROVIDER_DOCUMENT_NOT_LOADED: 404,
  PROVIDER_DOCUMENT_UNREADABLE: 422,
};

/** A refused download of a provider document, with its code and status. */
export class ProviderDocumentReadError extends Error {
  readonly statusCode: number;

  constructor(message: string, readonly code: ProviderDocumentReadErrorCode) {
    super(message);
    this.name = 'ProviderDocumentReadError';
    this.statusCode = STATUS_BY_CODE[code];
  }
}

/** Which of a sport league's syncs a document download is for. */
export interface ProviderDocumentQuery {
  sportLeagueId: string;
  kind: ProviderSyncKind;
  /** The event, for a kind whose documents cover one event; null for a kind whose documents cover a Season. */
  sportEventId: string | null;
  /** The Season, for a kind whose documents cover a Season; null reads the league's current Season. */
  sportLeagueSeasonId: string | null;
}

/** A sync's document scope as resolved: the league, the provider mapping its kind reads, and the scope at it. */
export interface ResolvedProviderDocumentScope {
  league: SportLeagueSyncProviders;
  mapping: SportLeagueProviderMapping;
  /** Null for an event or Season its provider has no id for: no document can name it. */
  scope: ProviderDocumentScope | null;
}

export interface ProviderDocumentScopesDeps {
  sportLeagues: Pick<SportLeagueSyncReads, 'findSyncProvidersOf'>;
  seasons: Pick<SportLeagueSeasonRepository, 'findSeasonForSync'>;
  sportEvents: Pick<SportEventRepository, 'findFeedReference' | 'findFeedScope'>;
  documents: Pick<ProviderDocumentRepository, 'findLoadedScopes'>;
}

export class ProviderDocumentScopes {
  constructor(private readonly deps: ProviderDocumentScopesDeps) {}

  /**
   * The scope a download of the league's sync of this kind is for.
   *
   * 404 SPORT_LEAGUE_NOT_FOUND; 422 SPORT_LEAGUE_NOT_SYNCED; 422 PROVIDER_DOCUMENT_EVENT_REQUIRED
   * for an event's kind asked with no event; 404 SPORT_EVENT_NOT_FOUND for an event that is not
   * the league's, SPORT_LEAGUE_SEASON_NOT_FOUND for a Season that is not.
   */
  async resolve(query: ProviderDocumentQuery): Promise<ResolvedProviderDocumentScope> {
    const league = await this.deps.sportLeagues.findSyncProvidersOf(query.sportLeagueId);
    if (league === null) throw new ProviderDocumentReadError(`Sport league ${query.sportLeagueId} was not found.`, 'SPORT_LEAGUE_NOT_FOUND');
    const mapping = syncProviderOf(league, query.kind);
    if (mapping === null) throw new ProviderDocumentReadError(`${league.name} syncs its ${query.kind} from no provider, so no document is loaded for it.`, 'SPORT_LEAGUE_NOT_SYNCED');
    return { league, mapping, scope: await this.scopeAt(league, mapping, query) };
  }

  /**
   * The downloads each of a sync row's kinds offers (#3283): the last loaded document where one is
   * loaded for the row's scope, a sample of the kind where none is yet, and nothing where the
   * kind's provider is not one whose syncs start on load or the scope has no id at it. The kinds
   * are those whose scope the row names: an event's row names its event, a league's row the
   * league's current Season. Reads each kind's scope, then one read of which are loaded.
   */
  async downloadsOf(row: { sportLeagueId: string; sportEventId: string | null; kinds: readonly ProviderSyncKind[] }): Promise<ReadonlyMap<ProviderSyncKind, readonly ProviderDocumentDownload[]>> {
    if (row.kinds.length === 0) return new Map();
    const league = await this.deps.sportLeagues.findSyncProvidersOf(row.sportLeagueId);
    if (league === null) return new Map();
    const scopes: { kind: ProviderSyncKind; providerLeagueId: string; scope: ProviderDocumentScope }[] = [];
    for (const kind of row.kinds) {
      const mapping = syncProviderOf(league, kind);
      if (mapping === null || syncsOnSchedule(mapping.providerSyncStart)) continue;
      // One scope per kind the row names: at most the five sync kinds.
      const scope = await this.scopeAt(league, mapping, { sportLeagueId: league.id, kind, sportEventId: row.sportEventId, sportLeagueSeasonId: null });
      if (scope !== null) scopes.push({ kind, providerLeagueId: mapping.providerLeagueId, scope });
    }
    const loaded = await this.deps.documents.findLoadedScopes(scopes);
    const isLoaded = (entry: (typeof scopes)[number]) => loaded.some((each) => each.providerLeagueId === entry.providerLeagueId && sameScope(each.scope, entry.scope));
    return new Map(scopes.map((entry) => [entry.kind, [isLoaded(entry) ? ProviderDocumentDownload.LAST_LOADED : ProviderDocumentDownload.SAMPLE]]));
  }

  private async scopeAt(league: SportLeagueSyncProviders, mapping: SportLeagueProviderMapping, query: ProviderDocumentQuery): Promise<ProviderDocumentScope | null> {
    const { kind } = query;
    return documentCoversOneEvent(kind)
      ? this.eventScope(league, kind, query.sportEventId)
      : this.seasonScope(league, mapping, kind, query.sportLeagueSeasonId);
  }

  /** The one scope an event's document is stored under: the id the event's syncs read it by. */
  private async eventScope(league: SportLeagueSyncProviders, syncKind: EventDocumentKind, sportEventId: string | null): Promise<ProviderDocumentScope | null> {
    if (sportEventId === null) {
      throw new ProviderDocumentReadError(`A ${syncKind} document covers one event, and none was named.`, 'PROVIDER_DOCUMENT_EVENT_REQUIRED');
    }
    const event = await this.deps.sportEvents.findFeedReference(sportEventId);
    if (event === null || event.sportLeagueId !== league.id) {
      throw new ProviderDocumentReadError(`Sport event ${sportEventId} was not found in ${league.name}.`, 'SPORT_EVENT_NOT_FOUND');
    }
    const feedRef = eventFeedRef(event, syncKind);
    const eventReadId = feedRef === undefined ? null : feedEventIdOf(feedRef, await this.deps.sportEvents.findFeedScope(event.id, feedRef.providerCode, syncKind));
    return eventReadId === null ? null : { syncKind, eventReadId };
  }

  /** The scope a Season's document is stored under: the provider's id for the Season asked for, or the league's current one. */
  private async seasonScope(league: SportLeagueSyncProviders, mapping: SportLeagueProviderMapping, syncKind: SeasonDocumentKind, sportLeagueSeasonId: string | null): Promise<ProviderDocumentScope | null> {
    const seasonId = sportLeagueSeasonId ?? league.currentSeasonId;
    const season = seasonId === null ? null : await this.deps.seasons.findSeasonForSync({ sportLeagueId: league.id, sportLeagueSeasonId: seasonId }, mapping.id);
    if (season === null && sportLeagueSeasonId !== null) {
      throw new ProviderDocumentReadError(`Season ${sportLeagueSeasonId} was not found in ${league.name}.`, 'SPORT_LEAGUE_SEASON_NOT_FOUND');
    }
    const providerSeasonId = season?.providerSeasonId ?? null;
    return providerSeasonId === null ? null : { syncKind, providerSeasonId };
  }
}

function sameScope(left: ProviderDocumentScope, right: ProviderDocumentScope): boolean {
  if (left.syncKind !== right.syncKind) return false;
  return 'providerSeasonId' in left
    ? 'providerSeasonId' in right && left.providerSeasonId === right.providerSeasonId
    : 'eventReadId' in right && left.eventReadId === right.eventReadId;
}
