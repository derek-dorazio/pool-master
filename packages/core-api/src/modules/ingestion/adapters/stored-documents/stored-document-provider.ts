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
  type ProviderPlace,
  type ProviderWeekPoll,
  type SeasonScheduleState,
  type Sport,
} from '@poolmaster/shared/domain';
import type { EventDocumentKind, ProviderDocumentRepository, ProviderDocumentScope } from '@poolmaster/shared/db';
import {
  type ProviderDocumentOf,
  type ProviderEvent,
  type ProviderParticipant,
  type ProviderPlayerGameStats,
  type ProviderRegularSeasonGame,
  type ProviderRosterPlayer,
  type ProviderScheduledGame,
} from '@poolmaster/shared/dto';
import { eventReadSelectionOf, type EventReadSelection } from '../../core/event-read-selection';
import { readStoredProviderDocument } from '../../core/stored-provider-document';
import {
  enabledLeagueOf,
  type ProviderSeasonEvents,
  type DateRange,
  type ProviderBoxScoreOptions,
  type ProviderEventListOptions,
  type ProviderLiveScores,
  type SportDataProvider,
  type SportEventDetail,
} from '../../core/provider-interface';
import type { FeedRows } from '../../core/sync-write-diagnostics';

/** A read found no document loaded for its scope: the sync fails and writes nothing. */
class ProviderDocumentNotLoadedError extends Error {
  /** Activity's Error column (#1861). */
  readonly jobErrorType = JobErrorType.PROVIDER_ERROR;

  constructor(readonly providerName: string, readonly league: string, readonly scope: ProviderDocumentScope) {
    super(`No ${scope.syncKind} document is loaded for ${providerName} ${league} ${'providerSeasonId' in scope ? `Season ${scope.providerSeasonId}` : `event read id ${scope.eventReadId}`}.`);
    this.name = 'ProviderDocumentNotLoadedError';
  }
}

export interface StoredDocumentProviderOptions {
  providerCode: ProviderCode;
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
  readonly providerCode: ProviderCode;

  constructor(private readonly options: StoredDocumentProviderOptions) {
    this.providerCode = options.providerCode;
  }

  /** Every league of its Provider: a loaded document is read the same way whichever league it is for. */
  hasReaderFor(): boolean {
    return true;
  }

  /** Every event of the Season the EVENTS document states; a read with no Season named reads nothing loaded. */
  async getUpcomingEvents(sport: Sport, dateRange: DateRange | undefined, options: ProviderEventListOptions): Promise<ProviderSeasonEvents> {
    const league = enabledLeagueOf(sport, options.providerLeague);
    const document = await this.seasonDocument(options.providerLeague, ProviderSyncKind.EVENTS, options.providerSeasonId);
    const events = document.events.map((event): ProviderEvent => ({ ...event, providerCode: this.providerCode, sport: league.sport, providerLeagueCode: league.code }));
    // A document is checked whole as it is loaded, so none of its rows is one that could not be read.
    return { rows: dateRange === undefined ? events : events.filter((event) => event.startDate >= dateRange.from && event.startDate <= dateRange.to), failedRows: [], unreadGames: [] };
  }

  /**
   * The league's teams as the Season's EVENTS document states them; none when it was loaded without
   * them.
   * Don't use for: the teams' players. Use `getRoster`.
   */
  async getLeagueParticipants(sport: Sport, options: Required<Pick<ProviderEventListOptions, 'providerLeague' | 'providerSeasonId'>>): Promise<FeedRows<ProviderParticipant>> {
    const league = enabledLeagueOf(sport, options.providerLeague);
    const document = await this.seasonDocument(options.providerLeague, ProviderSyncKind.EVENTS, options.providerSeasonId);
    return { rows: (document.leagueParticipants ?? []).map((participant) => ({ ...participant, providerCode: this.providerCode, sport: league.sport })), failedRows: [] };
  }

  /** Whether the Season's EVENTS document says its events are the whole schedule (#2644); null when it was loaded without saying. */
  async getSeasonScheduleState(sport: Sport, options: Required<Pick<ProviderEventListOptions, 'providerLeague' | 'providerSeasonId'>>): Promise<SeasonScheduleState | null> {
    enabledLeagueOf(sport, options.providerLeague);
    const document = await this.seasonDocument(options.providerLeague, ProviderSyncKind.EVENTS, options.providerSeasonId);
    return document.scheduleState ?? null;
  }

  /**
   * The polls of the weeks asked for (#2165), as the Season's EVENTS document states them: a week
   * the document names gets its poll, any other none published; a document loaded without polls
   * publishes none. No document loaded for the Season throws, as every read does.
   */
  async getWeekPolls(sport: Sport, places: readonly ProviderPlace[], options: Required<Pick<ProviderEventListOptions, 'providerLeague' | 'providerSeasonId'>>): Promise<ProviderWeekPoll[]> {
    enabledLeagueOf(sport, options.providerLeague);
    const document = await this.seasonDocument(options.providerLeague, ProviderSyncKind.EVENTS, options.providerSeasonId);
    return places.map((place): ProviderWeekPoll => {
      const poll = (document.weekPolls ?? []).find((stated) => samePlace(stated.place, place));
      return poll === undefined
        ? { place, published: false }
        : { place, published: true, ranks: poll.ranks.map(({ teamExternalId, rank }) => ({ externalId: teamExternalId, rank })) };
    });
  }

  /** The Season's regular-season games starting in the span, as its EVENTS document states them; none when it was loaded without them. */
  async getRegularSeasonGames(sport: Sport, span: ProviderDateSpan, options: Required<Pick<ProviderEventListOptions, 'providerLeague' | 'providerSeasonId'>>): Promise<FeedRows<ProviderRegularSeasonGame>> {
    enabledLeagueOf(sport, options.providerLeague);
    const document = await this.seasonDocument(options.providerLeague, ProviderSyncKind.EVENTS, options.providerSeasonId);
    return { rows: (document.regularSeasonGames ?? []).filter((game) => startsIn(game.startsAt, span)), failedRows: [] };
  }

  /**
   * The players of the Season's loaded ROSTER document, each with their team and position, for the
   * roster sync. Throws when none is loaded.
   * Don't use for: the league's teams. Use `getLeagueParticipants`.
   */
  async getRoster(sport: Sport, options: Omit<ProviderEventListOptions, 'seasonTypes'>): Promise<FeedRows<ProviderRosterPlayer>> {
    enabledLeagueOf(sport, options.providerLeague);
    const { players } = await this.seasonDocument(options.providerLeague, ProviderSyncKind.ROSTER, options.providerSeasonId);
    return { rows: players, failedRows: [] };
  }

  /** The lines the event's BOX_SCORES document states for the games asked for. */
  async getBoxScores(sport: Sport, options: ProviderBoxScoreOptions): Promise<FeedRows<ProviderPlayerGameStats>> {
    enabledLeagueOf(sport, options.providerLeague);
    if (options.providerGameIds.length === 0) return { rows: [], failedRows: [] };
    const document = await this.eventDocument(options.providerLeague, ProviderSyncKind.BOX_SCORES, options.eventReadId);
    const asked = new Set(options.providerGameIds);
    return { rows: document.lines.filter((line) => asked.has(line.providerGameId)), failedRows: [] };
  }

  /**
   * The event with its field and games, from the FIELD document loaded for the id it is read by.
   * An event the document names whole is answered whole; a Season's document answers the games the
   * event's scope picks and the participants those games name, and null when it picks none.
   */
  async getEventDetails(eventId: string, scope: ProviderEventScope | null): Promise<SportEventDetail | null> {
    const league = scopedLeague(scope);
    if (scope === null || league === null) return null;
    const { event } = await this.eventDocument(scope.providerLeague, ProviderSyncKind.FIELD, eventId);
    const stamp = { providerCode: this.providerCode, sport: league.sport };
    const participants = event.participants.map((participant) => ({ ...participant, ...stamp }));
    const own = { ...stamp, providerLeagueCode: league.code };
    if (event.idKind === ProviderEventIdKind.EVENT) return { ...event, ...own, participants, failedRows: [], unreadGames: [] };
    const games = gamesPicked(event.games ?? [], seasonSelectionOf(scope));
    if (games.length === 0) return null;
    const playing = new Set(games.flatMap((game) => (game.teams === null ? [] : [game.teams.homeExternalId, game.teams.awayExternalId])));
    return { ...event, ...own, participants: participants.filter((participant) => playing.has(participant.externalId)), games, failedRows: [], unreadGames: [] };
  }

  /**
   * The event's scores, from the SCORES document loaded for the id it is read by. A Season's
   * document is cut to the event's games, which its FIELD document names: with none loaded the
   * read fails rather than answering another event's games.
   */
  async getLiveScores(eventId: string, scope: ProviderEventScope | null): Promise<ProviderLiveScores> {
    if (scope === null || scopedLeague(scope) === null) throw new Error(`Loaded documents read no enabled league with an event ${eventId}.`);
    const { scores } = await this.eventDocument(scope.providerLeague, ProviderSyncKind.SCORES, eventId);
    if (scores.category === 'GOLF') return { ...scores, notStartedExternalIds: [], failedRows: [] };
    if (scores.category === 'RACE') return scores;
    // An id that names the event whole, as its FIELD document says, names only its games: every one
    // is the event's, held by a Game yet or not, so a game the event has not placed (a series' next
    // game, the next round's) reaches the writer, which places it by its teams (#3290), as a game
    // feed's would.
    if (await this.namesEventWhole(scope.providerLeague, eventId)) return { ...scores, unreadGames: [] };
    // A document read by a Season's id holds every game of it: the event's are those its own Games
    // hold an id for here (#3288), whichever provider made them. A game none holds is not this
    // event's, and the load said which games no event holds.
    const own = new Set(scope.gameExternalIds);
    return { ...scores, games: scores.games.filter((game) => own.has(game.providerGameId)), unreadGames: [] };
  }

  /** Whether the FIELD document loaded for the id names one event whole; false while none is loaded, as for a Season's games read by week. */
  private async namesEventWhole(providerLeague: ProviderLeagueWithProvider, eventReadId: string): Promise<boolean> {
    try {
      return (await this.eventDocument(providerLeague, ProviderSyncKind.FIELD, eventReadId)).event.idKind === ProviderEventIdKind.EVENT;
    } catch (error) {
      if (error instanceof ProviderDocumentNotLoadedError) return false;
      throw error;
    }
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
    return readStoredProviderDocument(stored, kind);
  }
}

/** The league an event's scope names, when it is switched on; null for an event with no scope, or one whose league is off. */
function scopedLeague(scope: ProviderEventScope | null): ProviderLeagueRow | null {
  return scope !== null && scope.providerLeague.league.isEnabled ? scope.providerLeague.league : null;
}

/** The pick of a Season document's games for an event: a Season's document can be read every way. */
function seasonSelectionOf(scope: ProviderEventScope): Exclude<EventReadSelection, { by: 'OWN_ID' }> {
  const selection = eventReadSelectionOf(scope, { weeks: true, slotPlaces: true, season: true });
  // Only an event with no Season provider id is read by its own id, and a Season's document is not such an event's.
  if (selection.by === 'OWN_ID') throw new Error('A Season\'s document was read for an event whose scope names no Season.');
  return selection;
}
