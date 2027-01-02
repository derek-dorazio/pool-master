/**
 * How long a text a request carries may be when the only reason for a limit is that something has to
 * hold it: the widths most columns of each kind have. A request schema reads one of these for such a
 * bound. A length that is a rule of its own (a password's, a username's) belongs to the thing it
 * limits, as a named value in that thing's own domain file, never here.
 */

/** A code that names a row: a provider's league, a profile. Stated beside the code rules. */
export { CODE_MAX_LENGTH } from '@poolmaster/contract';
/** A name of one line: a league, a team, a contest. */
export const NAME_MAX_LENGTH = 100;
/** A sentence or two a person writes: a note, a message, a description. */
export const NOTE_MAX_LENGTH = 500;
