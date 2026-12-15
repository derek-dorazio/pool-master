import { displayString } from '@poolmaster/contract/display-strings';
import type { ReactElement } from 'react';
import {
  EmptyState,
  ErrorState,
  LinkButton,
  LoadingState,
  PendingPage,
} from '@/features/shared/ui';
import { hasErrorCode } from '@/lib/errors';
import type { useLeagueSquadQuery } from './use-league-squad-query';

/**
 * What a team's page shows while its team loads, when it fails, and when it is not found; null
 * once the team is there. The member's page and the commissioner's page share it.
 */
export function teamLoadState({ allMembersPath, query, testId }: {
  allMembersPath: string;
  query: ReturnType<typeof useLeagueSquadQuery>;
  testId: string;
}): ReactElement | null {
  if (query.isLoading) {
    return <PendingPage spacing={8} testId={`${testId}-pending`}><LoadingState body={displayString('page.teams.adminEditLoadingThisMember')} testId={`${testId}-loading`} /></PendingPage>;
  }
  if (query.isError && !hasErrorCode(query.error, 'SQUAD_NOT_FOUND')) {
    return <PendingPage spacing={8} testId={`${testId}-pending`}><ErrorState body={displayString('page.teams.manageTeamWeCouldnT')} onRetry={() => void query.refetch()} testId={`${testId}-error`} title={displayString('page.teams.manageTeamMemberUnavailable')} /></PendingPage>;
  }
  if (!query.data) {
    return (
      <EmptyState
        action={<LinkButton to={allMembersPath} variant="secondary">{displayString('page.teams.manageTeamAllMembers')}</LinkButton>}
        body={displayString('page.teams.manageTeamTheyMayHave')}
        testId={`${testId}-not-found`}
        title={displayString('page.teams.manageTeamThisMemberIsn')}
      />
    );
  }
  return null;
}
