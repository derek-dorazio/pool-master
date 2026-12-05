import { displayString } from '@poolmaster/shared/display-strings';
import { AuthProvider, type EmailSuppressionReason } from '@poolmaster/shared/domain';

/** How the account header names the sign-in method, as a whole sentence. */
export const SIGN_IN_METHOD_SENTENCES: Record<AuthProvider, string> = {
  get [AuthProvider.EMAIL]() {
    return displayString('page.account.signInMethodEmail');
  },
  get [AuthProvider.GOOGLE]() {
    return displayString('page.account.signInMethodGoogle');
  },
  get [AuthProvider.APPLE]() {
    return displayString('page.account.signInMethodApple');
  },
};

/** What a choice left to the device reads as, for the clock, the locale and the theme. */
export function matchMyDevice(): string {
  return displayString('page.account.matchMyDevice');
}

export const EMAIL_SUPPRESSION_MESSAGES: Record<EmailSuppressionReason, string> = {
  get BOUNCE() {
    return displayString('page.account.suppressionBounce');
  },
  get COMPLAINT() {
    return displayString('page.account.suppressionComplaint');
  },
};

/** The fallback for an account action the server refused without saying why. */
export function accountActionError(): string {
  return displayString('page.account.accountActionError');
}
