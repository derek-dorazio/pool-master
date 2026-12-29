import type { ContestEntrySlotStandingResult, ContestEntrySlotTotal } from '@poolmaster/shared/db';

/**
 * Slot standing rows totalled an entry, in entry id order, as
 * `ContestEntrySlotStandingRepository.sumByEntryOfContest` answers them from the database: a
 * score, or a correct-pick count, stays null until some row has one. For the in-memory stores
 * that stand in for that read.
 */
export function sumSlotStandingsByEntry(rows: Iterable<Pick<ContestEntrySlotStandingResult, 'contestEntryId' | 'totalScore' | 'scoredPickCount' | 'correctPickCount' | 'asOf'>>): ContestEntrySlotTotal[] {
  const totals = new Map<string, ContestEntrySlotTotal>();
  for (const row of rows) {
    const total = totals.get(row.contestEntryId) ?? { contestEntryId: row.contestEntryId, totalScore: null, scoredPickCount: 0, correctPickCount: null, asOf: null };
    totals.set(row.contestEntryId, {
      contestEntryId: row.contestEntryId,
      totalScore: row.totalScore === null ? total.totalScore : (total.totalScore ?? 0) + row.totalScore,
      scoredPickCount: total.scoredPickCount + row.scoredPickCount,
      correctPickCount: row.correctPickCount === null ? total.correctPickCount : (total.correctPickCount ?? 0) + row.correctPickCount,
      asOf: row.asOf !== null && (total.asOf === null || row.asOf > total.asOf) ? row.asOf : total.asOf,
    });
  }
  return [...totals.values()].sort((left, right) => (left.contestEntryId < right.contestEntryId ? -1 : left.contestEntryId > right.contestEntryId ? 1 : 0));
}
