import { displayString } from '@poolmaster/contract/display-strings';
import { Button } from '@/features/shared/ui';
import { openContestWrite } from './contest-lifecycle-writes';

/** "Open to league" on the contest's own page: the write asks, and says what holds it back. */
export function OpenContestAction({
  contestId,
  leagueId,
}: {
  contestId: string;
  leagueId: string;
}) {
  return (
    <Button
      action={{ write: openContestWrite, request: { path: { id: leagueId, contestId } } }}
      data-action="open"
      data-testid="contest-open-to-league"
    >
      {displayString('page.contests.openToLeague')}
    </Button>
  );
}
