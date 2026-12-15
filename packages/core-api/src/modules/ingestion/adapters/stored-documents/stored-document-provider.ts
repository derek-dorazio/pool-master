/**
 * The provider whose reads return loaded documents (#3282): every `SportDataProvider` read answers
 * from the newest document loaded for its provider league, sync kind and scope
 * (`ProviderDocument`), validated again as it is read. It calls nothing over the network, and it
 * holds no league row (#3383): each read is handed the provider league it is for.
 *
 * A read with no document for its scope throws `ProviderDocumentNotLoadedError`, so its sync fails
 * and writes nothing: "nothing was loaded" is never answered as "the provider states none". A part
 * a document may leave out (an EVENTS document's league participants or regular-season games) is
 * answered as none only when the document itself was loaded without it.
 *
 * An event-scoped document is keyed by the id the event's reads are asked with (`feedEventIdOf`):
 * the event's own id, or its Season's for an event found by its Season slots. A Season's document
 * holds the Season's games, and an event's are picked from them by the event's feed scope
 * (`eventReadSelectionOf`), the pick every adapter makes.
 */
import {
  JobErrorType,
  ProviderEventIdKind,
  ProviderSyncKind,
  samePlace,
  type ProviderCode,
  type ProviderDateSpan,
  type ProviderEventScope,
  type ProviderLeagueRow,
  type ProviderLeagueWithProvider,
  type Sport,
} from '@poolmaster/shared/domain';
import type { EventDocumentKind, ProviderDocumentRepository, ProviderDocumentScope } from '@poolmaster/shared/db';
import {
  PROVIDER_DOCUMENT_SHAPE_VERSIONS,
  ProviderDocumentSchema,
  type LiveScoreResult,
  type ProviderDocumentOf,
  type ProviderEvent,
  type ProviderEventDetail,
  type ProviderParticipant,
  type ProviderPlayerGameStats,
  type ProviderRegularSeasonGame,
  type ProviderRosterPlayer,
  type ProviderScheduledGame,
} from '@poolmaster/shared/dto';
import { eventReadSelectionOf, type EventReadSelection } from '../../core/event-read-selection';
import {
  enabledLeagueOf,
  type DateRange,
  type ProviderBoxScoreOptions,
  type ProviderEventListOptions,
  type SportDataProvider,
} from '../../core/provider-interface';

/** A read found no document loaded for its scope: the sync fails and writes nothing. */
class ProviderDocumentNotLoadedError extends Error {
  /** Activity's Error column (#1861). */
  readonly jobErrorType = JobErrorType.PROVIDER_ERROR;

  constructor(readonly providerName: string, readonly league: string, readonly scope: ProviderDocumentScope) {
    super(`No ${scope.syncKind} document is loaded for ${providerName} ${league} ${'providerSeasonId' in scope ? `Season ${scope.providerSeasonId}` : `event read id ${scope.eventReadId}`}.`);
    this.name = 'ProviderDocumentNotLoadedError';
  }
}

/** A stored document no longer reads as its kind's current shape: the sync fails and writes nothing. */
class ProviderDocumentUnreadableError extends Error {
  /** Activity's Error column (#1861). */
  readonly jobErrorType = JobErrorType.PROVIDER_ERROR;

  constructor(readonly providerDocumentId: string, reason: string) {
    super(`Provider document ${providerDocumentId} cannot be read: ${reason}. Load it again in the current shape.`);
    this.name = 'ProviderDocumentUnreadableError';
  }
}

export interface StoredDocumentProviderOptions {
  providerCode: ProviderCode;
  /** The adapter's id, as its events and sync runs name it (`PROVIDER_SOURCE_IDS`). */
  providerId: string;
  documents: Pick<ProviderDocumentRepository, 'findNewest'>;
}

/** Whether a start is in a span: from its start, inclusive, to its end, exclusive. */
function startsIn(at: Date, span: ProviderDateSpan): boolean {
  return at.getTime() >= span.startsAt.getTime() && at.getTime() < span.endsAt.getTime();
}

/** The games of a Season's document an event's selection picks. */
function gamesPicked(games: readonly ProviderScheduledGame[], selection: Exclude<EventReadSelection, { by: 'OWN_ID' }>): ProviderScheduledGame[] {
  switch (selection.by) {
    case 'WEEKS':
      return games.filter(({ scheduledAt }) => scheduledAt !== null && selection.weeks.some((week) => startsIn(scheduledAt.at, week)));
    case 'SLOT_PLACES':
      return games.filter((game) => {
        const { slotPlace, scheduledAt } = game;
        if (slotPlace !== undefined) return selection.places.some((place) => samePlace(place, slotPlace));
        // A game the provider names no place for is the event's when it starts in its date windows' span (#2241).
        return selection.span !== null && scheduledAt !== null && startsIn(scheduledAt.at, selection.span);
      });
    case 'SEASON':
      return [...games];
  }
}

export class StoredDocumentProvider implements SportDataProvider {
  readonly providerId: string;
  readonly providerCode: ProviderCode;

  constructor(private readonly options: StoredDocumentProviderOptions) {
    this.providerId = options.providerId;
    this.providerCode = options.providerCode;
  }

  /** Every league of its Provider: a loaded document is read the same way whichever league it is for. */
  hasReaderFor(): boolean {
    return true;
  }

  /** Every event of the Season the EVENTS document states; a read with no Season named reads nothing loaded. */
  async getUpcomingEvents(sport: Sport, dateRange: DateRange | undefined, options: ProviderEventListOptions): Promise<ProviderEvent[]> {
    const league = enabledLeagueOf(sport, options.providerLeague);
    const document = await this.seasonDocument(options.providerLeague, ProviderSyncKind.EVENTS, options.providerSeasonId);
    const events = document.events.map((event): ProviderEvent => ({ ...event, providerId: this.providerId, sport: league.sport, providerLeagueCode: league.code }));
    return dateRange === undefined ? events : events.filter((event) => event.startDate >= dateRange.from && event.startDate <= dateRange.to);
  }

  /** The league's teams as the Season's EVENTS document states them; none when it was loaded without them. */
  async getLeagueParticipants(sport: Sport, options: Required<Pick<ProviderEventListOptions, 'providerLeague' | 'providerSeasonId'>>): Promise<ProviderParticipant[]> {
    const league = enabledLeagueOf(sport, options.providerLeague);
    const document = await this.seasonDocument(options.providerLeague, ProviderSyncKind.EVENTS, options.providerSeasonId);
    return (document.leagueParticipants ?? []).map((participant) => ({ ...participant, providerId: this.providerId, sport: league.sport }));
  }

  /** The Season's regular-season games starting in the span, as its EVENTS document states them; none when it was loaded without them. */
  async getRegularSeasonGames(sport: Sport, span: ProviderDateSpan, options: Required<Pick<ProviderEventListOptions, 'providerLeague' | 'providerSeasonId'>>): Promise<ProviderRegularSeasonGame[]> {
    enabledLeagueOf(sport, options.providerLeague);
    const document = await this.seasonDocument(options.providerLeague, ProviderSyncKind.EVENTS, options.providerSeasonId);
    return (document.regularSeasonGames ?? []).filter((game) => startsIn(game.startsAt, span));
  }

  async getRoster(sport: Sport, options: Omit<ProviderEventListOptions, 'seasonTypes'>): Promise<ProviderRosterPlayer[]> {
    enabledLeagueOf(sport, options.providerLeague);
    return (await this.seasonDocument(options.providerLeague, ProviderSyncKind.ROSTER, options.providerSeasonId)).players;
  }

  /** The lines the event's BOX_SCORES document states for the games asked for. */
  async getBoxScores(sport: Sport, options: ProviderBoxScoreOptions): Promise<ProviderPlayerGameStats[]> {
    enabledLeagueOf(sport, options.providerLeague);
    if (options.providerGameIds.length === 0) return [];
    const document = await this.eventDocument(options.providerLeague, ProviderSyncKind.BOX_SCORES, options.eventReadId);
    const asked = new Set(options.providerGameIds);
    return document.lines.filter((line) => asked.has(line.providerGameId));
  }

  /**
   * The event with its field and games, from the FIELD document loaded for the id it is read by.
   * An event the document names whole is answered whole; a Season's document answers the games the
   * event's scope picks and the participants those games name, and null when it picks none.
   */
  async getEventDetails(eventId: string, scope: ProviderEventScope | null): Promise<ProviderEventDetail | null> {
    const league = scopedLeague(scope);
    if (scope === null || league === null) return null;
    const { event } = await this.eventDocument(scope.providerLeague, ProviderSyncKind.FIELD, eventId);
    const stamp = { providerId: this.providerId, sport: league.sport };
    const participants = event.participants.map((participant) => ({ ...participant, ...stamp }));
    const own = { ...stamp, providerLeagueCode: league.code };
    if (event.idKind === ProviderEventIdKind.EVENT) return { ...event, ...own, participants };
    const games = gamesPicked(event.games ?? [], seasonSelectionOf(scope));
    if (games.length === 0) return null;
    const playing = new Set(games.flatMap((game) => (game.teams === null ? [] : [game.teams.homeExternalId, game.teams.awayExternalId])));
    return { ...event, ...own, participants: participants.filter((participant) => playing.has(participant.externalId)), games };
  }

  /**
   * The event's scores, from the SCORES document loaded for the id it is read by. A Season's
   * document is cut to the event's games, which its FIELD document names: with none loaded the
   * read fails rather than answering another event's games.
   */
  async getLiveScores(eventId: string, scope: ProviderEventScope | null): Promise<LiveScoreResult> {
    if (scope === null || scopedLeague(scope) === null) throw new Error(`Loaded documents read no enabled league with an event ${eventId}.`);
    const { scores } = await this.eventDocument(scope.providerLeague, ProviderSyncKind.SCORES, eventId);
    if (scores.category !== 'GAME') return scores;
    const { event } = await this.eventDocument(scope.providerLeague, ProviderSyncKind.FIELD, eventId);
    if (event.idKind === ProviderEventIdKind.EVENT) return scores;
    const own = new Set(gamesPicked(event.games ?? [], seasonSelectionOf(scope)).flatMap((game) => game.games.map((each) => each.providerGameId)));
    return { ...scores, games: scores.games.filter((game) => own.has(game.providerGameId)) };
  }

  private async seasonDocument<Kind extends typeof ProviderSyncKind.EVENTS | typeof ProviderSyncKind.ROSTER>(
    providerLeague: ProviderLeagueWithProvider,
    kind: Kind,
    providerSeasonId: string | undefined,
  ): Promise<ProviderDocumentOf<Kind>> {
    // A document covers one Season: a read naming none has nothing loaded to answer from.
    if (providerSeasonId === undefined) throw new Error(`${providerLeague.provider.name} reads ${providerLeague.league.name} by Season, and none was named.`);
    return this.read(providerLeague, kind, { syncKind: kind, providerSeasonId });
  }

  private eventDocument<Kind extends EventDocumentKind>(providerLeague: ProviderLeagueWithProvider, kind: Kind, eventReadId: string): Promise<ProviderDocumentOf<Kind>> {
    return this.read(providerLeague, kind, { syncKind: kind, eventReadId });
  }

  /** The newest document of the scope, decoded by its kind's current shape. */
  private async read<Kind extends ProviderSyncKind>({ provider, league }: ProviderLeagueWithProvider, kind: Kind, scope: ProviderDocumentScope): Promise<ProviderDocumentOf<Kind>> {
    const stored = await this.options.documents.findNewest([league.id], scope);
    if (stored === null) throw new ProviderDocumentNotLoadedError(provider.name, league.name, scope);
    if (stored.shapeVersion !== PROVIDER_DOCUMENT_SHAPE_VERSIONS[kind]) {
      throw new ProviderDocumentUnreadableError(stored.id, `it was loaded in shape version ${String(stored.shapeVersion)} and ${kind} documents are now version ${String(PROVIDER_DOCUMENT_SHAPE_VERSIONS[kind])}`);
    }
    const parsed = ProviderDocumentSchema.safeParse(stored.document);
    if (!parsed.success) throw new ProviderDocumentUnreadableError(stored.id, parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; '));
    const document = parsed.data;
    if (!isKind(document, kind)) throw new ProviderDocumentUnreadableError(stored.id, `it is a ${document.kind} document stored as ${kind}`);
    return document;
  }
}

/** The league an event's scope names, when it is switched on; null for an event with no scope, or one whose league is off. */
function scopedLeague(scope: ProviderEventScope | null): ProviderLeagueRow | null {
  return scope !== null && scope.providerLeague.league.isEnabled ? scope.providerLeague.league : null;
}

function isKind<Kind extends ProviderSyncKind>(document: ProviderDocumentOf<ProviderSyncKind>, kind: Kind): document is ProviderDocumentOf<Kind> {
  return document.kind === kind;
}

/** The pick of a Season document's games for an event: a Season's document can be read every way. */
function seasonSelectionOf(scope: ProviderEventScope): Exclude<EventReadSelection, { by: 'OWN_ID' }> {
  const selection = eventReadSelectionOf(scope, { weeks: true, slotPlaces: true, season: true });
  // Only an event with no Season provider id is read by its own id, and a Season's document is not such an event's.
  if (selection.by === 'OWN_ID') throw new Error('A Season\'s document was read for an event whose scope names no Season.');
  return selection;
}
