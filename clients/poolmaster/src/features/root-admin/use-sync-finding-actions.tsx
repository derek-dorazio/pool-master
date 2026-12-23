import { formText } from '@/features/shared/ui/form-text';
import { useState, type ReactNode } from 'react';
import { enumLabel, slotLabel } from '@poolmaster/contract/display-strings';
import { assertNever, ProviderSyncFindingAction } from '@poolmaster/contract';
import {
  Button,
  ConfirmDialog,
  FormField,
  LinkButton,
  QueryState,
  Select,
  Textarea,
  showToast,
} from '@/features/shared/ui';
import type { ProviderSyncFindingDto } from '@/lib/api';
import { extractErrorMessage } from '@/lib/errors';
import { AdminOverrideConfirm } from './admin-override-confirm';
import { buildSportEventSlotsPath, buildSyncFindingMapParticipantPath } from './manage-navigation';
import { syncFindingTitle } from './sync-finding-labels';
import { SyncFindingResettleConfirm } from './sync-finding-resettle-confirm';
import { EnterKickoffDialog, EnterSlotStartDialog } from './upcoming-start-dialogs';
import type { AdminOverrideAction } from './use-admin-overrides';
import { useChangeSyncFindingStatus, useLinkSyncFindingSlot, useRerunSyncFindingRatings, useSyncFindingSlotChoicesQuery, useWriteSyncFindingIdentityMappings } from './use-sync-findings';

const NONE = '—';

/** What each action on a root admin's override does, in a sentence; its confirm then shows the API's own consequence. */
const OVERRIDE_ACTION_DESCRIPTIONS = {
  [ProviderSyncFindingAction.REMOVE_OVERRIDE]: 'Removes your entry, so the feed\'s value is the one in use. The confirm says what happens to the value first.',
  [ProviderSyncFindingAction.KEEP_OVERRIDE]: 'Keeps your value over the feed\'s, with your reason. You hear about it again only if the feed sends something different.',
  [ProviderSyncFindingAction.PUT_VALUE_BACK]: 'Writes your value back over the feed\'s as a correction, with a note. The feed\'s value is held out from then on.',
  [ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL]: 'Accepts the feed\'s value, which is now the one in use, and closes this finding.',
} as const;

/** One action the API offers on a finding: the sentence on what it does, and its button. */
export interface SyncFindingActionParts {
  description: string;
  control: ReactNode;
}

/**
 * The actions a finding offers, as the API sends them (rules/ux-rules.md §12 item 14), wired
 * once for both places a root admin takes them (#3308): the finding's row on Findings' Open tab
 * and its dialog. `partsOf` gives each action's button and sentence; `dialogs` holds the confirm
 * dialogs those buttons open (Waive asks for its note, Link to existing for its slot, Re-settle
 * lists its contests, an override's action shows the API's consequence), drawn wherever the buttons are. `errorText` is the last failed action's.
 */
export function useSyncFindingActions(finding: ProviderSyncFindingDto, testId: string) {
  const [isWaiving, setIsWaiving] = useState(false);
  const [waiveNote, setWaiveNote] = useState('');
  const [isLinking, setIsLinking] = useState(false);
  const [slotDefinitionId, setSlotDefinitionId] = useState('');
  const [isResettling, setIsResettling] = useState(false);
  const [overrideAction, setOverrideAction] = useState<AdminOverrideAction | null>(null);
  const [isEnteringKickoff, setIsEnteringKickoff] = useState(false);
  const [isEnteringSlotStart, setIsEnteringSlotStart] = useState(false);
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
  const statusMutation = useChangeSyncFindingStatus(finding, {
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
  const identityMutation = useWriteSyncFindingIdentityMappings(finding.sportLeague.id, {
    onSuccess: () => {
      showToast({ title: `${enumLabel('ProviderSyncFindingAction', ProviderSyncFindingAction.WRITE_IDENTITY_MAPPINGS)}: ${syncFindingTitle(finding)}`, tone: 'success' });
    },
  });
  const errorText = statusMutation.isError
    ? extractErrorMessage(statusMutation.error, { fallback: 'We could not change this finding.' })
    : rerunMutation.isError
      ? extractErrorMessage(rerunMutation.error, { fallback: 'We could not re-run the ratings.' })
      : identityMutation.isError
        ? extractErrorMessage(identityMutation.error, { fallback: 'We could not map this sports league\'s definitions.' })
        : null;

  /** Each action's button, and the page's sentence on what it does. */
  const partsOf = (action: ProviderSyncFindingAction): SyncFindingActionParts => {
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
      case ProviderSyncFindingAction.WRITE_IDENTITY_MAPPINGS:
        return {
          description: 'This provider names slots, positions, conferences, divisions and seed groups by this sports league\'s own keys. Maps every one the league has that is not mapped yet, and resolves the findings about them.',
          control: (
            <Button data-testid={buttonTestId} disabled={identityMutation.isPending} onClick={() => identityMutation.mutate()} size="sm" type="button" variant="secondary">
              {label}
            </Button>
          ),
        };
      case ProviderSyncFindingAction.ENTER_KICKOFF:
        // The API names the Game exactly when it offers the entry.
        return {
          description: 'Enters the league\'s published kickoff, with its time, for the Game this is about. It is held until the feed sends a kickoff with its time, which replaces it.',
          control: finding.kickoffGame === null ? NONE : (
            <Button data-testid={buttonTestId} onClick={() => setIsEnteringKickoff(true)} size="sm" type="button" variant="secondary">
              {label}
            </Button>
          ),
        };
      case ProviderSyncFindingAction.ENTER_SLOT_START:
        return {
          description: 'Enters the league\'s published start, with its time, for the slot this is about, where no game is placed yet to carry a kickoff. It shows how many contests lock, and when, before it is entered. It is held until the feed sends a start with its time, which replaces it.',
          control: finding.slotStart === null ? NONE : (
            <Button data-testid={buttonTestId} onClick={() => setIsEnteringSlotStart(true)} size="sm" type="button" variant="secondary">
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

  const dialogs = (
    <>
      <ConfirmDialog
        confirmLabel={enumLabel('ProviderSyncFindingAction', ProviderSyncFindingAction.WAIVE)}
        error={isWaiving ? errorText : null}
        isConfirmDisabled={formText().parse(waiveNote) === ''}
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
      {finding.kickoffGame === null || !isEnteringKickoff ? null : (
        <EnterKickoffDialog
          eventId={finding.kickoffGame.sportEventId}
          game={finding.kickoffGame}
          name={syncFindingTitle(finding)}
          onClose={() => setIsEnteringKickoff(false)}
          sport={finding.sportLeague.sport}
        />
      )}
      {finding.slotStart === null || !isEnteringSlotStart ? null : (
        <EnterSlotStartDialog name={syncFindingTitle(finding)} onClose={() => setIsEnteringSlotStart(false)} slot={finding.slotStart} />
      )}
      {resettleSubject === null ? null : (
        <SyncFindingResettleConfirm
          onClose={() => setIsResettling(false)}
          open={isResettling}
          queuedAt={finding.resettleQueuedAt}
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
      {finding.adminOverride === null || overrideAction === null ? null : (
        <AdminOverrideConfirm
          action={overrideAction}
          onClose={() => setOverrideAction(null)}
          open
          overrideId={finding.adminOverride.id}
          sport={finding.sportLeague.sport}
          testId={`${testId}-override-${overrideAction}`}
        />
      )}
    </>
  );

  // A failed waive shows in its own confirm; any other failure is the caller's to show.
  return { partsOf, dialogs, errorText: isWaiving ? null : errorText };
}
