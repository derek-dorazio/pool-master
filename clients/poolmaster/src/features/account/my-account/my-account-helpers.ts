import { displayString } from '@poolmaster/contract/display-strings';

/** What a choice left to the device reads as, for the clock, the locale and the theme. */
export function matchMyDevice(): string {
  return displayString('page.account.matchMyDevice');
}

/** The fallback for an account action the server refused without saying why. */
export function accountActionError(): string {
  return displayString('page.account.accountActionError');
}
