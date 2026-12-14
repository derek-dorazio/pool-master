import { useSelectionStateQuery } from './use-selection-state';

/**
 * The contest's room as anyone in the league sees it, read for the draw: whether it has run
 * (`drawnAt`) and how many golfers it deals each entry (`rosterSize`). No entry is named, so the
 * commissioner need not have one.
 */
export function useContestDrawState(contestId: string) {
  return useSelectionStateQuery(contestId, null);
}
