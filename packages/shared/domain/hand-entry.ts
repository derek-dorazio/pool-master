import { ProviderSyncKind } from '@poolmaster/contract';

/** Whether the event is a test event, and the kinds a provider feeds it by (#3290). */
export interface HandEntryState {
  readonly testEvent: boolean;
  readonly fedKinds: readonly ProviderSyncKind[];
}

/**
 * Whether a root admin owns the facts the kinds would feed: the event was made by hand (a test
 * event) and no provider feeds it by any of them, so no feed can ever state them. Read by who names
 * an event (`eventNameSourceOf`, whose ADMIN answer makes its name, venue and location the admin's
 * own) and who starts a test slot (`isSlotDatedByHand`). Once a provider feeds the event by one of
 * the kinds, the facts are fed, and an admin's entry of them is an override as on any event (#3870).
 */
export function ownedByAdmin(state: HandEntryState, kinds: readonly ProviderSyncKind[]): boolean {
  return state.testEvent && !kinds.some((kind) => state.fedKinds.includes(kind));
}

/** The kinds that make an event's own name and venue. */
export const EVENT_FACT_SYNC_KINDS: readonly ProviderSyncKind[] = [ProviderSyncKind.EVENTS];

/** The kinds that feed a Season slot's start: the events sync's schedule (#3498, #3706). */
export const SLOT_START_SYNC_KINDS: readonly ProviderSyncKind[] = [ProviderSyncKind.EVENTS];
