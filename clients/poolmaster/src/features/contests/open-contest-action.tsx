import { displayString } from '@poolmaster/contract/display-strings';
import { Button, type StatedRefusal } from '@/features/shared/ui';
import { openContestWrite } from './contest-lifecycle-writes';

/** "Open to league" on the contest's own page: the write asks, and says what holds it back. */
export function OpenContestAction({
  contestId,
  leagueId,
  refusal = null,
}: {
  contestId: string;
  leagueId: string;
  /** Why the league takes no change now, the API's. */
  refusal?: StatedRefusal | null;
}) {
  return (
    <Button
      action={{ write: openContestWrite, request: { path: { id: leagueId, contestId } } }}
      data-action="open"
      data-testid="contest-open-to-league"
      refusal={refusal}
    >
      {displayString('page.contests.openToLeague')}
    </Button>
  );
}
