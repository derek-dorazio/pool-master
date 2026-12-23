import { join } from 'node:path';
import { readDocumentSet } from '@poolmaster/test-data-documents/read-set';
import { supersedingDocument } from '@poolmaster/test-data-documents/superseding-document';

const SETS = join(__dirname, '../../../packages/test-data-documents/sets');
const nflPlayoffs = () => readDocumentSet(join(SETS, 'american-football-2026-nfl-playoffs', 'nfl'));
const allDue = () => true;

describe('supersedingDocument (#3715)', () => {
  it('sends a played set\'s field and score documents in the order their moments came, skipping only a document the next due one of its own sync restates', () => {
    const set = nflPlayoffs();
    const skipped = set.documents.flatMap((entry, index) => {
      const later = supersedingDocument(set.documents, index, allDue);
      return later === null ? [] : [[entry.file, later.file]];
    });

    // Each round's FIELD is sent after the scores before it, so a reseeded round is placed from a final round.
    expect(skipped.some(([file]) => file.endsWith('-field.json'))).toBe(false);
    // Only scores followed straight by more of the same event's scores are left out.
    expect(skipped.every(([file, later]) => {
      const at = set.documents.findIndex((entry) => entry.file === file);
      return set.documents[at + 1]?.file === later && file.endsWith('-scores.json');
    })).toBe(true);
    expect(skipped.length).toBeGreaterThan(0);
  });

  it('skips nothing for a document whose next document of its own sync is not due yet', () => {
    const set = nflPlayoffs();
    const firstScores = set.documents.findIndex((entry) => entry.file.endsWith('-scores.json'));
    const dueAt = set.documents[firstScores]?.dueAt ?? null;
    expect(supersedingDocument(set.documents, firstScores, (each) => each !== null && dueAt !== null && each <= dueAt)).toBeNull();
  });
});
