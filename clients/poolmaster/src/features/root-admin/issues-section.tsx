import { assertNever, SportLeagueIssueType } from '@poolmaster/contract';
import { displayString, enumLabel, eventNameLabel } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import { actionOf, SectionCard, SectionRow, SectionRows } from '@/features/shared/ui';
import type { SportLeagueIssue } from './sport-league-overview-text';
import { syncFailedText } from './sport-league-overview-text';
import { SyncRunByIdDialog } from './sync-run-by-id-dialog';
import { buildLeagueOpenFindingsPath } from './sync-findings-links';

/**
 * What needs a root admin on a sport league's or an event's page: the page's first section, drawn
 * only while the API lists an issue, a row per item, each leading to where it is put right. Open
 * findings lead to Findings, a failed sync to its run, and a held release to `releasePath`.
 */
export function IssuesSection({ issues, releasePath, sportLeagueId, testId }: {
  issues: readonly SportLeagueIssue[];
  /** Where a held release of this event is put right. */
  releasePath: (sportEventId: string) => string;
  /** The league its open findings are listed by. */
  sportLeagueId: string;
  testId: string;
}) {
  const [openSyncRunId, setOpenSyncRunId] = useState<string | null>(null);
  if (issues.length === 0) return null;
  return (
    <SectionCard testId={testId} title={displayString('page.rootAdmin.issuesTitle')}>
      <SectionRows>
        {issues.flatMap((issue) => issueRows(issue, { openRun: setOpenSyncRunId, releasePath, sportLeagueId, testId }))}
      </SectionRows>
      {openSyncRunId === null ? null : <SyncRunByIdDialog onClose={() => setOpenSyncRunId(null)} syncRunId={openSyncRunId} />}
    </SectionCard>
  );
}

function issueRows(issue: SportLeagueIssue, { openRun, releasePath, sportLeagueId, testId }: {
  openRun: (syncRunId: string) => void;
  releasePath: (sportEventId: string) => string;
  sportLeagueId: string;
  testId: string;
}) {
  switch (issue.type) {
    case SportLeagueIssueType.FINDINGS:
      return issue.items.map(({ count, severity }) => (
        <SectionRow
          facts={displayString('page.rootAdmin.issueFindingsOpen', { count })}
          key={severity}
          name={displayString('page.rootAdmin.issueFindings', { severity: enumLabel('ProviderSyncFindingSeverity', severity) })}
          testId={`${testId}-findings-${severity}`}
          to={buildLeagueOpenFindingsPath(sportLeagueId, severity)}
        />
      ));
    case SportLeagueIssueType.SYNC:
      return issue.items.map(({ label, occurredAt, syncKind, target }) => (
        <SectionRow
          actions={[actionOf.opens({ label: displayString('page.rootAdmin.issueOpenRun'), opens: () => openRun(target.id), testId: `${testId}-run-${target.id}` })]}
          facts={label}
          key={target.id}
          name={syncFailedText(syncKind)}
          testId={`${testId}-sync-${target.id}`}
          value={{ kind: 'datetime', value: occurredAt }}
        />
      ));
    case SportLeagueIssueType.RELEASE:
      return issue.items.map((item) => (
        <SectionRow
          facts={item.failedChecks.map((check) => enumLabel('ReleaseCheckKey', check)).join(', ')}
          key={item.target.id}
          name={displayString('page.rootAdmin.issueReleaseHeld', { event: eventNameLabel(item) })}
          testId={`${testId}-release-${item.target.id}`}
          to={releasePath(item.target.id)}
          value={{ kind: 'datetime', value: item.occurredAt }}
        />
      ));
    default:
      return assertNever(issue);
  }
}
