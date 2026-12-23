import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readDocumentSet } from '@poolmaster/test-data-documents/read-set';

const SETS = join(__dirname, '../../../packages/test-data-documents/sets');
const setFolders = readdirSync(SETS).flatMap((file) => readdirSync(join(SETS, file)).map((league) => join(SETS, file, league))).filter((folder) => statSync(folder).isDirectory());

describe('the committed test data document sets', () => {
  it('has at least one set', () => {
    expect(setFolders.length).toBeGreaterThan(0);
  });

  it.each(setFolders)('%s holds only documents the API takes, in load order: its EVENTS document first, each event\'s FIELD document before its scores', (folder) => {
    const set = readDocumentSet(folder);
    expect(set.documents[0]?.document.kind).toBe('EVENTS');
    const fielded = new Set<string>();
    for (const { document, dueAt } of set.documents) {
      if (document.kind === 'FIELD') fielded.add(document.eventReadId);
      if (document.kind === 'SCORES') {
        expect(fielded.has(document.eventReadId)).toBe(true);
        expect(dueAt).not.toBeNull();
      }
    }
  });
});
