import type { ApiAction } from '@/lib/api-action';

/**
 * What a start-entry button offers, as its `data-action` names it for the screen-matches-API
 * browser spec (`rules/testing-rules.md` §6 *Browser E2E Tests*): a first entry the member picks
 * (`make-picks`) or a draw deals (`join-draw`), or another entry (`add-entry`).
 */
export type StartEntryAction = Extract<ApiAction, 'make-picks' | 'join-draw' | 'add-entry'>;

/** The first-entry action of a contest, by whether its members choose their own picks (`membersPick`, the API's). */
export function firstEntryAction(membersPick: boolean): StartEntryAction {
  return membersPick ? 'make-picks' : 'join-draw';
}
