/**
 * The last document loaded for one of a sport league's syncs (#3282): what a root admin downloads
 * to edit and load back. It is the document as it was loaded, encoded through its schema, never
 * built from the product's rows: a correction or fill an admin made since that load is not in it.
 */
import type { ProviderDocumentRepository } from '@poolmaster/shared/db';
import { z } from 'zod';
import { ProviderDocumentSchema, type ProviderDocumentWire } from '@poolmaster/shared/dto';
import { ProviderDocumentUnreadableError, readStoredProviderDocument } from './core/stored-provider-document';
import { ProviderDocumentReadError, type ProviderDocumentQuery, type ProviderDocumentScopes } from './provider-document-scope';

export interface NewestProviderDocumentReaderDeps {
  scopes: Pick<ProviderDocumentScopes, 'resolve'>;
  documents: Pick<ProviderDocumentRepository, 'findNewest'>;
}

export class NewestProviderDocumentReader {
  constructor(private readonly deps: NewestProviderDocumentReaderDeps) {}

  /**
   * The newest document loaded for the league's sync of this kind, at the provider league it syncs
   * from, under the scope `ProviderDocumentScopes.resolve` gives (with its refusals).
   *
   * 404 PROVIDER_DOCUMENT_NOT_LOADED when nothing was loaded for the scope, or the event or Season
   * has no id at its provider; 422 PROVIDER_DOCUMENT_UNREADABLE for a stored document that no
   * longer reads as its kind's shape.
   */
  async read(query: ProviderDocumentQuery): Promise<ProviderDocumentWire> {
    const { league, mapping, scope } = await this.deps.scopes.resolve(query);
    // An event or Season its provider has no id for has nothing loaded for it.
    const stored = scope === null ? null : await this.deps.documents.findNewest([mapping.providerLeagueId], scope);
    if (stored === null) {
      throw new ProviderDocumentReadError(`No ${query.kind} document has been loaded for ${league.name} from ${mapping.providerName} for this yet.`, 'PROVIDER_DOCUMENT_NOT_LOADED');
    }
    try {
      return z.encode(ProviderDocumentSchema, readStoredProviderDocument(stored, query.kind));
    } catch (error) {
      if (error instanceof ProviderDocumentUnreadableError) throw new ProviderDocumentReadError(error.message, 'PROVIDER_DOCUMENT_UNREADABLE');
      throw error;
    }
  }
}
