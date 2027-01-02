import type { ProviderDocumentDownload } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import { showToast } from '@/features/shared/ui';
import { getNewestProviderDocument, getSampleProviderDocument, type GetNewestProviderDocumentData } from '@/lib/api';
import { extractErrorMessage } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { saveJsonFile } from '@/lib/save-json-file';

const logger = getLogger().child({ feature: 'root-admin-load-document' });

type SyncAsked = GetNewestProviderDocumentData['query'];

/** A document to start the next load from: the sync it is for, and which of the API's two downloads its row offers. */
export type StartingDocumentAsked = { download: ProviderDocumentDownload; sync: SyncAsked };

const DOWNLOADS = {
  LAST_LOADED: { fetchDocument: async (sync: SyncAsked) => (await getNewestProviderDocument({ query: sync })).data, fileSuffix: 'document' },
  SAMPLE: { fetchDocument: async (sync: SyncAsked) => (await getSampleProviderDocument({ query: sync })).data, fileSuffix: 'sample' },
} satisfies Record<ProviderDocumentDownload, unknown>;

/** Saves the document asked for as a file (#3282, #3283), or shows why the API refused it. */
export function useStartingDocumentDownload({ download, sync }: StartingDocumentAsked) {
  const { fetchDocument, fileSuffix } = DOWNLOADS[download];
  return useInvalidatingMutation({
    mutationFn: () => fetchDocument(sync),
    invalidates: [],
    onSuccess: (document) => saveJsonFile(`${document.kind.toLowerCase()}-${fileSuffix}.json`, document),
    onError: (error) => {
      logger.warn({ action: 'loadDocument.download.failed', data: sync, err: error }, 'The document download was refused');
      showToast({ title: extractErrorMessage(error, { fallback: displayString('page.rootAdmin.documentNotDownloaded') }), tone: 'danger' });
    },
  });
}
