/**
 * A sample document for one of a sport league's syncs (#3283): its kind's example document
 * (`providerDocumentExampleOf`, the one its schema publishes as its OpenAPI example) with the
 * header filled from the scope asked for, so a root admin starts a league's first load from a
 * document that already names the right provider league and Season or event. The body is the
 * example's, plainly example values; a load of it unchanged is refused
 * (`refuseTheSample` in `provider-document-service.ts`).
 */
import { ProviderSyncKind, syncsOnSchedule } from '@poolmaster/shared/domain';
import { documentCoversOneEvent, providerDocumentExampleOf, type ProviderDocumentWire } from '@poolmaster/shared/dto';
import { ProviderDocumentReadError, type ProviderDocumentQuery, type ProviderDocumentScopes } from './provider-document-scope';

export interface SampleProviderDocumentReaderDeps {
  scopes: Pick<ProviderDocumentScopes, 'resolve'>;
}

export class SampleProviderDocumentReader {
  constructor(private readonly deps: SampleProviderDocumentReaderDeps) {}

  /**
   * The sample of the league's sync of this kind, under the scope `ProviderDocumentScopes.resolve`
   * gives (with its refusals): the kind's provider code and provider league code, and the
   * provider's id for the Season, or the id the event is read by.
   *
   * 422 PROVIDER_TAKES_NO_DOCUMENTS where the kind's provider syncs on the schedule (it is read over the network); 422
   * PROVIDER_DOCUMENT_SCOPE_NOT_NAMED where the Season or event has no id at the provider yet.
   */
  async read(query: ProviderDocumentQuery): Promise<ProviderDocumentWire> {
    const { league, mapping, scope } = await this.deps.scopes.resolve(query);
    if (syncsOnSchedule(mapping.providerSyncStart)) {
      throw new ProviderDocumentReadError(`${league.name} syncs its ${query.kind} from ${mapping.providerName}, which is read over the network and takes no loaded documents.`, 'PROVIDER_TAKES_NO_DOCUMENTS');
    }
    if (scope === null) {
      throw new ProviderDocumentReadError(`${mapping.providerName} has no id for this ${documentCoversOneEvent(query.kind) ? 'event' : 'Season'} of ${league.name} yet, so no document can name it. Give it its provider id first.`, 'PROVIDER_DOCUMENT_SCOPE_NOT_NAMED');
    }
    const header = { providerCode: mapping.providerCode, providerLeagueCode: mapping.providerLeagueCode };
    switch (scope.syncKind) {
      case ProviderSyncKind.EVENTS:
      case ProviderSyncKind.ROSTER:
        return { ...providerDocumentExampleOf(scope.syncKind), ...header, providerSeasonId: scope.providerSeasonId };
      case ProviderSyncKind.FIELD:
      case ProviderSyncKind.SCORES:
      case ProviderSyncKind.BOX_SCORES:
        return { ...providerDocumentExampleOf(scope.syncKind), ...header, eventReadId: scope.eventReadId };
    }
  }
}
