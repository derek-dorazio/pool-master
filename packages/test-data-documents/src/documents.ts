/** The document types, as the API contract states them: the body of a load. */
import type { LoadProviderDocumentData } from '@poolmaster/contract/sdk';
import { zProviderDocument } from '@poolmaster/contract/sdk/schemas';

export type TestDataDocument = LoadProviderDocumentData['body'];
export type DocumentKind = TestDataDocument['kind'];
export type DocumentOf<Kind extends DocumentKind> = Extract<TestDataDocument, { kind: Kind }>;

/** The shape version the API takes for a kind, read from the contract's schema of a load. */
export function shapeVersionOf<Kind extends DocumentKind>(kind: Kind): DocumentOf<Kind>['shapeVersion'] {
  for (const option of zProviderDocument.options) {
    if (option.shape.kind.options.includes(kind as never)) return option.shape.shapeVersion.value as DocumentOf<Kind>['shapeVersion'];
  }
  throw new Error(`The contract takes no ${kind} document`);
}
