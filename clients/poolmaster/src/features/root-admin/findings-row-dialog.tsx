import { cupWords, displayString, enumLabel, eventNameLabel, slotLabel } from '@poolmaster/contract/display-strings';
import { useQuery } from '@tanstack/react-query';
import { DateDisplay, EnumBadge, ReadOnlyDetailModal } from '@/features/shared/ui';
import { listFindingsOptions, type ActivityJobDto, type ProviderSyncFindingDto } from '@/lib/api';
import { startedByText } from './activity-labels';
import { findingsOf, rowKindLabel, rowKindOf, rowSubjectOf, type FindingsRow } from './findings-row-text';
import { providerSeasonPlaceLabel } from './provider-season-place-label';
import { syncFindingReason } from './sync-finding-labels';

type Detail = NonNullable<Parameters<typeof ReadOnlyDetailModal>[0]['details']>[number];

/**
 * One row of Findings in full, to read: what every row has, then what its finding, job or emails
 * add. What can be done about it is in the row's "⋯". The list's own read answers every row whole,
 * so the dialog takes its row from there; a link to a row that has gone opens nothing.
 */
export function FindingsRowDialog({ onClose, rowId }: { onClose: () => void; rowId: string }) {
  const { data: row } = useQuery({ ...listFindingsOptions(), select: ({ rows }) => rows.find((each) => each.rowId === rowId) });
  if (row === undefined) return null;
  return (
    <ReadOnlyDetailModal
      details={[...commonDetails(row), ...findingsOf(row).flatMap(findingDetails), ...(row.failedJob === null ? [] : jobDetails(row.failedJob)), ...(row.failedEmail === null ? [] : emailDetails(row, row.failedEmail))]}
      onCancel={onClose}
      onOpenChange={onClose}
      open
      testId="root-admin-finding-dialog"
      title={rowSubjectOf(row)}
    />
  );
}

/** A detail under its label; nothing where the row has no such value. */
function detail(id: string, label: string, value: Detail['value'] | null): Detail[] {
  return value === null ? [] : [{ id, label, value }];
}

function commonDetails(row: FindingsRow): Detail[] {
  return [
    ...detail('kind', displayString('page.rootAdmin.findingsKind'), rowKindLabel(rowKindOf(row))),
    ...detail('severity', displayString('page.rootAdmin.findingsSeverity'), <EnumBadge enum="ProviderSyncFindingSeverity" value={row.severity} />),
    ...detail('status', displayString('page.rootAdmin.findingsStatus'), <EnumBadge enum="ProviderSyncFindingStatus" value={row.status} />),
    ...detail('sport-league', displayString('page.rootAdmin.findingsSportLeague'), row.sportLeague && row.sportLeague.name),
    ...detail('event', displayString('page.rootAdmin.findingsEvent'), row.sportEvent && eventNameLabel(row.sportEvent)),
  ];
}

/** What a sync finding adds. Its ids carry the finding's own, as a row of overrides shows several. */
function findingDetails(finding: ProviderSyncFindingDto): Detail[] {
  const { adminOverride, competition, cup, participant, provider, providerSeasonPlace, seasonSlot, statusChangedBy, syncKind } = finding;
  const details = [
    ...detail('override', displayString('page.rootAdmin.findingOverride'), adminOverride && enumLabel('AdminOverrideFact', adminOverride.fact)),
    ...detail('provider', displayString('page.rootAdmin.findingProvider'), provider && provider.name),
    ...detail('participant', displayString('page.rootAdmin.findingParticipant'), participant && participant.name),
    ...detail('slot', displayString('page.rootAdmin.findingSlot'), seasonSlot && slotLabel(seasonSlot)),
    ...detail('competition', displayString('page.rootAdmin.findingCompetition'), competition && (competition.name ?? competition.code)),
    ...detail('cup', displayString('page.rootAdmin.findingCup'), cup && displayString('page.rootAdmin.findingCupName', { year: cup.championshipYear, cup: cupWords(cup).name })),
    ...detail('cup-league', displayString('page.rootAdmin.findingCupLeague'), cup && cup.leagueName),
    ...detail('value', displayString('page.rootAdmin.findingFeedValue'), finding.providerValue ?? (providerSeasonPlace && providerSeasonPlaceLabel(providerSeasonPlace))),
    ...detail('value-name', displayString('page.rootAdmin.findingFeedValueName'), finding.providerValueName),
    ...detail('reason', displayString('page.rootAdmin.findingReason'), syncFindingReason(finding)),
    ...detail('sync', displayString('page.rootAdmin.findingSync'), syncKind && enumLabel('ProviderSyncKind', syncKind)),
    ...detail('first-seen', displayString('page.rootAdmin.findingFirstSeen'), <DateDisplay value={finding.firstSeenAt} />),
    ...detail('last-seen', displayString('page.rootAdmin.findingsLastSeen'), <DateDisplay value={finding.lastSeenAt} />),
    ...detail('times-seen', displayString('page.rootAdmin.findingTimesSeen'), finding.seenCount),
    ...detail('status-set', displayString('page.rootAdmin.findingStatusSet'), <DateDisplay value={finding.statusChangedAt} />),
    ...detail('status-set-by', displayString('page.rootAdmin.findingStatusSetBy'), statusChangedBy === null ? displayString('page.rootAdmin.findingStatusSetBySync') : statusChangedBy.displayName),
    ...detail('resettle', displayString('page.rootAdmin.resettleQueuedAt'), finding.resettleQueuedAt && <DateDisplay value={finding.resettleQueuedAt} />),
    ...detail('note', displayString('page.rootAdmin.findingWaiveNote'), finding.waiveNote),
  ];
  return details.map((each) => ({ ...each, id: `${finding.id}-${each.id}` }));
}

function jobDetails(job: ActivityJobDto): Detail[] {
  return [
    ...detail('failed', displayString('page.rootAdmin.findingFailedAt'), job.completedAt && <DateDisplay value={job.completedAt} />),
    ...detail('tries', displayString('page.rootAdmin.findingTries'), job.attempts),
    ...detail('started-by', displayString('page.rootAdmin.findingStartedBy'), startedByText(job)),
    ...detail('reason', displayString('page.rootAdmin.findingReason'), job.errorType && enumLabel('JobErrorType', job.errorType)),
    ...detail('error', displayString('page.rootAdmin.findingError'), job.lastError),
  ];
}

function emailDetails(row: FindingsRow, email: NonNullable<FindingsRow['failedEmail']>): Detail[] {
  return [
    ...detail('not-sent', displayString('page.rootAdmin.findingEmailsNotSent'), email.failedCount),
    ...detail('newest', displayString('page.rootAdmin.findingNewestQueued'), <DateDisplay value={row.at} />),
    ...detail('error', displayString('page.rootAdmin.findingNewestError'), email.newestError),
  ];
}
