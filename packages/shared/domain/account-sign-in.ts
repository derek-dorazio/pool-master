/**
 * What an account signs in with and how it gets back in: the limits on its username, password and
 * email address, and on the emails that recover it (how long a link works is its email's fact, in
 * `email-template-definition.ts`). One rule for every way in (sign-up, an
 * invitation's sign-up, a profile save, sign-in), so request schemas and services read these.
 */

/** The fewest characters a username a person chooses has. */
export const USERNAME_MIN_LENGTH = 3;
/** The most characters a username has. */
export const USERNAME_MAX_LENGTH = 100;
/** The fewest characters a new password has. */
export const PASSWORD_MIN_LENGTH = 8;
/** The most characters a password has. */
export const PASSWORD_MAX_LENGTH = 128;
/** The most characters an email address has: the longest address mail can deliver (RFC 5321), which `users.email` holds (#3148). */
export const EMAIL_MAX_LENGTH = 254;

/** The most reset emails one account is sent in an hour. A request over it is answered as any other, so nobody learns an account exists. */
export const PASSWORD_RESET_EMAILS_PER_ACCOUNT_PER_HOUR_MAX = 3;
