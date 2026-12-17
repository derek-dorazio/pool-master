import type { ProviderSyncKind } from '@poolmaster/contract';
import type { GetNewestProviderDocumentData, GetSampleProviderDocumentData } from '@/lib/api';
import { getNewestProviderDocument, getSampleProviderDocument } from '@/lib/api';
import { showToast } from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { saveJsonFile } from '@/lib/save-json-file';

const logger = getLogger().child({ feature: 'root-admin-load-document' });

/** What the download button says, on the row dialog and on the load screen. */
export const LAST_LOADED_DOCUMENT_LABEL = 'Download the last loaded document';

/** The one line under the download: what the file is, and what it is not. */
export const LAST_LOADED_DOCUMENT_HELP = 'The document as it was last loaded. An admin\'s corrections and fills since that load are not in it.';

/** The one line under the sample download: what the file is for. */
export const SAMPLE_DOCUMENT_HELP = 'Nothing is loaded for this sync yet. The sample shows the shape a document takes; it is refused if loaded as it is.';

type DocumentAsked = GetNewestProviderDocumentData['query'] & GetSampleProviderDocumentData['query'];

/** Saves a document the API answered as a file, or shows why it was refused. */
function useDocumentDownload(fetchDocument: (asked: DocumentAsked) => Promise<{ kind: ProviderSyncKind }>, asked: DocumentAsked, fileSuffix: string) {
  return useInvalidatingMutation({
    mutationFn: () => fetchDocument(asked),
    invalidates: [],
    onSuccess: (document) => saveJsonFile(`${document.kind.toLowerCase()}-${fileSuffix}.json`, document),
    onError: (error) => {
      logger.warn({ action: 'loadDocument.download.failed', data: asked, err: error }, 'The document download was refused');
      showToast({ title: extractErrorMessage(error, { fallback: 'We could not download the document right now.' }), tone: 'danger' });
    },
  });
}

/**
 * Saves the last document loaded for a sync as a file (#3282): the starting point for the next
 * load. A sync nothing was loaded for is refused by the API, and the refusal is shown.
 */
export function useLastLoadedDocumentDownload(asked: GetNewestProviderDocumentData['query']) {
  return useDocumentDownload(async (query) => (await getNewestProviderDocument({ query })).data, asked, 'document');
}

/** Saves the API's sample document for a sync nothing was loaded for yet, as a file. */
export function useSampleDocumentDownload(asked: GetSampleProviderDocumentData['query']) {
  return useDocumentDownload(async (query) => (await getSampleProviderDocument({ query })).data, asked, 'sample');
}
