import { displayString } from '@poolmaster/contract/display-strings';
import { useNavigate } from 'react-router';
import { enterContestMutation, type ContestDetailDto } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { buildLeagueContestEntryPath } from '@/features/leagues/league-routing';
import { Button } from '@/features/shared/ui';
import { contestEntryWriteReads } from '../use-contest-entries';
import type { StartEntryAction } from './start-entry-action';

const startEntryWrite = apiWrite(enterContestMutation, {
  invalidates: (_answer, request) => contestEntryWriteReads(request.path.contestId),
  saved: () => ({ title: displayString('page.contests.startEntryDone'), tone: 'success' }),
  refused: { fallback: displayString('page.contests.startEntryFailed') },
  log: { feature: 'start-entry-button', action: 'contestEntry.start' },
});

/**
 * Make your picks / Create another entry (#1739): starts a new entry for the viewer's team and
 * opens its pick screen at once, so the button never lands on the contest page. A refusal, such
 * as the team's entry limit, shows in the app message and the viewer stays where they are.
 */
export function StartEntryButton({
  action,
  contest,
  label,
  leagueCode,
  size,
  testId,
  variant,
}: {
  /** Which way in it is, which the browser spec compares with what the API allows: `firstEntryAction` for a first entry. */
  action: StartEntryAction;
  /** The contest the entry is started in. */
  contest: Pick<ContestDetailDto, 'id'>;
  /** The button's words, which follow the action and where it stands. */
  label: string;
  leagueCode: string;
  size?: 'sm';
  testId: string;
  /** `secondary` beside another action, such as Add entry beside Edit picks on League Home; `inverse` beside it on a navy hero. */
  variant?: 'inverse' | 'secondary';
}) {
  const navigate = useNavigate();

  return (
    <Button
      action={{
        write: startEntryWrite,
        request: { path: { contestId: contest.id } },
        then: (answer) => void navigate(buildLeagueContestEntryPath(leagueCode, contest.id, answer.entry.id)),
      }}
      data-action={action}
      data-testid={testId}
      size={size}
      variant={variant}
    >
      {label}
    </Button>
  );
}
