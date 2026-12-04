import { displayString } from '@poolmaster/shared/display-strings';
import { ProviderSyncFindingSeverity, SportLeagueIssueType } from '@poolmaster/shared/domain';
import { LinkButton, Notice } from '@/features/shared/ui';
import { buildLeagueOpenFindingsPath } from './sync-findings-links';
import { useSportLeagueOverviewsQuery } from './use-sport-league-overviews';

const TEST_ID = 'root-admin-sport-league-settings';

/**
 * The refused provider switch (#2032): the league's open errors, as the Sports page counts them,
 * and a link to them in Findings. The API refuses the switch while any is open, or until a re-map
 * onto the new provider league has finished; with no open error, it is the re-map that is missing.
 */
export function ProviderSwitchRefusedNotice({ sportLeagueId }: { sportLeagueId: string }) {
  const overviewsQuery = useSportLeagueOverviewsQuery();
  // poolmaster-allow-list-lookup: the Sports page's overviews, one row per sport league, already loaded
  const overview = overviewsQuery.data?.find((league) => league.id === sportLeagueId);
  const findings = overview?.issues.find((issue) => issue.type === SportLeagueIssueType.FINDINGS);
  // The Sports page loaded the overviews before its settings opened: a league with no ERROR row has none.
  const errors = (findings?.type === SportLeagueIssueType.FINDINGS ? findings.items.find((item) => item.severity === ProviderSyncFindingSeverity.ERROR)?.count : undefined) ?? 0;
  return (
    <Notice
      action={(
        <LinkButton data-testid={`${TEST_ID}-open-findings`} size="sm" to={buildLeagueOpenFindingsPath(sportLeagueId, ProviderSyncFindingSeverity.ERROR)} variant="secondary">
          Open Findings
        </LinkButton>
      )}
      data-testid={`${TEST_ID}-switch-refused`}
      title={switchRefusedTitle(errors)}
      tone="warning"
    >
      {displayString('error.PROVIDER_SWITCH_NOT_READY')}
    </Notice>
  );
}

function switchRefusedTitle(errors: number): string {
  if (errors === 0) return 'Run re-mapping onto the new provider league first';
  return `${String(errors)} open ${errors === 1 ? 'error' : 'errors'} in Findings`;
}
