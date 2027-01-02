import { assertNever, ProviderSyncFindingAction } from '@poolmaster/contract';
import { displayString, enumLabel, slotLabel } from '@poolmaster/contract/display-strings';
import { zChangeProviderSyncFindingStatusRequest, zLinkProviderSyncFindingSlotRequest } from '@poolmaster/contract/sdk/schemas';
import { FormDialog } from '@/features/shared/ui';
import { listProviderSyncFindingSlotChoicesOptions, type ProviderSyncFindingDto } from '@/lib/api';
import { AdminOverrideConfirm } from './admin-override-confirm';
import type { OpenedFinding } from './findings-row-actions';
import { syncFindingTitle } from './sync-finding-labels';
import { changeFindingStatusWrite, linkFindingSlotWrite } from './sync-finding-writes';
import { EnterKickoffDialog, EnterSlotStartDialog } from './upcoming-start-dialogs';

type DialogProps = { finding: ProviderSyncFindingDto; onClose: () => void };

/**
 * The dialog an action of a finding opens. Waive and Link to existing are forms of this page's; an
 * override's confirm (#3283) and the entry of a start (#3637) are the ones Starting soon opens.
 */
export function FindingActionDialog({ onClose, opened: { action, finding } }: { onClose: () => void; opened: OpenedFinding }) {
  const { adminOverride, kickoffGame, slotStart, sportLeague: { sport } } = finding;
  switch (action) {
    case ProviderSyncFindingAction.WAIVE:
      return <WaiveDialog finding={finding} onClose={onClose} />;
    case ProviderSyncFindingAction.LINK_SLOT:
      return <LinkSlotDialog finding={finding} onClose={onClose} />;
    case ProviderSyncFindingAction.ENTER_KICKOFF:
      return kickoffGame && <EnterKickoffDialog eventId={kickoffGame.sportEventId} game={kickoffGame} name={syncFindingTitle(finding)} onClose={onClose} sport={sport} />;
    case ProviderSyncFindingAction.ENTER_SLOT_START:
      return slotStart && <EnterSlotStartDialog name={syncFindingTitle(finding)} onClose={onClose} slot={slotStart} />;
    case ProviderSyncFindingAction.REMOVE_OVERRIDE:
    case ProviderSyncFindingAction.KEEP_OVERRIDE:
    case ProviderSyncFindingAction.PUT_VALUE_BACK:
    case ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL:
      return adminOverride && <AdminOverrideConfirm action={action} onClose={onClose} open overrideId={adminOverride.id} sport={sport} testId="root-admin-finding-override" />;
    default:
      return assertNever(action);
  }
}

/** Accepts a finding as it is, with a note saying why. It stays waived when the sync sees it again. */
function WaiveDialog({ finding, onClose }: DialogProps) {
  return (
    <FormDialog
      creates={enumLabel('ProviderSyncFindingAction', ProviderSyncFindingAction.WAIVE)}
      description={displayString('page.rootAdmin.findingWaiveDoes')}
      fields={(field) => [field.longText('waiveNote', { label: displayString('page.rootAdmin.findingWaiveWhy') })]}
      onClose={onClose}
      open
      request={({ waiveNote }) => ({ path: { findingId: finding.id }, body: { action: ProviderSyncFindingAction.WAIVE, seenStatus: finding.status, waiveNote } })}
      schema={waiveSchema}
      testId="root-admin-finding-waive"
      title={displayString('page.rootAdmin.findingWaiveTitle', { finding: syncFindingTitle(finding) })}
      values={{ waiveNote: '' }}
      write={changeFindingStatusWrite}
    />
  );
}

const waiveSchema = zChangeProviderSyncFindingStatusRequest.pick({ waiveNote: true }).required({ waiveNote: true });

/** Chooses the slot a tournament plays: its name is added to the slot, and the next sync links it there. */
function LinkSlotDialog({ finding, onClose }: DialogProps) {
  return (
    <FormDialog
      creates={enumLabel('ProviderSyncFindingAction', ProviderSyncFindingAction.LINK_SLOT)}
      description={displayString('page.rootAdmin.findingLinkSlotDoes')}
      failed={displayString('page.rootAdmin.findingLinkSlotsFailed')}
      fields={(field, { slots }) => [field.select('slotDefinitionId', {
        label: displayString('page.rootAdmin.findingLinkSlot'),
        options: slots.map((slot) => ({ value: slot.slotDefinitionId, label: slotLabel(slot) })),
      })]}
      loading={displayString('page.rootAdmin.findingLinkLoading')}
      onClose={onClose}
      open
      reads={listProviderSyncFindingSlotChoicesOptions({ path: { findingId: finding.id } })}
      request={(body) => ({ path: { findingId: finding.id }, body })}
      schema={zLinkProviderSyncFindingSlotRequest}
      testId="root-admin-finding-link"
      title={displayString('page.rootAdmin.findingLinkTitle', { name: finding.providerValueName ?? finding.providerValue ?? '' })}
      values={() => ({ slotDefinitionId: '' })}
      write={linkFindingSlotWrite}
    />
  );
}
