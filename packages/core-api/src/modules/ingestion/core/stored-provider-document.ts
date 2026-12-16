/**
 * Reading a stored provider document (#3282): the one place a stored document is checked against
 * its kind's current shape, for the adapter whose reads return loaded documents and for the
 * download of the last loaded document.
 */
import type { StoredProviderDocument } from '@poolmaster/shared/db';
import { JobErrorType, type ProviderSyncKind } from '@poolmaster/shared/domain';
import { PROVIDER_DOCUMENT_SHAPE_VERSIONS, ProviderDocumentSchema, type ProviderDocumentOf } from '@poolmaster/shared/dto';

/** A stored document no longer reads as its kind's current shape: a sync of it fails and writes nothing. */
export class ProviderDocumentUnreadableError extends Error {
  /** Activity's Error column (#1861). */
  readonly jobErrorType = JobErrorType.PROVIDER_ERROR;

  constructor(readonly providerDocumentId: string, reason: string) {
    super(`Provider document ${providerDocumentId} cannot be read: ${reason}. Load it again in the current shape.`);
    this.name = 'ProviderDocumentUnreadableError';
  }
}

function isKind<Kind extends ProviderSyncKind>(document: ProviderDocumentOf<ProviderSyncKind>, kind: Kind): document is ProviderDocumentOf<Kind> {
  return document.kind === kind;
}

/**
 * The stored document decoded by its kind's current shape. Throws `ProviderDocumentUnreadableError`
 * for one loaded in another shape version, one that no longer fits the shape, or one of another kind.
 */
export function readStoredProviderDocument<Kind extends ProviderSyncKind>(stored: StoredProviderDocument, kind: Kind): ProviderDocumentOf<Kind> {
  if (stored.shapeVersion !== PROVIDER_DOCUMENT_SHAPE_VERSIONS[kind]) {
    throw new ProviderDocumentUnreadableError(stored.id, `it was loaded in shape version ${String(stored.shapeVersion)} and ${kind} documents are now version ${String(PROVIDER_DOCUMENT_SHAPE_VERSIONS[kind])}`);
  }
  const parsed = ProviderDocumentSchema.safeParse(stored.document);
  if (!parsed.success) throw new ProviderDocumentUnreadableError(stored.id, parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; '));
  const document = parsed.data;
  if (!isKind(document, kind)) throw new ProviderDocumentUnreadableError(stored.id, `it is a ${document.kind} document stored as ${kind}`);
  return document;
}
