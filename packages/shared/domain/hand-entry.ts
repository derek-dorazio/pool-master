import { ProviderSyncKind } from '@poolmaster/contract';

/** Whether the event is a test event, and the kinds a provider feeds it by (#3290). */
export interface HandEntryState {
  readonly testEvent: boolean;
  readonly fedKinds: readonly ProviderSyncKind[];
}

/**
 * Whether the event is a test event no provider feeds by any of the kinds: read by who names an
 * event (`eventNameSourceOf`) and who starts a test slot (`isSlotDatedByHand`). A root admin's hand
 * entry does not ask it: every entry is the admin's override, on a test event as on any (#3870).
 */
export function unfedOnTestEvent(state: HandEntryState, kinds: readonly ProviderSyncKind[]): boolean {
  return state.testEvent && !kinds.some((kind) => state.fedKinds.includes(kind));
}

/** The kinds that make an event's own name and venue. */
export const EVENT_FACT_SYNC_KINDS: readonly ProviderSyncKind[] = [ProviderSyncKind.EVENTS];

/** The kinds that feed a Season slot's start: the events sync's schedule (#3498, #3706). */
export const SLOT_START_SYNC_KINDS: readonly ProviderSyncKind[] = [ProviderSyncKind.EVENTS];
