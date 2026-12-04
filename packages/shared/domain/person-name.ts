/**
 * How a person is named (#2413), everywhere: the API's `name` on a user, every email, the default
 * team name and the root admin's grids. One rule, one fallback chain, so a person reads the same
 * on every screen and in every inbox; the web app shows the API's `name` and formats none itself.
 */

/** Shown for a person with no name, username or email to go by. */
const UNNAMED_PERSON = 'Unknown User';

/** What a person can be named from; any of it may be missing or blank. */
export interface PersonNameFacts {
  firstName?: string | null;
  lastName?: string | null;
  username?: string | null;
  email?: string | null;
}

/** First and last name, else the username, else the email, else "Unknown User". */
export function formatPersonName(person: PersonNameFacts): string {
  const fullName = [person.firstName, person.lastName]
    .map((part) => part?.trim() ?? '')
    .filter(Boolean)
    .join(' ');
  return fullName || person.username?.trim() || person.email?.trim() || UNNAMED_PERSON;
}
