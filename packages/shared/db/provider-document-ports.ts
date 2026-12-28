/**
 * Loaded provider documents (#3282): what a provider whose reads return loaded documents answers.
 * The newest document of a scope is the provider's answer for it.
 */
import type { BackgroundJobRequest, ProviderSyncKind } from '../domain';

/** The sync kinds whose documents cover a Season, and those whose documents cover an event. */
export type SeasonDocumentKind = typeof ProviderSyncKind.EVENTS | typeof ProviderSyncKind.ROSTER;
export type EventDocumentKind = typeof ProviderSyncKind.FIELD | typeof ProviderSyncKind.SCORES | typeof ProviderSyncKind.BOX_SCORES;

/** What a document covers, by the provider's own ids: a Season, or an event. */
export type ProviderDocumentScope =
  | { syncKind: SeasonDocumentKind; providerSeasonId: string }
  | { syncKind: EventDocumentKind; eventReadId: string };

/** A document to store: where it belongs, what it holds, who loaded it and when. */
export interface ProviderDocumentWrite {
  providerLeagueId: string;
  scope: ProviderDocumentScope;
  shapeVersion: number;
  /**
   * The document as it was loaded: the wire form of its kind's schema
   * (`dto/provider-document.dto.ts`), already validated by the load.
   */
  document: Readonly<Record<string, unknown>>;
  loadedByUserId: string;
  loadedAt: Date;
}

/** A stored document as a read finds it. Its content is validated again by its reader. */
export interface StoredProviderDocument {
  id: string;
  shapeVersion: number;
  document: unknown;
  loadedAt: Date;
}

/** A document scope at one provider league. */
export interface ProviderDocumentScopeAt {
  providerLeagueId: string;
  scope: ProviderDocumentScope;
}

/** When a provider league's newest document of a sync kind was loaded. */
export interface ProviderDocumentLoadTime {
  providerLeagueId: string;
  syncKind: ProviderSyncKind;
  loadedAt: Date;
}

/** Where a page of the prune ends: the last document read, by load time then id. */
export interface ProviderDocumentPageCursor {
  loadedAt: Date;
  id: string;
}

export interface ProviderDocumentRepository {
  /** Stores a loaded document as the newest of its scope, with the sync jobs its load starts, in one write. */
  store(write: ProviderDocumentWrite, jobs: readonly BackgroundJobRequest[]): Promise<{ id: string }>;
  /**
   * The newest document of a scope at any of the provider leagues named (by `loadedAt`, then
   * `id`); null when none was loaded.
   *
   * Cases:
   * - season-scope: the newest document of a Season-scoped kind (events, roster) for the Season id
   * - event-scope: the newest document of an event-scoped kind (field, scores, box scores) for the event read id
   */
  findNewest(providerLeagueIds: readonly string[], scope: ProviderDocumentScope): Promise<StoredProviderDocument | null>;
  /**
   * One page of the nightly prune (#3372): reads up to `limit` documents loaded before `before`,
   * oldest first and after `after`, and deletes those a newer document of their provider league,
   * kind and scope has replaced. The newest of a scope is never deleted, however old: it is what
   * the provider states. Answers the rows deleted and where the next page starts, null after the
   * last. Three statements a page: the page (on the load-time index), the newest load of each of
   * its scopes (one grouped read), the delete.
   *
   * Cases:
   * - first-page: `after` null, the oldest documents before `before`
   * - next-page: the documents after `after`, the end of the page before
   *
   * Due: retention: a replaced document loaded before the kept window is deleted.
   */
  deleteReplacedPageLoadedBefore(before: Date, limit: number, after: ProviderDocumentPageCursor | null): Promise<{ deleted: number; next: ProviderDocumentPageCursor | null }>;
  /**
   * When the newest document of each sync kind was loaded for each of these provider leagues
   * (#3282), whatever Season or event it is for; a league and kind with no document is left out.
   * One grouped read.
   */
  findNewestLoadTimes(providerLeagueIds: readonly string[]): Promise<ProviderDocumentLoadTime[]>;
  /**
   * Which of these scopes have a document loaded (#3283), each at its provider league: what a
   * Syncs row's offer of a download is decided by. One read, however many scopes; none asked, none read.
   */
  findLoadedScopes(scopes: readonly ProviderDocumentScopeAt[]): Promise<ProviderDocumentScopeAt[]>;
}
