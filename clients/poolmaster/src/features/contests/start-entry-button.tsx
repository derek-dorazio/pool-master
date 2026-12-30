import { displayString } from '@poolmaster/contract/display-strings';
import { useNavigate } from 'react-router';
import { enterContestMutation, type ContestDetailDto } from '@/lib/api';
import { apiWrite, useWrite } from '@/lib/api-writes';
import { extractErrorMessage } from '@/lib/errors';
import { buildLeagueContestEntryPath } from '@/features/leagues/league-routing';
import { Button, Notice } from '@/features/shared/ui';
import type { StartEntryAction } from './start-entry-action';
import { contestEntryWriteReads } from './use-contest-entries';

const startEntryWrite = apiWrite(enterContestMutation, {
  invalidates: (_answer, request) => contestEntryWriteReads(request.path.contestId),
  saved: () => ({ title: displayString('page.contests.startEntryDone'), tone: 'success' }),
  log: { feature: 'start-entry-button', action: 'contestEntry.start' },
});

function refusal(error: Error | null) {
  return extractErrorMessage(error, { fallback: displayString('page.contests.startEntryFailed') });
}

/**
 * Make your picks / Create another entry (#1739): starts a new entry for the viewer's team and
 * opens its pick screen at once, so the button never lands on the contest page. A refusal, such
 * as the team's entry limit, shows beneath it and the viewer stays where they are.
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
  action: StartEntryAction;
  /** The contest the entry is started in. */
  contest: Pick<ContestDetailDto, 'id'>;
  label: string;
  leagueCode: string;
  size?: 'sm';
  testId: string;
  /** `secondary` beside another action, such as Add entry beside Edit picks on League Home; `inverse` beside it on a navy hero. */
  variant?: 'inverse' | 'secondary';
}) {
  const navigate = useNavigate();
  const startEntry = useWrite(startEntryWrite);
  const start = async () => {
    const outcome = await startEntry.run({ path: { contestId: contest.id } });
    if (outcome.saved) void navigate(buildLeagueContestEntryPath(leagueCode, contest.id, outcome.answer.entry.id));
  };

  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        data-action={action}
        data-testid={testId}
        isLoading={startEntry.isPending}
        onClick={() => void start()}
        size={size}
        variant={variant}
      >
        {label}
      </Button>
      {startEntry.error === null ? null : (
        <Notice data-testid={`${testId}-error`} tone="danger">
          {refusal(startEntry.error)}
        </Notice>
      )}
    </div>
  );
}
