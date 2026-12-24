import type { TestDataDocument } from './documents';

/**
 * The later document that states all the one at `index` does, so the run sends that one only (#3715).
 *
 * A document an earlier run already took (at or before `sentThrough`, the last one an earlier run
 * sent) is left to the last due document of its sync and scope, wherever it sits: what it states
 * is loaded already, so the order it came in no longer matters, and a run at each moment reads it
 * once and never sends an event's scores backwards.
 *
 * A document no run took yet is left only to the next due document of the same sync and scope,
 * when no due document of another sync comes between them. What one sync writes can depend on what
 * another wrote before it, as a FIELD's games must be held before the box scores that name them: a
 * set played to its end in one run is then sent in the order its moments came, and leaves what a
 * run at each moment would.
 */
export function supersedingDocument<Entry extends { file: string; dueAt: string | null; document: TestDataDocument }>(
  documents: readonly Entry[],
  index: number,
  isDue: (dueAt: string | null) => boolean,
  sentThrough = -1,
): Entry | null {
  const committed = documents[index]?.document;
  if (committed === undefined) return null;
  const later = documents.slice(index + 1).filter((each) => isDue(each.dueAt));
  if (index <= sentThrough) {
    return later.filter((each) => each.document.kind === committed.kind && sameScope(each.document, committed)).at(-1) ?? null;
  }
  for (const each of later) {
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
