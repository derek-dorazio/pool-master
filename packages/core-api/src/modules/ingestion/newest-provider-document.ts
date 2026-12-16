/**
 * The last document loaded for one of a sport league's syncs (#3282): what a root admin downloads
 * to edit and load back. It is the document as it was loaded, encoded through its schema, never
 * built from the product's rows: a correction or fill an admin made since that load is not in it.
 */
import type { EventDocumentKind, ProviderDocumentRepository, ProviderDocumentScope, SeasonDocumentKind, SportEventRepository, SportLeagueRepository, SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import { syncProviderOf, eventFeedRef, feedEventIdOf, type ProviderSyncKind, type SportLeague, type SportLeagueProviderMapping } from '@poolmaster/shared/domain';
import { z } from 'zod';
import { documentCoversOneEvent, ProviderDocumentSchema, type ProviderDocumentWire } from '@poolmaster/shared/dto';
import { ProviderDocumentUnreadableError, readStoredProviderDocument } from './core/stored-provider-document';

type NewestProviderDocumentErrorCode =
  | 'SPORT_LEAGUE_NOT_FOUND'
  | 'SPORT_LEAGUE_NOT_SYNCED'
  | 'SPORT_EVENT_NOT_FOUND'
  | 'SPORT_LEAGUE_SEASON_NOT_FOUND'
  | 'PROVIDER_DOCUMENT_EVENT_REQUIRED'
  | 'PROVIDER_DOCUMENT_NOT_LOADED'
  | 'PROVIDER_DOCUMENT_UNREADABLE';

const STATUS_BY_CODE: Record<NewestProviderDocumentErrorCode, number> = {
  SPORT_LEAGUE_NOT_FOUND: 404,
  SPORT_LEAGUE_NOT_SYNCED: 422,
  SPORT_EVENT_NOT_FOUND: 404,
  SPORT_LEAGUE_SEASON_NOT_FOUND: 404,
  PROVIDER_DOCUMENT_EVENT_REQUIRED: 422,
  PROVIDER_DOCUMENT_NOT_LOADED: 404,
  PROVIDER_DOCUMENT_UNREADABLE: 422,
};

class NewestProviderDocumentError extends Error {
  readonly statusCode: number;

  constructor(message: string, readonly code: NewestProviderDocumentErrorCode) {
    super(message);
    this.name = 'NewestProviderDocumentError';
    this.statusCode = STATUS_BY_CODE[code];
  }
}

export interface NewestProviderDocumentQuery {
  sportLeagueId: string;
  kind: ProviderSyncKind;
  /** The event, for a kind whose documents cover one event; null for a kind whose documents cover a Season. */
  sportEventId: string | null;
  /** The Season, for a kind whose documents cover a Season; null reads the league's current Season. */
  sportLeagueSeasonId: string | null;
}

export interface NewestProviderDocumentReaderDeps {
  sportLeagues: Pick<SportLeagueRepository, 'findById'>;
  seasons: Pick<SportLeagueSeasonRepository, 'findForSync'>;
  sportEvents: Pick<SportEventRepository, 'findById' | 'findFeedScope'>;
  documents: Pick<ProviderDocumentRepository, 'findNewest'>;
}

export class NewestProviderDocumentReader {
  constructor(private readonly deps: NewestProviderDocumentReaderDeps) {}

  /**
   * The newest document loaded for the league's sync of this kind, at the provider league it syncs
   * from: for an event's kind, under the id that event's syncs read it by (`feedEventIdOf`, the
   * same id its sync asks with); for a Season's kind, under the provider's id for the Season
   * asked for, the league's current Season when none is.
   *
   * 404 SPORT_LEAGUE_NOT_FOUND; 422 SPORT_LEAGUE_NOT_SYNCED; 422 PROVIDER_DOCUMENT_EVENT_REQUIRED
   * for an event's kind asked with no event; 404 SPORT_EVENT_NOT_FOUND for an event that is not
   * the league's, SPORT_LEAGUE_SEASON_NOT_FOUND for a Season that is not; 404 PROVIDER_DOCUMENT_NOT_LOADED when nothing was loaded for the scope; 422
   * PROVIDER_DOCUMENT_UNREADABLE for a stored document that no longer reads as its kind's shape.
   */
  async read(query: NewestProviderDocumentQuery): Promise<ProviderDocumentWire> {
    const league = await this.deps.sportLeagues.findById(query.sportLeagueId);
    if (league === null) throw new NewestProviderDocumentError(`Sport league ${query.sportLeagueId} was not found.`, 'SPORT_LEAGUE_NOT_FOUND');
    const { kind } = query;
    // The kind's provider (#3288): a download and a load of a kind resolve it the same way.
    const mapping = syncProviderOf(league, kind);
    if (mapping === null) throw new NewestProviderDocumentError(`${league.name} syncs its ${kind} from no provider, so no document is loaded for it.`, 'SPORT_LEAGUE_NOT_SYNCED');
    const scope = documentCoversOneEvent(kind)
      ? await this.eventScope(league, kind, query.sportEventId)
      : await this.seasonScope(league, mapping, kind, query.sportLeagueSeasonId);
    // An event or Season its provider has no id for has nothing loaded for it.
    const stored = scope === null ? null : await this.deps.documents.findNewest([mapping.providerLeagueId], scope);
    if (stored === null) {
      throw new NewestProviderDocumentError(`No ${query.kind} document has been loaded for ${league.name} from ${mapping.providerName} for this yet.`, 'PROVIDER_DOCUMENT_NOT_LOADED');
    }
    try {
      return z.encode(ProviderDocumentSchema, readStoredProviderDocument(stored, query.kind));
    } catch (error) {
      if (error instanceof ProviderDocumentUnreadableError) throw new NewestProviderDocumentError(error.message, 'PROVIDER_DOCUMENT_UNREADABLE');
      throw error;
    }
  }

  /** The one scope an event's document is stored under: the id the event's syncs read it by. */
  private async eventScope(league: SportLeague, syncKind: EventDocumentKind, sportEventId: string | null): Promise<ProviderDocumentScope | null> {
    if (sportEventId === null) {
      throw new NewestProviderDocumentError(`A ${syncKind} document covers one event, and none was named.`, 'PROVIDER_DOCUMENT_EVENT_REQUIRED');
    }
    const event = await this.deps.sportEvents.findById(sportEventId);
    if (event === null || event.sportLeagueId !== league.id) {
      throw new NewestProviderDocumentError(`Sport event ${sportEventId} was not found in ${league.name}.`, 'SPORT_EVENT_NOT_FOUND');
    }
    const feedRef = eventFeedRef(event, syncKind);
    const eventReadId = feedRef === undefined ? null : feedEventIdOf(feedRef, await this.deps.sportEvents.findFeedScope(event.id, feedRef.providerCode, syncKind));
    return eventReadId === null ? null : { syncKind, eventReadId };
  }

  /** The scope a Season's document is stored under: the provider's id for the Season asked for, or the league's current one. */
  private async seasonScope(league: SportLeague, mapping: SportLeagueProviderMapping, syncKind: SeasonDocumentKind, sportLeagueSeasonId: string | null): Promise<ProviderDocumentScope | null> {
    const seasons = await this.deps.seasons.findForSync(league.id, mapping.id);
    const season = seasons.find((each) => each.id === (sportLeagueSeasonId ?? league.currentSeasonId));
    if (season === undefined && sportLeagueSeasonId !== null) {
      throw new NewestProviderDocumentError(`Season ${sportLeagueSeasonId} was not found in ${league.name}.`, 'SPORT_LEAGUE_SEASON_NOT_FOUND');
    }
    const providerSeasonId = season?.providerSeasonId ?? null;
    return providerSeasonId === null ? null : { syncKind, providerSeasonId };
  }
}
