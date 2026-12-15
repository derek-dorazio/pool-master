/**
 * Loading a provider document (#3282): the one way data enters for a provider whose reads return
 * loaded documents. A load stores the document as the newest of its scope and starts the sync of
 * its kind for each Season or event it is for, the same jobs the sync tick and Sync now start, in
 * one write: the document and its jobs are stored together or not at all.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { ProviderDocumentRepository, ProviderDocumentScope, SportEventRepository } from '@poolmaster/shared/db';
import {
  eventSyncKindsOf,
  isConnectedProvider,
  isTestDataProvider,
  JobTrigger,
  ProviderSyncKind,
  type BackgroundJobRequest,
  type JobStart,
  type ProviderLeagueSettings,
  type ProviderSettings,
} from '@poolmaster/shared/domain';
import { z } from 'zod';
import { PROVIDER_DOCUMENT_SHAPE_VERSIONS, ProviderDocumentSchema, type ProviderDocument } from '@poolmaster/shared/dto';
import type { Clock } from '../../core/clock';
import type { ProviderSyncFindingService } from './findings/provider-sync-finding-service';
import type { ProviderSettingsStore } from './provider-settings-store';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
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
  | 'PROVIDER_DOCUMENT_SCOPE_UNKNOWN'
  | 'PROVIDER_DOCUMENT_FIELD_NOT_LOADED'
  | 'PROVIDER_DOCUMENT_NOTHING_TO_SYNC'
  | 'TEST_DATA_NOT_ALLOWED';

const STATUS_BY_CODE: Record<ProviderDocumentErrorCode, number> = {
  PROVIDER_NOT_FOUND: 404,
  PROVIDER_LEAGUE_NOT_FOUND: 404,
  PROVIDER_LEAGUE_DISABLED: 422,
  PROVIDER_TAKES_NO_DOCUMENTS: 422,
  PROVIDER_DOCUMENT_SHAPE_VERSION: 422,
  PROVIDER_DOCUMENT_SCOPE_UNKNOWN: 422,
  PROVIDER_DOCUMENT_FIELD_NOT_LOADED: 422,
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

export interface ProviderDocumentServiceDeps {
  /** The Provider rows as last read, and read once more for a code they lack (`ProviderSettingsStore`). */
  providers: Pick<ProviderSettingsStore, 'byCode' | 'lookingAgain'>;
  documents: Pick<ProviderDocumentRepository, 'store' | 'findNewest' | 'findSeasonTargets' | 'findEventTargets' | 'findGameTargets'>;
  sportEvents: Pick<SportEventRepository, 'findByIds'>;
  jobs: Pick<BackgroundJobQueue, 'request' | 'queued'>;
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
   * PROVIDER_DOCUMENT_SCOPE_UNKNOWN when nothing synced from the provider league has the id the
   * document names; 422 PROVIDER_DOCUMENT_FIELD_NOT_LOADED for game scores whose event read id
   * has no FIELD document, which names the games each event takes; 422 PROVIDER_DOCUMENT_NOTHING_TO_SYNC when what has it takes no sync of the
   * kind now. 403 TEST_DATA_NOT_ALLOWED for a document of the test data provider in an environment
   * that allows no test data. A refused load stores nothing.
   *
   * A load also resolves, in the same unit of work, the open PROVIDER_LOAD_OVERDUE findings about
   * its kind in the leagues it is for.
   */
  async load(document: ProviderDocument, loadedByUserId: string): Promise<ProviderDocumentLoad> {
    // A league another task added seconds ago is not among the rows held yet: they are read once more before it is called unknown.
    const leagueOf = (rows: ProviderSettings | undefined) => rows?.leagues.find((each) => each.code === document.providerLeagueCode);
    const league = await this.deps.providers.lookingAgain(() => leagueOf(this.deps.providers.byCode(document.providerCode)));
    const provider = this.deps.providers.byCode(document.providerCode);
    if (provider === undefined) throw new ProviderDocumentError(`There is no provider ${document.providerCode}.`, 'PROVIDER_NOT_FOUND');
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
    const start: JobStart = { trigger: JobTrigger.ADMIN, startedByUserId: loadedByUserId };
    const { jobs, sportLeagueIds } = await this.syncJobs(document, provider, league, start);
    const stored = await this.deps.documents.store({
      providerLeagueId: league.id,
      scope: scopeOf(document),
      shapeVersion: document.shapeVersion,
      document: z.encode(ProviderDocumentSchema, document),
      loadedByUserId,
      loadedAt: this.deps.now(),
    }, jobs);
    // The load a league was overdue for has come.
    const overdueResolved = await this.deps.findings.resolveLoadOverdueOfLoad(provider.id, { sportLeagueIds, syncKind: document.kind });
    this.deps.jobs.queued();
    this.deps.logger?.info(
      { action: 'ingestion.providerDocument.loaded', providerCode: provider.code, providerLeagueCode: league.code, kind: document.kind, providerDocumentId: stored.id, syncsQueued: jobs.length, overdueResolved },
      'Loaded a provider document and queued its syncs',
    );
    return { providerDocumentId: stored.id, syncsQueued: jobs.length };
  }

  /** The sync jobs of the document's kind, one for each Season or event it is for, and the leagues it is for. */
  private async syncJobs(document: ProviderDocument, provider: ProviderSettings, league: ProviderLeagueSettings, start: JobStart): Promise<{ jobs: BackgroundJobRequest[]; sportLeagueIds: string[] }> {
    const options = { start, providerCode: provider.code };
    const of = `${provider.name} ${league.name}`;
    switch (document.kind) {
      case ProviderSyncKind.EVENTS:
      case ProviderSyncKind.ROSTER: {
        const seasons = await this.deps.documents.findSeasonTargets(league.id, document.providerSeasonId);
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
        const targets = await this.deps.documents.findEventTargets(league.id, document.eventReadId);
        if (targets.length === 0) {
          throw new ProviderDocumentError(`No event synced from ${of} is read by the id "${document.eventReadId}". Load the EVENTS document that states it first.`, 'PROVIDER_DOCUMENT_SCOPE_UNKNOWN');
        }
        // Game scores are cut to each event's games by the FIELD document of the same id (`StoredDocumentProvider.getLiveScores`),
        // so they are refused here while none is loaded rather than failing every sync they start.
        if (document.kind === ProviderSyncKind.SCORES && document.scores.category === 'GAME'
          && await this.deps.documents.findNewest([league.id], { syncKind: ProviderSyncKind.FIELD, eventReadId: document.eventReadId }) === null) {
          throw new ProviderDocumentError(`No FIELD document is loaded for ${of} under the id "${document.eventReadId}". Load it first: it names the games these scores are for.`, 'PROVIDER_DOCUMENT_FIELD_NOT_LOADED');
        }
        // One read of the Season's events at most: each takes the sync only while its status does (`eventSyncKindsOf`).
        const now = this.deps.now();
        const syncable = (await this.deps.sportEvents.findByIds(targets.map((target) => target.sportEventId))).filter((event) => eventSyncKindsOf(event, now).includes(kind));
        if (syncable.length === 0) {
          throw new ProviderDocumentError(`No event read by the id "${document.eventReadId}" takes a ${kind} sync now.`, 'PROVIDER_DOCUMENT_NOTHING_TO_SYNC');
        }
        return { sportLeagueIds: [...new Set(targets.map((target) => target.sportLeagueId))], jobs: syncable.map((event) => eventSyncJob(this.deps.jobs, kind, { of: EventSyncOf.OWN_RUN, sportEventId: event.id }, options)) };
      }
      case ProviderSyncKind.BOX_SCORES: {
        const games = await this.deps.documents.findGameTargets(league.id, [...new Set(document.lines.map((line) => line.providerGameId))]);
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
