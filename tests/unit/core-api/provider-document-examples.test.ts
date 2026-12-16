import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ProviderSyncKind } from '@poolmaster/shared/domain';
import { ProviderDocumentSchema } from '@poolmaster/shared/dto';

// The example documents in docs/PROVIDER-DOCUMENT-LOADING.md (#3282) are what a root admin starts a
// league's first load from, so each is read from the page itself and parsed by the document schema.

const PAGE = readFileSync(path.resolve(__dirname, '../../../docs/PROVIDER-DOCUMENT-LOADING.md'), 'utf8');

function exampleDocuments(): unknown[] {
  const [, afterHeading = ''] = PAGE.split('\n## Example documents\n');
  const [section = ''] = afterHeading.split('\n## ');
  return [...section.matchAll(/```json\n([\s\S]*?)\n```/g)].map((block) => JSON.parse(block[1]) as unknown);
}

describe('the example provider documents in the docs', () => {
  it('each parse as a document of the current shape, exactly as the page shows them', () => {
    const examples = exampleDocuments();

    expect(examples.length).toBeGreaterThan(0);
    for (const example of examples) {
      expect(ProviderDocumentSchema.safeParse(example)).toMatchObject({ success: true });
    }
  });

  it('show one document of every sync kind, so no kind is left without a starting point', () => {
    const kinds = exampleDocuments().map((example) => ProviderDocumentSchema.parse(example).kind);

    expect([...kinds].sort()).toEqual(Object.values(ProviderSyncKind).sort());
  });
});
