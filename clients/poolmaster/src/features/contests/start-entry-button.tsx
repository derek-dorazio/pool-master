import { displayString } from '@poolmaster/contract/display-strings';
import { useNavigate } from 'react-router';
import { enterContest } from '@/lib/api';
import { extractErrorMessage } from '@/lib/errors';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { buildLeagueContestEntryPath } from '@/features/leagues/league-routing';
import { Button, Notice } from '@/features/shared/ui';
import type { StartEntryAction } from './start-entry-action';
import { entryWriteReads } from './use-contest-entries';
import type { ContestDetailDto } from '@/lib/api';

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
  /** The contest the entry is started in, and its league (whose My entries it changes). */
  contest: Pick<ContestDetailDto, 'id' | 'leagueId'>;
  label: string;
  leagueCode: string;
  size?: 'sm';
  testId: string;
  /** `secondary` beside another action, such as Add entry beside Edit picks on League Home; `inverse` beside it on a navy hero. */
  variant?: 'inverse' | 'secondary';
}) {
  const navigate = useNavigate();
  const startEntry = useInvalidatingMutation({
    mutationFn: async () => {
      const response = await enterContest({ path: { contestId: contest.id } });
      return response.data.entry;
    },
    onSuccess: (entry) => {
      void navigate(buildLeagueContestEntryPath(leagueCode, contest.id, entry.id));
    },
    invalidates: entryWriteReads(contest),
  });

  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        data-action={action}
        data-testid={testId}
        isLoading={startEntry.isPending}
        // The mutation's own error state shows a refusal.
        onClick={() => void startEntry.mutateAsync().catch(() => undefined)}
        size={size}
        variant={variant}
      >
        {label}
      </Button>
      {startEntry.isError ? (
        <Notice data-testid={`${testId}-error`} tone="danger">
          {refusal(startEntry.error)}
        </Notice>
      ) : null}
    </div>
  );
}
