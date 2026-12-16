import type { GetNewestProviderDocumentData } from '@/lib/api';
import { getNewestProviderDocument } from '@/lib/api';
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

/**
 * Saves the last document loaded for a sync as a file (#3282): the starting point for the next
 * load. A sync nothing was loaded for is refused by the API, and the refusal is shown.
 */
export function useLastLoadedDocumentDownload(asked: GetNewestProviderDocumentData['query']) {
  return useInvalidatingMutation({
    mutationFn: async () => {
      const response = await getNewestProviderDocument({ query: asked });
      return response.data;
    },
    invalidates: [],
    onSuccess: (document) => saveJsonFile(`${document.kind.toLowerCase()}-document.json`, document),
    onError: (error) => {
      logger.warn({ action: 'loadDocument.download.failed', data: asked, err: error }, 'The last loaded document was refused');
      showToast({ title: extractErrorMessage(error, { fallback: 'We could not download the document right now.' }), tone: 'danger' });
    },
  });
}
