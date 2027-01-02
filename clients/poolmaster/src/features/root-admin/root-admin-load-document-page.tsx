import { ProviderDocumentDownload, ProviderSyncKind } from '@poolmaster/contract';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { z } from 'zod';
import type { ProviderDocumentLoadResponse } from '@/lib/api';
import { LoadDocumentChooseSection } from './load-document-choose-section';
import { LoadDocumentLoadedSection } from './load-document-loaded-section';
import { LOAD_DOCUMENT_DOWNLOAD_PARAM, LOAD_DOCUMENT_EVENT_PARAM, LOAD_DOCUMENT_KIND_PARAM, LOAD_DOCUMENT_LEAGUE_PARAM } from './manage-navigation';
import { ManagePageHeader } from './manage-page-header';

const SyncKindSchema = z.enum(ProviderSyncKind);
const DownloadSchema = z.enum(ProviderDocumentDownload);

/**
 * The one screen that loads a document for a provider that takes them (#3282), opened from a
 * league's or an event's Syncs row. The address only chooses which document the download
 * fetches, the last one loaded or a sample: a document states its own provider league, kind and Season or event, and the API
 * decides what it is for. Three states: choose a file, refused with where each problem is, and
 * loaded with the way to its runs.
 */
export function RootAdminLoadDocumentPage() {
  const [searchParams] = useSearchParams();
  const sportLeagueId = searchParams.get(LOAD_DOCUMENT_LEAGUE_PARAM);
  const kind = SyncKindSchema.safeParse(searchParams.get(LOAD_DOCUMENT_KIND_PARAM));
  const sportEventId = searchParams.get(LOAD_DOCUMENT_EVENT_PARAM);
  const download = DownloadSchema.safeParse(searchParams.get(LOAD_DOCUMENT_DOWNLOAD_PARAM));
  const [loaded, setLoaded] = useState<{ answer: ProviderDocumentLoadResponse; fileName: string } | null>(null);

  return (
    <section className="space-y-6" data-testid="root-admin-load-document-page">
      <ManagePageHeader
        help={(
          <>
            A provider that takes documents syncs when one is loaded. Choose a document file and load it: it is checked
            whole first, and a document with a problem changes nothing.
          </>
        )}
        helpLabel="About loading a document"
        testId="root-admin-load-document-header"
        title="Load a document"
      />
      {loaded === null ? (
        <LoadDocumentChooseSection
          asked={sportLeagueId !== null && kind.success && download.success ? { download: download.data, sync: { sportLeagueId, kind: kind.data, ...(sportEventId !== null && { sportEventId }) } } : null}
          onLoaded={(answer, fileName) => setLoaded({ answer, fileName })}
        />
      ) : (
        <LoadDocumentLoadedSection fileName={loaded.fileName} loaded={loaded.answer} onAgain={() => setLoaded(null)} />
      )}
    </section>
  );
}
