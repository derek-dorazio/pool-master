import { ProviderSyncKind } from '@poolmaster/contract';

/**
 * What says whether a root admin's hand entry on an event is the event's own test data (#3290):
 * whether the event is a test event, and the kinds a provider feeds it by.
 */
export interface HandEntryState {
  readonly testEvent: boolean;
  readonly fedKinds: readonly ProviderSyncKind[];
}

/**
 * Whether what the kinds sync is the event's own hand-entered test data: on a test event no provider
 * feeds by any of them. Anywhere else a hand entry is an override of a fed fact, on a test event
 * loaded as documents as on any synced event (#3290). The one answer, read by every hand entry and
 * by who names an event (`eventNameSourceOf`).
 */
export function takesHandTestData(state: HandEntryState, kinds: readonly ProviderSyncKind[]): boolean {
  return state.testEvent && !kinds.some((kind) => state.fedKinds.includes(kind));
}

/** The kinds that make an event's own name and venue. */
export const EVENT_FACT_SYNC_KINDS: readonly ProviderSyncKind[] = [ProviderSyncKind.EVENTS];

/** The kinds that feed a Season slot's start: the events sync's schedule (#3498, #3706). */
export const SLOT_START_SYNC_KINDS: readonly ProviderSyncKind[] = [ProviderSyncKind.EVENTS];
