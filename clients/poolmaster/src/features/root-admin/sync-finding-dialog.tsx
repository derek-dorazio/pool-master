import { cupWords, enumLabel, eventNameLabel, slotLabel } from '@poolmaster/contract/display-strings';
import {
  DateDisplay,
  DetailEditModal,
  Notice,
  StatusBadge,
  type DetailAction,
} from '@/features/shared/ui';
import type { ProviderSyncFindingDto } from '@/lib/api';
import { providerSeasonPlaceLabel } from './provider-season-place-label';
import { SYNC_FINDING_SEVERITY_TONES, SYNC_FINDING_STATUS_TONES, syncFindingReason, syncFindingTitle } from './sync-finding-labels';
import { useSyncFindingActions } from './use-sync-finding-actions';
import { ResettleQueuedAt } from './resettle-queued-at';
import { SLOT_RESETTLE_WORDS } from './slot-resettle-text';

const NONE = '—';

/**
 * One sync finding's dialog on Findings (#1999), opened by ⤢ on its row: its Details, then the
 * actions the API says it offers (rules/ux-rules.md §12 item 14), the same ones its row offers
 * (`useSyncFindingActions`, #3308). View only; each action is its own button.
 */
export function SyncFindingDialog({ finding, onClose }: { finding: ProviderSyncFindingDto; onClose: () => void }) {
  const testId = 'root-admin-sync-finding-dialog';
  const { partsOf, dialogs, errorText } = useSyncFindingActions(finding, testId);

  const actions: DetailAction[] = finding.actions.map((action) => ({
    id: action,
    name: enumLabel('ProviderSyncFindingAction', action),
    ...partsOf(action),
    testId: `${testId}-action-${action}`,
  }));

  return (
    <>
      <DetailEditModal
        actions={actions}
        facts={[
          { id: 'severity', label: 'Severity', value: <StatusBadge tone={SYNC_FINDING_SEVERITY_TONES[finding.severity]}>{enumLabel('ProviderSyncFindingSeverity', finding.severity)}</StatusBadge>, testId: `${testId}-severity` },
          { id: 'status', label: 'Status', value: <StatusBadge tone={SYNC_FINDING_STATUS_TONES[finding.status]}>{enumLabel('ProviderSyncFindingStatus', finding.status)}</StatusBadge>, testId: `${testId}-status` },
          { id: 'league', label: 'Sport league', value: finding.sportLeague.name, testId: `${testId}-league` },
          { id: 'event', label: 'Event', value: finding.sportEvent === null ? NONE : eventNameLabel(finding.sportEvent), testId: `${testId}-event` },
          { id: 'provider', label: 'Provider', value: finding.provider?.name ?? NONE, testId: `${testId}-provider` },
          ...(finding.participant === null ? [] : [{ id: 'participant', label: 'Participant', value: finding.participant.name, testId: `${testId}-participant` }]),
          ...(finding.seasonSlot === null ? [] : [{ id: 'slot', label: 'Slot', value: slotLabel(finding.seasonSlot), testId: `${testId}-slot` }]),
          ...(finding.adminOverride === null ? [] : [{ id: 'override', label: 'Your entry', value: enumLabel('AdminOverrideFact', finding.adminOverride.fact), testId: `${testId}-override` }]),
          ...(finding.competition === null ? [] : [{ id: 'competition', label: 'Competition', value: finding.competition.name ?? finding.competition.code, testId: `${testId}-competition` }]),
          ...(finding.cup === null ? [] : [{
            id: 'cup',
            label: 'Cup',
            value: `${String(finding.cup.championshipYear)} ${cupWords(finding.cup).name}`,
            detail: finding.cup.leagueName,
            testId: `${testId}-cup`,
          }]),
          {
            id: 'value',
            label: 'Feed value',
            value: finding.providerValue ?? (finding.providerSeasonPlace === null ? NONE : providerSeasonPlaceLabel(finding.providerSeasonPlace)),
            detail: finding.providerValueName ?? undefined,
            testId: `${testId}-value`,
          },
          ...(finding.reason === null ? [] : [{ id: 'reason', label: 'Reason', value: syncFindingReason(finding), testId: `${testId}-reason` }]),
          ...(finding.syncKind === null ? [] : [{ id: 'sync', label: 'Sync', value: enumLabel('ProviderSyncKind', finding.syncKind), testId: `${testId}-sync` }]),
          { id: 'first-seen', label: 'First seen', value: <DateDisplay value={finding.firstSeenAt} />, testId: `${testId}-first-seen` },
          { id: 'last-seen', label: 'Last seen', value: <DateDisplay value={finding.lastSeenAt} />, detail: `${String(finding.seenCount)} times`, testId: `${testId}-last-seen` },
          {
            id: 'changed',
            label: 'Status set',
            value: <DateDisplay value={finding.statusChangedAt} />,
            detail: finding.statusChangedBy === null ? 'By the sync' : `By ${finding.statusChangedBy.displayName}`,
            testId: `${testId}-changed`,
          },
          ...(finding.resettleQueuedAt === null ? [] : [{ id: 'resettle-queued', label: SLOT_RESETTLE_WORDS.queuedFact, value: <ResettleQueuedAt at={finding.resettleQueuedAt} testId={`${testId}-resettle-queued`} />, testId: `${testId}-resettle-queued-fact` }]),
          ...(finding.waiveNote === null ? [] : [{ id: 'note', label: 'Why waived', value: finding.waiveNote, testId: `${testId}-note` }]),
        ]}
        mode="view"
        onCancel={onClose}
        onOpenChange={(open) => (open ? undefined : onClose())}
        open
        testId={testId}
        title={syncFindingTitle(finding)}
        viewContent={errorText !== null
          ? <Notice data-testid={`${testId}-error`} tone="danger">{errorText}</Notice>
          : undefined}
      />
      {dialogs}
    </>
  );
}
