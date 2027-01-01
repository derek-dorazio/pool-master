/**
 * What an account signs in with and how it gets back in: the limits on its username, password and
 * email address, and on the links and emails that recover it. One rule for every way in (sign-up, an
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

/**
 * How long an emailed reset link works (#847). Short, so a forwarded or leaked link is soon
 * useless. The API sets it; the screens quote it.
 */
export const PASSWORD_RESET_LINK_MINUTES = 10;
/** The most reset emails one account is sent in an hour. A request over it is answered as any other, so nobody learns an account exists. */
export const PASSWORD_RESET_EMAILS_PER_ACCOUNT_PER_HOUR_MAX = 3;
/**
 * How long the "put my address back" link works, in the email an account's old address gets when
 * its email changes (#903 A5). Long enough to notice the email after a few days away.
 */
export const EMAIL_CHANGE_UNDO_LINK_DAYS = 7;
