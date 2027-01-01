/**
 * Static data: the sync finding action definitions (#4423). What each action on a sync finding IS,
 * one entry per `ProviderSyncFindingAction`, loaded by the static adapter
 * (`staticDefinitionReader`) and read through `ProviderSyncFindingActionDefinitionReader`. Read
 * `README.md` beside this file before changing it.
 *
 * - Belongs here: a fact that is true of an action whatever finding offers it, and changes only
 *   with a deployment (what it changes, the status it sets).
 * - Does not belong here: which kinds offer it, which is the kind's own fact
 *   (`provider-sync-finding-kind-definition.ts`); whether one finding offers it now, which the
 *   offers work out (`AdminOverrideOffers`); what it does, which is code; or its button's words
 *   (display strings).
 * - To add an action: add the member to `ProviderSyncFindingAction`, and the compiler asks for its
 *   entry here with every fact. To add a fact: add the field to
 *   `ProviderSyncFindingActionDefinition`, and the compiler asks for it on every entry. No migration.
 *
 * Do not import this list's value. Only the composition root does, to hand it to the adapter
 * (`packages/core-api/src/composition/definitions.ts`); everything else asks the reader, and may
 * `import type` this file to derive a compile-time type from the list with `typeof`.
 */
import { ProviderSyncFindingAction, ProviderSyncFindingStatus } from '@poolmaster/contract';
import type { ProviderSyncFindingActionDefinition } from '../provider-sync-finding-action-definition';

export const PROVIDER_SYNC_FINDING_ACTION_DEFINITIONS = {
  [ProviderSyncFindingAction.MAP_PARTICIPANT]: {
    code: ProviderSyncFindingAction.MAP_PARTICIPANT,
    description: 'Map the provider\'s participant id to a participant of the league.',
    changesOverrideValue: false,
    changesEventOrSlot: false,
    isTakenTogether: false,
    setsStatus: null,
  },
  [ProviderSyncFindingAction.LINK_SLOT]: {
    code: ProviderSyncFindingAction.LINK_SLOT,
    description: 'Add the tournament\'s name as a pattern of one of the league\'s slot definitions.',
    changesOverrideValue: false,
    changesEventOrSlot: false,
    isTakenTogether: false,
    setsStatus: null,
  },
  [ProviderSyncFindingAction.WRITE_IDENTITY_MAPPINGS]: {
    code: ProviderSyncFindingAction.WRITE_IDENTITY_MAPPINGS,
    description: 'Write the league\'s missing identity mapping rows, for a provider that names our own keys.',
    changesOverrideValue: false,
    changesEventOrSlot: false,
    isTakenTogether: false,
    setsStatus: null,
  },
  [ProviderSyncFindingAction.COMPLETE_SLOT]: {
    code: ProviderSyncFindingAction.COMPLETE_SLOT,
    description: 'Complete the finding\'s Season slot by hand, in its event\'s Slots tab.',
    changesOverrideValue: false,
    changesEventOrSlot: true,
    isTakenTogether: false,
    setsStatus: null,
  },
  [ProviderSyncFindingAction.RERUN_RATINGS]: {
    code: ProviderSyncFindingAction.RERUN_RATINGS,
    description: 'Rate the league\'s players again, by queueing its rating job.',
    changesOverrideValue: false,
    changesEventOrSlot: false,
    isTakenTogether: false,
    setsStatus: null,
  },
  [ProviderSyncFindingAction.ENTER_KICKOFF]: {
    code: ProviderSyncFindingAction.ENTER_KICKOFF,
    description: 'Enter the kickoff of the finding\'s Game, as a root admin\'s fill.',
    changesOverrideValue: false,
    changesEventOrSlot: true,
    isTakenTogether: false,
    setsStatus: null,
  },
  [ProviderSyncFindingAction.ENTER_SLOT_START]: {
    code: ProviderSyncFindingAction.ENTER_SLOT_START,
    description: 'Enter the start of the finding\'s Season slot, as a root admin\'s fill, where no Game can carry it.',
    changesOverrideValue: false,
    changesEventOrSlot: true,
    isTakenTogether: false,
    setsStatus: null,
  },
  [ProviderSyncFindingAction.RESETTLE]: {
    code: ProviderSyncFindingAction.RESETTLE,
    description: 'Settle the finding\'s completed slot again on the results as they are now.',
    changesOverrideValue: false,
    changesEventOrSlot: true,
    isTakenTogether: false,
    setsStatus: null,
  },
  [ProviderSyncFindingAction.REMOVE_OVERRIDE]: {
    code: ProviderSyncFindingAction.REMOVE_OVERRIDE,
    description: 'Remove the root admin\'s override, so the feed\'s value is the one in use.',
    changesOverrideValue: true,
    changesEventOrSlot: false,
    isTakenTogether: true,
    setsStatus: null,
  },
  [ProviderSyncFindingAction.KEEP_OVERRIDE]: {
    code: ProviderSyncFindingAction.KEEP_OVERRIDE,
    description: 'Keep the override over the feed\'s value, with a reason: a decision on the override, not a waive.',
    changesOverrideValue: false,
    changesEventOrSlot: false,
    isTakenTogether: true,
    setsStatus: null,
  },
  [ProviderSyncFindingAction.PUT_VALUE_BACK]: {
    code: ProviderSyncFindingAction.PUT_VALUE_BACK,
    description: 'Enter the replaced fill\'s value again, as a correction with a note.',
    changesOverrideValue: true,
    changesEventOrSlot: false,
    isTakenTogether: false,
    setsStatus: null,
  },
  [ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL]: {
    code: ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL,
    description: 'Accept that the feed\'s value replaced the fill.',
    changesOverrideValue: false,
    changesEventOrSlot: false,
    isTakenTogether: false,
    setsStatus: null,
  },
  [ProviderSyncFindingAction.RESOLVE]: {
    code: ProviderSyncFindingAction.RESOLVE,
    description: 'Mark the finding fixed.',
    changesOverrideValue: false,
    changesEventOrSlot: false,
    isTakenTogether: false,
    setsStatus: ProviderSyncFindingStatus.RESOLVED,
  },
  [ProviderSyncFindingAction.WAIVE]: {
    code: ProviderSyncFindingAction.WAIVE,
    description: 'Accept the finding as it is, with a note.',
    changesOverrideValue: false,
    changesEventOrSlot: false,
    isTakenTogether: false,
    setsStatus: ProviderSyncFindingStatus.WAIVED,
  },
  [ProviderSyncFindingAction.REOPEN]: {
    code: ProviderSyncFindingAction.REOPEN,
    description: 'Open a resolved or waived finding again.',
    changesOverrideValue: false,
    changesEventOrSlot: false,
    isTakenTogether: false,
    setsStatus: ProviderSyncFindingStatus.OPEN,
  },
} as const satisfies Record<ProviderSyncFindingAction, ProviderSyncFindingActionDefinition>;
