import { useState, type ReactNode } from 'react';
import { eventNameLabel, cupWords, enumLabel, slotLabel } from '@poolmaster/shared/display-strings';
import { assertNever, ProviderSyncFindingAction } from '@poolmaster/shared/domain';
import {
  Button,
  ConfirmDialog,
  DateDisplay,
  DetailEditModal,
  FormField,
  LinkButton,
  Notice,
  QueryState,
  Select,
  StatusBadge,
  Textarea,
  showToast,
  type DetailAction,
} from '@/features/shared/ui';
import type { ProviderSyncFindingDto } from '@/lib/api';
import { extractErrorMessage } from '@/lib/errors';
import { AdminOverrideConfirm } from './admin-override-confirm';
import { buildSportEventSlotsPath, buildSyncFindingMapParticipantPath } from './manage-navigation';
import { providerSeasonPlaceLabel } from './provider-season-place-label';
import { SYNC_FINDING_SEVERITY_TONES, SYNC_FINDING_STATUS_TONES, syncFindingReason, syncFindingTitle } from './sync-finding-labels';
import { SyncFindingResettleConfirm } from './sync-finding-resettle-confirm';
import type { AdminOverrideAction } from './use-admin-overrides';
import { useChangeSyncFindingStatus, useLinkSyncFindingSlot, useRerunSyncFindingRatings, useSyncFindingSlotChoicesQuery } from './use-sync-findings';

const NONE = '—';

/** What each action on a root admin's override does, in a sentence; its confirm then shows the API's own consequence. */
const OVERRIDE_ACTION_DESCRIPTIONS = {
  [ProviderSyncFindingAction.REMOVE_OVERRIDE]: 'Removes your entry, so the feed\'s value is the one in use. The confirm says what happens to the value first.',
  [ProviderSyncFindingAction.KEEP_OVERRIDE]: 'Keeps your value over the feed\'s, with your reason. You hear about it again only if the feed sends something different.',
  [ProviderSyncFindingAction.PUT_VALUE_BACK]: 'Writes your value back over the feed\'s as a correction, with a note. The feed\'s value is held out from then on.',
  [ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL]: 'Accepts the feed\'s value, which is now the one in use, and closes this finding.',
} as const;

/**
 * One sync finding's dialog on Findings (#1999), opened by ⤢ on its row: its Details, then the
 * actions the API says it offers (rules/ux-rules.md §12 item 14). View only; each action is its
 * own button. Waive asks for its note, and Link to existing for its slot (#2011), in a confirm
 * dialog.
 */
export function SyncFindingDialog({ finding, onClose }: { finding: ProviderSyncFindingDto; onClose: () => void }) {
  const testId = 'root-admin-sync-finding-dialog';
  const [isWaiving, setIsWaiving] = useState(false);
  const [waiveNote, setWaiveNote] = useState('');
  const [isLinking, setIsLinking] = useState(false);
  const [slotDefinitionId, setSlotDefinitionId] = useState('');
  const [isResettling, setIsResettling] = useState(false);
  const [overrideAction, setOverrideAction] = useState<AdminOverrideAction | null>(null);
  // A Re-settle kind always names its event and slot; a finding without both offers no Re-settle.
  const resettleSubject = finding.sportEvent === null || finding.seasonSlot === null
    ? null
    : { eventId: finding.sportEvent.id, seasonSlotId: finding.seasonSlot.id };
  const slotChoices = useSyncFindingSlotChoicesQuery(finding.id, isLinking);
  const linkMutation = useLinkSyncFindingSlot(finding.id, {
    onSuccess: (saved) => {
      setIsLinking(false);
      setSlotDefinitionId('');
      showToast({ title: `${enumLabel('ProviderSyncFindingAction', ProviderSyncFindingAction.LINK_SLOT)}: ${syncFindingTitle(saved)}`, tone: 'success' });
    },
  });
  const linkErrorText = linkMutation.isError
    ? extractErrorMessage(linkMutation.error, { fallback: 'We could not link this tournament to that slot.' })
    : null;
  const statusMutation = useChangeSyncFindingStatus(finding.id, {
    onSuccess: (saved) => {
      setIsWaiving(false);
      setWaiveNote('');
      showToast({ title: `${enumLabel('ProviderSyncFindingStatus', saved.status)}: ${syncFindingTitle(saved)}`, tone: 'success' });
    },
  });
  const rerunMutation = useRerunSyncFindingRatings(finding.id, {
    onSuccess: (saved) => {
      showToast({ title: `${enumLabel('ProviderSyncFindingAction', ProviderSyncFindingAction.RERUN_RATINGS)}: ${syncFindingTitle(saved)}`, tone: 'success' });
    },
  });
  const errorText = statusMutation.isError
    ? extractErrorMessage(statusMutation.error, { fallback: 'We could not change this finding.' })
    : rerunMutation.isError
      ? extractErrorMessage(rerunMutation.error, { fallback: 'We could not re-run the ratings.' })
      : null;

  /** Each action's button, and the page's sentence on what it does. */
  const actionParts = (action: ProviderSyncFindingAction): { description: string; control: ReactNode } => {
    const label = enumLabel('ProviderSyncFindingAction', action);
    const buttonTestId = `${testId}-${action}`;
    switch (action) {
      case ProviderSyncFindingAction.MAP_PARTICIPANT:
        return {
          description: 'Choose the participant of this sport league the feed means. Their synced results land from the next sync, and the finding is resolved.',
          control: (
            <LinkButton data-testid={buttonTestId} size="sm" to={buildSyncFindingMapParticipantPath(finding.id)} variant="secondary">
              {`${label} ›`}
            </LinkButton>
          ),
        };
      case ProviderSyncFindingAction.LINK_SLOT:
        return {
          description: 'Choose the slot this tournament plays. Its name is added to that slot, the next sync links the tournament there, and the finding is resolved.',
          control: (
            <Button data-testid={buttonTestId} onClick={() => setIsLinking(true)} size="sm" type="button" variant="secondary">
              {label}
            </Button>
          ),
        };
      case ProviderSyncFindingAction.COMPLETE_SLOT:
        // The kind always names its event; a finding without one offers no link to follow.
        return {
          description: 'Opens the event\'s Slots tab. Complete the slot whose game will not be played: the event completes once its other slots have. Then resolve this finding.',
          control: finding.sportEvent === null ? NONE : (
            <LinkButton data-testid={buttonTestId} size="sm" to={buildSportEventSlotsPath(finding.sportLeague.sportUrlSegment, finding.sportEvent.id)} variant="secondary">
              {`${label} ›`}
            </LinkButton>
          ),
        };
      case ProviderSyncFindingAction.RERUN_RATINGS:
        return {
          description: 'Rates this sports league\'s players again. Once the team\'s missing games have box scores, the run resolves the finding.',
          control: (
            <Button data-testid={buttonTestId} disabled={rerunMutation.isPending} onClick={() => rerunMutation.mutate()} size="sm" type="button" variant="secondary">
              {label}
            </Button>
          ),
        };
      case ProviderSyncFindingAction.RESETTLE:
        return {
          description: 'Settles every contest on this slot again from the results stored now, after a result changed once it completed. Lists the contests first. The finding resolves once all are done.',
          control: resettleSubject === null ? NONE : (
            <Button data-testid={buttonTestId} onClick={() => setIsResettling(true)} size="sm" type="button" variant="secondary">
              {label}
            </Button>
          ),
        };
      case ProviderSyncFindingAction.REMOVE_OVERRIDE:
      case ProviderSyncFindingAction.KEEP_OVERRIDE:
      case ProviderSyncFindingAction.PUT_VALUE_BACK:
      case ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL:
        // These kinds always name their override; a finding without one offers nothing to act on.
        return {
          description: OVERRIDE_ACTION_DESCRIPTIONS[action],
          control: finding.adminOverride === null ? NONE : (
            <Button data-testid={buttonTestId} onClick={() => setOverrideAction(action)} size="sm" type="button" variant="secondary">
              {label}
            </Button>
          ),
        };
      case ProviderSyncFindingAction.WAIVE:
        return {
          description: 'Accepts it as it is, with a note saying why. It stays waived when the sync sees it again.',
          control: (
            <Button data-testid={buttonTestId} onClick={() => setIsWaiving(true)} size="sm" type="button" variant="secondary">
              {label}
            </Button>
          ),
        };
      case ProviderSyncFindingAction.RESOLVE:
      case ProviderSyncFindingAction.REOPEN:
        return {
          description: action === ProviderSyncFindingAction.RESOLVE
            ? 'Marks it fixed. The sync opens it again if it sees it again.'
            : 'Opens it again, so it counts on the Sports page.',
          control: (
            <Button
              data-testid={buttonTestId}
              disabled={statusMutation.isPending}
              onClick={() => statusMutation.mutate({ action })}
              size="sm"
              type="button"
              variant="secondary"
            >
              {label}
            </Button>
          ),
        };
      default:
        return assertNever(action);
    }
  };

  const actions: DetailAction[] = finding.actions.map((action) => ({
    id: action,
    name: enumLabel('ProviderSyncFindingAction', action),
    ...actionParts(action),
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
          ...(finding.waiveNote === null ? [] : [{ id: 'note', label: 'Why waived', value: finding.waiveNote, testId: `${testId}-note` }]),
        ]}
        mode="view"
        onCancel={onClose}
        onOpenChange={(open) => (open ? undefined : onClose())}
        open
        testId={testId}
        title={syncFindingTitle(finding)}
        viewContent={errorText !== null && !isWaiving
          ? <Notice data-testid={`${testId}-error`} tone="danger">{errorText}</Notice>
          : undefined}
      />
      <ConfirmDialog
        confirmLabel={enumLabel('ProviderSyncFindingAction', ProviderSyncFindingAction.WAIVE)}
        error={isWaiving ? errorText : null}
        isConfirmDisabled={waiveNote.trim() === ''}
        isPending={statusMutation.isPending}
        onCancel={() => setIsWaiving(false)}
        onConfirm={() => statusMutation.mutate({ action: ProviderSyncFindingAction.WAIVE, waiveNote })}
        onOpenChange={setIsWaiving}
        open={isWaiving}
        pendingLabel="Waiving..."
        testId={`${testId}-waive`}
        title={`Waive ${syncFindingTitle(finding)}?`}
      >
        <FormField label="Why it is waived">
          <Textarea data-testid={`${testId}-waive-note`} onChange={(event) => setWaiveNote(event.target.value)} rows={3} value={waiveNote} />
        </FormField>
      </ConfirmDialog>
      {finding.adminOverride === null || overrideAction === null ? null : (
        <AdminOverrideConfirm
          action={overrideAction}
          onClose={() => setOverrideAction(null)}
          open
          overrideId={finding.adminOverride.id}
          testId={`${testId}-override-${overrideAction}`}
        />
      )}
      {resettleSubject === null ? null : (
        <SyncFindingResettleConfirm
          onClose={() => setIsResettling(false)}
          open={isResettling}
          subject={resettleSubject}
          testId={`${testId}-resettle`}
        />
      )}
      <ConfirmDialog
        confirmLabel={enumLabel('ProviderSyncFindingAction', ProviderSyncFindingAction.LINK_SLOT)}
        error={isLinking ? linkErrorText : null}
        isConfirmDisabled={slotDefinitionId === ''}
        isPending={linkMutation.isPending}
        onCancel={() => setIsLinking(false)}
        onConfirm={() => linkMutation.mutate(slotDefinitionId)}
        onOpenChange={setIsLinking}
        open={isLinking}
        pendingLabel="Linking..."
        testId={`${testId}-link`}
        title={`Link ${finding.providerValueName ?? finding.providerValue ?? NONE} to a slot`}
      >
        <QueryState
          error={extractErrorMessage(slotChoices.error, { fallback: 'We could not load the slots.' })}
          loading="Loading slots..."
          query={slotChoices}
          testId={`${testId}-link-slots`}
        >
          {(slots) => (
            <FormField label="Slot">
              <Select data-testid={`${testId}-link-slot`} onChange={(event) => setSlotDefinitionId(event.target.value)} value={slotDefinitionId}>
                <option value="">Choose a slot</option>
                {slots.map((slot) => <option key={slot.slotDefinitionId} value={slot.slotDefinitionId}>{slotLabel(slot)}</option>)}
              </Select>
            </FormField>
          )}
        </QueryState>
      </ConfirmDialog>
    </>
  );
}
