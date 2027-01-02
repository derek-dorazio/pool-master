import { assertNever, ProviderSyncFindingAction } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { actionOf } from '@/features/shared/ui';
import type { ProviderSyncFindingDto } from '@/lib/api';
import { closeJobWrite, retryJobWrite } from './activity-job-writes';
import { findingsOf, rowSubjectOf, type FindingsRow } from './findings-row-text';
import { buildSportEventSlotsPath, buildSyncFindingMapParticipantPath } from './manage-navigation';
import type { AdminOverrideAction } from './use-admin-overrides';
import { changeFindingStatusWrite, rerunFindingRatingsWrite, resettleFindingSlotWrite, writeIdentityMappingsWrite } from './sync-finding-writes';

type RowAction = ReturnType<typeof actionOf.goes>;

/** The actions whose "⋯" item opens a dialog; each of the others runs, or goes to its page, from the item itself. */
type DialogAction =
  | AdminOverrideAction
  | typeof ProviderSyncFindingAction.ENTER_KICKOFF
  | typeof ProviderSyncFindingAction.ENTER_SLOT_START
  | typeof ProviderSyncFindingAction.LINK_SLOT
  | typeof ProviderSyncFindingAction.WAIVE;

/** An action on a finding that opens a dialog of the page's. */
export type OpenedFinding = { action: DialogAction; finding: ProviderSyncFindingDto };

/**
 * What a root admin can do about a row, for its "⋯": each action the API offers on its finding, in
 * the API's order; Retry and Close on a failed job; nothing for emails, which leave once a later
 * one of their kind is sent. Each value of a row with several overrides has its own actions, named
 * by the value.
 */
export function findingsRowActions(row: FindingsRow, open: (opened: OpenedFinding) => void): RowAction[] {
  const { failedJob } = row;
  if (failedJob !== null) {
    const request = { path: { jobId: failedJob.id } };
    const shown = { job: rowSubjectOf(row) };
    return [
      ...(failedJob.canRetry ? [actionOf.runs({ label: displayString('page.rootAdmin.jobRetry'), action: { write: retryJobWrite, request, shown }, testId: `root-admin-finding-${row.rowId}-retry` })] : []),
      ...(failedJob.canClose ? [actionOf.runs({ label: displayString('page.rootAdmin.jobClose'), action: { write: closeJobWrite, request, shown }, testId: `root-admin-finding-${row.rowId}-close` })] : []),
    ];
  }
  const findings = findingsOf(row);
  return findings.flatMap((finding) => finding.actions.flatMap((action) => findingAction(finding, action, findings.length > 1, open) ?? []));
}

/** One action on a finding; null where the finding does not name what the action is taken on. */
function findingAction(finding: ProviderSyncFindingDto, action: ProviderSyncFindingAction, isOneOfSeveral: boolean, open: (opened: OpenedFinding) => void): RowAction | null {
  const name = enumLabel('ProviderSyncFindingAction', action);
  const line = {
    label: isOneOfSeveral && finding.adminOverride !== null
      ? displayString('page.rootAdmin.findingActionOnValue', { action: name, value: enumLabel('AdminOverrideFact', finding.adminOverride.fact) })
      : name,
    testId: `root-admin-finding-${finding.id}-${action}`,
  };
  const byFinding = { path: { findingId: finding.id } };
  const opens = (opened: DialogAction) => actionOf.opens({ ...line, opens: () => open({ action: opened, finding }) });
  switch (action) {
    case ProviderSyncFindingAction.MAP_PARTICIPANT:
      return actionOf.goes({ ...line, to: buildSyncFindingMapParticipantPath(finding.id) });
    case ProviderSyncFindingAction.COMPLETE_SLOT:
      return finding.sportEvent && actionOf.goes({ ...line, to: buildSportEventSlotsPath(finding.sportLeague.sportUrlSegment, finding.sportEvent.id) });
    case ProviderSyncFindingAction.RERUN_RATINGS:
      return actionOf.runs({ ...line, action: { write: rerunFindingRatingsWrite, request: byFinding } });
    case ProviderSyncFindingAction.WRITE_IDENTITY_MAPPINGS:
      return actionOf.runs({ ...line, action: { write: writeIdentityMappingsWrite, request: { path: { sportLeagueId: finding.sportLeague.id } }, shown: { finding } } });
    case ProviderSyncFindingAction.RESETTLE:
      return finding.sportEvent && finding.seasonSlot && actionOf.runs({
        ...line,
        action: { write: resettleFindingSlotWrite, request: { path: { eventId: finding.sportEvent.id, seasonSlotId: finding.seasonSlot.id } } },
      });
    case ProviderSyncFindingAction.RESOLVE:
    case ProviderSyncFindingAction.REOPEN:
      return actionOf.runs({ ...line, action: { write: changeFindingStatusWrite, request: { ...byFinding, body: { action, seenStatus: finding.status } } } });
    case ProviderSyncFindingAction.ENTER_KICKOFF:
      return finding.kickoffGame && opens(action);
    case ProviderSyncFindingAction.ENTER_SLOT_START:
      return finding.slotStart && opens(action);
    case ProviderSyncFindingAction.REMOVE_OVERRIDE:
    case ProviderSyncFindingAction.KEEP_OVERRIDE:
    case ProviderSyncFindingAction.PUT_VALUE_BACK:
    case ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL:
      return finding.adminOverride && opens(action);
    case ProviderSyncFindingAction.LINK_SLOT:
    case ProviderSyncFindingAction.WAIVE:
      return opens(action);
    default:
      return assertNever(action);
  }
}
