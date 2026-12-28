/**
 * Loading a provider document (#3282): the one way data enters for a provider whose reads return
 * loaded documents. A load stores the document as the newest of its scope and starts the sync of
 * its kind for each Season or event it is for, the same jobs the sync tick and Sync now start, in
 * one write: the document and its jobs are stored together or not at all.
 */
import { isDeepStrictEqual } from 'node:util';
import type { FastifyBaseLogger } from 'fastify';
import type { ProviderDocumentRepository, ProviderDocumentScope, ProviderSettingsRepository, SportEventOfLeague, SportEventRepository, SportEventRoundMatchGameRepository, SportLeagueRepository, SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import {
  eventSyncKindsOf,
  isConnectedProvider,
  isTestDataProvider,
  ProviderSyncKind,
  type BackgroundJobRequest,
  type ProviderLeagueSettings,
  type ProviderRow,
} from '@poolmaster/shared/domain';
import { z } from 'zod';
import { PROVIDER_DOCUMENT_SHAPE_VERSIONS, providerDocumentExampleOf, ProviderDocumentSchema, type ProviderDocument } from '@poolmaster/shared/dto';
import type { Clock } from '../../core/clock';
import type { ProviderSyncFindingService } from './findings/provider-sync-finding-service';
import type { JobRequests, JobWake } from '../background-jobs/background-job-queue';
import { syncLeagueEventsJob, SyncLeagueEventsOf } from '../events/league-events-sync-job';
import { eventSyncJob, EventSyncOf } from './event-sync-job-requests';
import { syncLeagueRosterJob } from './roster/league-roster-sync-job';
import { syncEventBoxScoresJob } from './stats/event-box-score-sync-job';

export type ProviderDocumentErrorCode =
  | 'PROVIDER_NOT_FOUND'
  | 'PROVIDER_LEAGUE_NOT_FOUND'
  | 'PROVIDER_LEAGUE_DISABLED'
  | 'PROVIDER_TAKES_NO_DOCUMENTS'
  | 'PROVIDER_DOCUMENT_SHAPE_VERSION'
  | 'PROVIDER_DOCUMENT_IS_THE_SAMPLE'
  | 'PROVIDER_DOCUMENT_SCOPE_UNKNOWN'
  | 'PROVIDER_DOCUMENT_NOTHING_TO_SYNC'
  | 'TEST_DATA_NOT_ALLOWED';

const STATUS_BY_CODE: Record<ProviderDocumentErrorCode, number> = {
  PROVIDER_NOT_FOUND: 404,
  PROVIDER_LEAGUE_NOT_FOUND: 404,
  PROVIDER_LEAGUE_DISABLED: 422,
  PROVIDER_TAKES_NO_DOCUMENTS: 422,
  PROVIDER_DOCUMENT_SHAPE_VERSION: 422,
  PROVIDER_DOCUMENT_IS_THE_SAMPLE: 422,
  PROVIDER_DOCUMENT_SCOPE_UNKNOWN: 422,
  PROVIDER_DOCUMENT_NOTHING_TO_SYNC: 422,
  TEST_DATA_NOT_ALLOWED: 403,
};

class ProviderDocumentError extends Error {
  readonly statusCode: number;

  constructor(message: string, readonly code: ProviderDocumentErrorCode) {
    super(message);
    this.name = 'ProviderDocumentError';
    this.statusCode = STATUS_BY_CODE[code];
  }
}

/**
 * Refuses a document claiming another version of its kind's shape than the current one (422
 * PROVIDER_DOCUMENT_SHAPE_VERSION), before its content is read against that shape.
 */
export function requireCurrentShapeVersion(header: { kind: ProviderSyncKind; shapeVersion: number }): void {
  const current = PROVIDER_DOCUMENT_SHAPE_VERSIONS[header.kind];
  if (header.shapeVersion !== current) {
    throw new ProviderDocumentError(
      `${header.kind} documents are shape version ${String(current)}, and this one is written in version ${String(header.shapeVersion)}.`,
      'PROVIDER_DOCUMENT_SHAPE_VERSION',
    );
  }
}

/** What a sample fills from the scope it is downloaded for; everything else of a document is its body. */
const HEADER_KEYS = ['kind', 'shapeVersion', 'providerCode', 'providerLeagueCode', 'providerSeasonId', 'eventReadId'] as const;

function bodyOf(document: ProviderDocument): Record<string, unknown> {
  const body: Record<string, unknown> = { ...document };
  for (const key of HEADER_KEYS) delete body[key];
  return body;
}

/**
 * Refuses a document whose body is its kind's example unchanged (422
 * PROVIDER_DOCUMENT_IS_THE_SAMPLE, #3283): a sample downloaded and loaded back as it came would
 * load example values as the league's data. Compared through the schema's parsed form, so key
 * order and date spelling make no difference; the header is left out, since the sample fills it
 * from its scope. A document with anything of its body edited is not the sample.
 */
function refuseTheSample(document: ProviderDocument): void {
  const example = ProviderDocumentSchema.parse(providerDocumentExampleOf(document.kind));
  if (isDeepStrictEqual(bodyOf(document), bodyOf(example))) {
    throw new ProviderDocumentError(`This is the sample ${document.kind} document unchanged: its values are examples. Put the league's own data in it before loading it.`, 'PROVIDER_DOCUMENT_IS_THE_SAMPLE');
  }
}

export interface ProviderDocumentServiceDeps {
  /** The provider league a document names, read with its provider as the load runs (#3383). */
  providers: Pick<ProviderSettingsRepository, 'findRowByCode' | 'findLeagueByCode'>;
  documents: Pick<ProviderDocumentRepository, 'store'>;
  /** What a document's ids name of ours, each asked of its owner: the leagues' mappings, their Seasons, events and Games. */
  sportLeagues: Pick<SportLeagueRepository, 'findMappingIdsSyncing'>;
  seasons: Pick<SportLeagueSeasonRepository, 'findNamedAtProviderLeague'>;
  sportEvents: Pick<SportEventRepository, 'findSyncDetails' | 'findReadBy'>;
  games: Pick<SportEventRoundMatchGameRepository, 'findNamedAtProviderLeague'>;
  jobs: JobRequests & JobWake;
  /** Where a load resolves the findings that waited for it (#3282). */
  findings: Pick<ProviderSyncFindingService, 'resolveLoadOverdueOfLoad'>;
  /** Whether this environment allows made-up test data (`allowsTestData`). */
  allowsTestData: boolean;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/** What a load did: the stored document and how many syncs it started. */
export interface ProviderDocumentLoad {
  providerDocumentId: string;
  syncsQueued: number;
  /**
   * Each game a game scores document names that no Game of a league syncing its scores from the
   * provider league holds an id for (#3288): left out of every event's scores, never placed, and
   * said so here. Empty for every other document.
   */
  gamesNotHeld: string[];
}

export class ProviderDocumentService {
  constructor(private readonly deps: ProviderDocumentServiceDeps) {}

  /**
   * Stores a validated document and starts its kind's syncs. What is stored is the document
   * encoded back through its schema: exactly the checked shape, without any key the schema does
   * not name.
   *
   * 404 PROVIDER_NOT_FOUND, PROVIDER_LEAGUE_NOT_FOUND (naming the code); 422
   * PROVIDER_TAKES_NO_DOCUMENTS for a provider the API calls over the network; 422
   * PROVIDER_LEAGUE_DISABLED for a league that is switched off, whose syncs could only fail; 422
   * PROVIDER_DOCUMENT_IS_THE_SAMPLE for a sample sent back with its body unchanged; 422
   * PROVIDER_DOCUMENT_SCOPE_UNKNOWN when nothing synced from the provider league has the id the
   * document names; 422 PROVIDER_DOCUMENT_NOTHING_TO_SYNC when what has it takes no sync of the
   * kind now, and for game scores none of whose games a Game of those events holds an id for.
   * Game scores are synced only for the events whose Games the document names (#3288); a game no
   * Game holds is answered in `gamesNotHeld`. 403 TEST_DATA_NOT_ALLOWED for a document of the test data provider in an environment
   * that allows no test data. A refused load stores nothing.
   *
   * A load also resolves, in the same unit of work, the open PROVIDER_LOAD_OVERDUE findings about
   * its kind in the leagues it is for.
   */
  async load(document: ProviderDocument, loadedByUserId: string): Promise<ProviderDocumentLoad> {
    refuseTheSample(document);
    // The league and its provider as they are now (#3383): one read, and a second only to say which of the two is missing.
    const found = await this.deps.providers.findLeagueByCode(document.providerCode, document.providerLeagueCode);
    const provider = found?.provider ?? await this.deps.providers.findRowByCode(document.providerCode);
    const league = found?.league;
    if (provider === null) throw new ProviderDocumentError(`There is no provider ${document.providerCode}.`, 'PROVIDER_NOT_FOUND');
    if (isTestDataProvider(provider) && !this.deps.allowsTestData) {
      this.deps.logger?.warn({ action: 'ingestion.providerDocument.testDataRefused', providerCode: provider.code, kind: document.kind }, 'Refused a test data document where test data is not allowed');
      throw new ProviderDocumentError('This environment allows no test data, so no test data document can be loaded here.', 'TEST_DATA_NOT_ALLOWED');
    }
    if (isConnectedProvider(provider)) {
      throw new ProviderDocumentError(`${provider.name} is read over the network, so it takes no loaded documents.`, 'PROVIDER_TAKES_NO_DOCUMENTS');
    }
    if (league === undefined) {
      throw new ProviderDocumentError(`${provider.name} has no league with the code "${document.providerLeagueCode}".`, 'PROVIDER_LEAGUE_NOT_FOUND');
    }
    if (!league.isEnabled) {
      throw new ProviderDocumentError(`${provider.name}'s league ${league.name} is switched off, so nothing syncs from it. Enable it on the Providers page first.`, 'PROVIDER_LEAGUE_DISABLED');
    }
    const { jobs, sportLeagueIds, gamesNotHeld = [] } = await this.syncJobs(document, provider, league);
    const stored = await this.deps.documents.store({
      providerLeagueId: league.id,
      scope: scopeOf(document),
      shapeVersion: document.shapeVersion,
      document: z.encode(ProviderDocumentSchema, document),
      loadedByUserId,
      loadedAt: this.deps.now(),
    }, jobs);
    // The load a league was overdue for has come.
    const overdueResolved = await this.deps.findings.resolveLoadOverdueOfLoad(provider, { sportLeagueIds, syncKind: document.kind });
    this.deps.jobs.queued();
    this.deps.logger?.info(
      { action: 'ingestion.providerDocument.loaded', providerCode: provider.code, providerLeagueCode: league.code, kind: document.kind, providerDocumentId: stored.id, syncsQueued: jobs.length, overdueResolved, gamesNotHeld },
      'Loaded a provider document and queued its syncs',
    );
    return { providerDocumentId: stored.id, syncsQueued: jobs.length, gamesNotHeld };
  }

  /**
   * The events read by `eventReadId` at the provider league, of leagues whose sync of `kind` reads a
   * mapping to it (#3288): the event it names by that id, and every event of a Season it names by
   * that id that has no id of its own there. Empty when the events sync has made none.
   */
  private async eventsReadBy(providerLeagueId: string, kind: typeof ProviderSyncKind.FIELD | typeof ProviderSyncKind.SCORES, eventReadId: string): Promise<SportEventOfLeague[]> {
    const sportLeagueProviderMappingIds = await this.deps.sportLeagues.findMappingIdsSyncing(providerLeagueId, kind);
    if (sportLeagueProviderMappingIds.length === 0) return [];
    const seasons = await this.deps.seasons.findNamedAtProviderLeague(providerLeagueId, kind, eventReadId);
    return this.deps.sportEvents.findReadBy({ sportLeagueProviderMappingIds, kind, eventReadId, sportLeagueSeasonIds: seasons.map((season) => season.sportLeagueSeasonId) });
  }

  /** The sync jobs of the document's kind, one for each Season or event it is for, and the leagues it is for. */
  private async syncJobs(document: ProviderDocument, provider: ProviderRow, league: ProviderLeagueSettings): Promise<{ jobs: BackgroundJobRequest[]; sportLeagueIds: string[]; gamesNotHeld?: string[] }> {
    const options = {};
    const of = `${provider.name} ${league.name}`;
    switch (document.kind) {
      case ProviderSyncKind.EVENTS:
      case ProviderSyncKind.ROSTER: {
        const seasons = await this.deps.seasons.findNamedAtProviderLeague(league.id, document.kind, document.providerSeasonId);
        if (seasons.length === 0) {
          throw new ProviderDocumentError(`No league syncing from ${of} has a Season with the provider id "${document.providerSeasonId}". Give the Season that id first.`, 'PROVIDER_DOCUMENT_SCOPE_UNKNOWN');
        }
        const sportLeagueIds = [...new Set(seasons.map((season) => season.sportLeagueId))];
        if (document.kind === ProviderSyncKind.EVENTS) {
          return { sportLeagueIds, jobs: seasons.map((season) => syncLeagueEventsJob(this.deps.jobs, { of: SyncLeagueEventsOf.SEASON, sportLeagueId: season.sportLeagueId, sportLeagueSeasonId: season.sportLeagueSeasonId }, options)) };
        }
        // A league's roster sync reads its current Season, whichever of its Seasons the document is for.
        return { sportLeagueIds, jobs: sportLeagueIds.map((sportLeagueId) => syncLeagueRosterJob(this.deps.jobs, { sportLeagueId }, options)) };
      }
      case ProviderSyncKind.FIELD:
      case ProviderSyncKind.SCORES: {
        const { kind } = document;
        const targets = await this.eventsReadBy(league.id, kind, document.eventReadId);
        if (targets.length === 0) {
          throw new ProviderDocumentError(`No event synced from ${of} is read by the id "${document.eventReadId}". Load the EVENTS document that states it first.`, 'PROVIDER_DOCUMENT_SCOPE_UNKNOWN');
        }
        // Game scores are each event's whose Games hold an id for one of their games (#3288): a Season's
        // document is cut to each event by those ids (`StoredDocumentProvider.getLiveScores`), so an
        // event none of whose Games it names takes no sync, and a game no Game holds is said, not placed.
        const named = document.kind === ProviderSyncKind.SCORES && document.scores.category === 'GAME' ? [...new Set(document.scores.games.map((game) => game.providerGameId))] : null;
        const held = named === null ? null : await this.deps.games.findNamedAtProviderLeague(league.id, ProviderSyncKind.SCORES, named);
        const eventsNamed = held === null ? null : new Set(held.map((game) => game.sportEventId));
        // One read of the Season's events at most: each takes the sync only while its status does (`eventSyncKindsOf`).
        const now = this.deps.now();
        const syncable = (await this.deps.sportEvents.findSyncDetails(targets.map((target) => target.id)))
          .filter((event) => eventSyncKindsOf(event, now).includes(kind) && (eventsNamed === null || eventsNamed.has(event.id)));
        if (syncable.length === 0) {
          const message = held !== null && held.length === 0
            ? `None of the document's games is a Game of an event read by the id "${document.eventReadId}".`
            : `No event read by the id "${document.eventReadId}" takes a ${kind} sync now.`;
          throw new ProviderDocumentError(message, 'PROVIDER_DOCUMENT_NOTHING_TO_SYNC');
        }
        const heldIds = new Set((held ?? []).map((game) => game.providerGameId));
        return {
          sportLeagueIds: [...new Set(targets.map((target) => target.sportLeagueId))],
          jobs: syncable.map((event) => eventSyncJob(this.deps.jobs, kind, { of: EventSyncOf.OWN_RUN, sportEventId: event.id }, options)),
          gamesNotHeld: (named ?? []).filter((id) => !heldIds.has(id)),
        };
      }
      case ProviderSyncKind.BOX_SCORES: {
        const games = await this.deps.games.findNamedAtProviderLeague(league.id, ProviderSyncKind.BOX_SCORES, [...new Set(document.lines.map((line) => line.providerGameId))]);
        if (games.length === 0) {
          throw new ProviderDocumentError(`No Game synced from ${of} has one of the game ids the document's lines name. Load the FIELD document that states the games first.`, 'PROVIDER_DOCUMENT_SCOPE_UNKNOWN');
        }
        const byEvent = new Map<string, { sportLeagueId: string; sportEventId: string; sportEventRoundMatchGameIds: string[] }>();
        for (const game of games) {
          const event = byEvent.get(game.sportEventId) ?? { sportLeagueId: game.sportLeagueId, sportEventId: game.sportEventId, sportEventRoundMatchGameIds: [] };
          event.sportEventRoundMatchGameIds.push(game.sportEventRoundMatchGameId);
          byEvent.set(game.sportEventId, event);
        }
        return { sportLeagueIds: [...new Set(games.map((game) => game.sportLeagueId))], jobs: [...byEvent.values()].map((payload) => syncEventBoxScoresJob(this.deps.jobs, payload, options)) };
      }
    }
  }
}

/** The scope a document is stored under: its Season, or the id its event is read by. */
function scopeOf(document: ProviderDocument): ProviderDocumentScope {
  switch (document.kind) {
    case ProviderSyncKind.EVENTS:
    case ProviderSyncKind.ROSTER:
      return { syncKind: document.kind, providerSeasonId: document.providerSeasonId };
    case ProviderSyncKind.FIELD:
    case ProviderSyncKind.SCORES:
    case ProviderSyncKind.BOX_SCORES:
      return { syncKind: document.kind, eventReadId: document.eventReadId };
  }
}
