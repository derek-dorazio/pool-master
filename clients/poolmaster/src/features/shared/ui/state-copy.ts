import { displayString } from '@poolmaster/contract/display-strings';
/** What a loading spot says when it has nothing more specific to say. */
export function loadingText(): string {
  return displayString('page.shared.stateLoading');
}

/** What a failed read says when it has nothing more specific to say. */
export function queryErrorText(): string {
  return displayString('page.shared.stateQueryError');
}

/** The button on every failed read that runs it again. */
export function defaultRetryLabel(): string {
  return displayString('page.shared.stateRetry');
}
