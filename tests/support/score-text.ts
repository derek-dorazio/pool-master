/**
 * A leaderboard's score text read back as a number (#3212), so a test can add, compare or match
 * totals: the API sends a score only as its scoring definition shows it ("+3" and "E" to par,
 * "25" points), never the number. Null stays null.
 */
export function scoreOfText(text: string | null | undefined): number | null {
  if (text === null || text === undefined) return null;
  if (text === 'E') return 0;
  const score = Number(text);
  if (!Number.isInteger(score)) throw new Error(`"${text}" is not a score a leaderboard shows`);
  return score;
}
