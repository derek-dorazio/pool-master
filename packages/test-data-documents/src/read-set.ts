/** A document set read from its folder: its `manifest.json` and the documents it names. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { documentSetOf, type DocumentSet } from './document-set';

export function readDocumentSet(folder: string): DocumentSet {
  const manifest: unknown = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'));
  const files = typeof manifest === 'object' && manifest !== null && 'documents' in manifest && Array.isArray(manifest.documents)
    ? manifest.documents.flatMap((each: unknown) => (typeof each === 'object' && each !== null && 'file' in each && typeof each.file === 'string' ? [each.file] : []))
    : [];
  const seatsFile = join(folder, 'seats.json');
  const seats: unknown = existsSync(seatsFile) ? JSON.parse(readFileSync(seatsFile, 'utf8')) : [];
  return documentSetOf(manifest, new Map(files.map((file) => [file, JSON.parse(readFileSync(join(folder, file), 'utf8')) as unknown])), seats);
}

/** The repository's committed sets: `sets/<file>/<league>`, each a folder `readDocumentSet` reads. */
export const COMMITTED_SETS = join(__dirname, '..', 'sets');

/** A committed set, by its folder under `sets` (such as `golf-2026/pga`). */
export function readCommittedSet(path: string): DocumentSet {
  return readDocumentSet(join(COMMITTED_SETS, path));
}
