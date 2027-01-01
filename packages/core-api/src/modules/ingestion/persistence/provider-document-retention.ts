/**
 * Loaded provider document retention (#3372): the newest document of each provider league, sync
 * kind and scope is the provider's current answer and is kept for ever; the documents it replaced
 * are history, kept as long as a sync run's details (the system config's
 * `kept.operatorRowsDays`). A live round
 * loaded every few minutes then holds, per scope, its newest document and that window's loads.
 */

import type { ProviderDocumentPageCursor, ProviderDocumentRepository } from '@poolmaster/shared/db';
import { DAY_MS } from '@poolmaster/shared/domain';
import { deleteInPages, type NightlyCleanupStep } from '../../../core/nightly-cleanup';

/** The nightly step that deletes replaced provider documents past the window. */
export class ProviderDocumentRetention implements NightlyCleanupStep {
  readonly name = 'providerDocuments';

  constructor(
    private readonly documents: Pick<ProviderDocumentRepository, 'deleteReplacedPageLoadedBefore'>,
    private readonly keptDays: number,
    private readonly batchSize: number,
  ) {}

  /**
   * Pages through every document loaded before the window, oldest first, deleting the replaced
   * ones of each page: a scope's newest, which is never deleted, cannot hold the next page back.
   */
  purge(now: Date): Promise<number> {
    const before = new Date(now.getTime() - this.keptDays * DAY_MS);
    return deleteInPages<ProviderDocumentPageCursor>((limit, after) => this.documents.deleteReplacedPageLoadedBefore(before, limit, after), this.batchSize);
  }
}
