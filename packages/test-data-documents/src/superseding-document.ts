import type { TestDataDocument } from './documents';

/**
 * The later document that states all the one at `index` does, so the run sends that one only: the
 * next due document of the same sync and scope, when no due document of another sync comes between
 * them (#3715). What one sync writes can depend on what another wrote before it, as a reseeded
 * round's games are placed only once the round before is final: a set played to its end in one
 * run is then sent in the order its moments came, and leaves what a run at each moment would.
 */
export function supersedingDocument<Entry extends { file: string; dueAt: string | null; document: TestDataDocument }>(
  documents: readonly Entry[],
  index: number,
  isDue: (dueAt: string | null) => boolean,
): Entry | null {
  const committed = documents[index]?.document;
  if (committed === undefined) return null;
  for (const each of documents.slice(index + 1)) {
    if (!isDue(each.dueAt)) continue;
    if (each.document.kind !== committed.kind) return null;
    if (sameScope(each.document, committed)) return each;
  }
  return null;
}

function sameScope(a: TestDataDocument, b: TestDataDocument): boolean {
  if ('eventReadId' in a && 'eventReadId' in b) return a.eventReadId === b.eventReadId;
  if ('providerSeasonId' in a && 'providerSeasonId' in b) return a.providerSeasonId === b.providerSeasonId;
  return false;
}
