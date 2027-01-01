import type { ProviderSyncFindingAction, ProviderSyncFindingStatus } from '@poolmaster/contract';
// Type only: the list's value is the static adapter's to load (`static-data/README.md`).
import type { PROVIDER_SYNC_FINDING_ACTION_DEFINITIONS } from './static-data/provider-sync-finding-action-definition';

/**
 * What an action on a sync finding is: one object per `ProviderSyncFindingAction`, holding every
 * fact that is true of the action itself, whatever finding offers it, and changes only with a
 * deployment (#4423; `rules/domain-model-conventions-rules.md` §17 *A fixed set of facts is a
 * definition, read through a port*). A finding kind points at its actions by their codes
 * (`ProviderSyncFindingKindDefinition.actions`) and copies none of these facts.
 *
 * How code gets one: a service that holds an action asks
 * `ProviderSyncFindingActionDefinitionReader`. Nothing else groups actions: no list beside this one.
 *
 * To add a fact: add the field here, and the compiler names every entry of the list that lacks it.
 */
export interface ProviderSyncFindingActionDefinition {
  /** Which action this is. The key the API holds; never the definition. */
  readonly code: ProviderSyncFindingAction;
  /** What the action does, in English, for agents and root admins. Not a display string: screens read `enum.ProviderSyncFindingAction`. */
  readonly description: string;
  /** Whether it changes an override's value: refused in a championship year that takes no change any more (#4017). */
  readonly changesOverrideValue: boolean;
  /**
   * Whether it changes an event, a slot or its results, beside an override's own (#4017): it is not
   * offered on a finding of a championship year that takes no change any more, as the write behind
   * it refuses it.
   */
  readonly changesEventOrSlot: boolean;
  /** Whether one row's overrides take it together (#3284 slices 7+8): removing them, and keeping the corrections over the feed. */
  readonly isTakenTogether: boolean;
  /**
   * The status it asks the finding to move to, for the three actions of the finding's status route;
   * null for an action that does something else. The move itself is the finding's status owner's
   * (`ProviderSyncFindingService.changeStatus`).
   */
  readonly setsStatus: ProviderSyncFindingStatus | null;
}

/**
 * One action's definition as the list states it: a union on `code`, so a caller holding one action
 * reads that action's own values (a status action's `setsStatus` is a status, never null).
 */
export type ListedProviderSyncFindingActionDefinition = (typeof PROVIDER_SYNC_FINDING_ACTION_DEFINITIONS)[ProviderSyncFindingAction];

/** The actions of a finding's status route, read from the list's type: no second list. */
export type ProviderSyncFindingStatusAction = Extract<ListedProviderSyncFindingActionDefinition, { readonly setsStatus: ProviderSyncFindingStatus }>['code'];

/** The actions a row's overrides take together, read from the list's type: no second list. */
export type TogetherFindingAction = Extract<ListedProviderSyncFindingActionDefinition, { readonly isTakenTogether: true }>['code'];

/** Whether a row's overrides take the action together, narrowing its code to one of those. */
export function isTogetherFindingAction(definition: ProviderSyncFindingActionDefinition): definition is ProviderSyncFindingActionDefinition & { readonly code: TogetherFindingAction } {
  return definition.isTakenTogether;
}
