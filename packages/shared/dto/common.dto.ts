/**
 * Common DTO schemas shared across all API endpoints.
 */
import { NO_SPACES_PATTERN } from '@poolmaster/contract';
import { z } from 'zod';
import { EVENT_SYNC_KINDS, EMAIL_MAX_LENGTH, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, USERNAME_MAX_LENGTH, USERNAME_MIN_LENGTH, LOCALE_MAX_LENGTH, TIME_ZONE_MAX_LENGTH } from '@poolmaster/shared/domain';
import { registerSchema } from './schema-registry';

// --- Primitives ---

export const DateTimeSchema = z.iso.datetime().describe('ISO 8601 datetime string.');
export const JsonObjectSchema = z.record(z.string(), z.unknown()).describe('Arbitrary JSON object payload.');
/**
 * An email address a person typed. Stray spaces are trimmed and the address lowercased before it
 * is checked, so " Derek@X.com " is accepted as "derek@x.com" and can't make a near-duplicate
 * account (#500). At most `EMAIL_MAX_LENGTH` characters. Use it for every email a request carries.
 */
export const EmailInputSchema = z.string().trim().toLowerCase().max(EMAIL_MAX_LENGTH).check(z.email());
/**
 * A username a person chooses, with no spaces. One rule for sign-up and a username change (#3148).
 */
export const UsernameInputSchema = z
  .string()
  .trim()
  .min(USERNAME_MIN_LENGTH)
  .max(USERNAME_MAX_LENGTH)
  .regex(NO_SPACES_PATTERN, 'Username cannot contain spaces');
/**
 * What a person signs in or asks for a reset link with: their email or their username, so as
 * long as the longer of the two (#3148). One rule for sign-in and the reset request, so an
 * address registration accepts is never refused at either.
 */
export const AccountIdentifierInputSchema = z
  .string()
  .trim()
  .min(1)
  .max(Math.max(USERNAME_MAX_LENGTH, EMAIL_MAX_LENGTH));
/**
 * A new password a person chooses. One rule for register, change password and the reset link, so the three cannot drift apart (#847).
 */
export const NewPasswordInputSchema = z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH);
/**
 * The time zone and locale a signup form sends, filled from the browser (#1039), so a new
 * member's emails show their own dates from the start. One rule for every way to sign up.
 */
export const SignupTimeZoneInputSchema = z
  .string()
  .trim()
  .min(1)
  .max(TIME_ZONE_MAX_LENGTH)
  .optional()
  .describe('IANA time zone the member sees dates and times in, e.g. America/Chicago, filled from the browser. Omitted means US Eastern. A zone the server does not know is refused with 422 TIME_ZONE_UNKNOWN, its `details` a `TimeZoneRefusalDetails` naming the field `timezone`.');
export const SignupLocaleInputSchema = z
  .string()
  .trim()
  .min(1)
  .max(LOCALE_MAX_LENGTH)
  .optional()
  .describe('BCP 47 locale for formatting the member\'s dates, e.g. en-US, filled from the browser. Omitted means en-US. A malformed one is refused with 422 LOCALE_UNKNOWN, its `details` a `LocaleRefusalDetails` naming the field `locale`.');

// --- Success Envelope ---

export const SuccessResponseSchema = z.object({
  success: z.literal(true).describe('Confirms that the requested operation succeeded.'),
}).describe('Minimal success response envelope.');
export type SuccessResponse = z.infer<typeof SuccessResponseSchema>;
// The shared acknowledgement for deletes and other actions that return nothing else (#192).
registerSchema('SuccessResponse', SuccessResponseSchema);

// --- Event names (#2314) ---

const EventWeekNameSchema = registerSchema('EventWeekName', z.object({
  league: z.string().describe('The event\'s sport league\'s name, such as "NFL". Data, never translated.'),
  weekNumber: z.number().int().min(1).describe('The week\'s number in its phase, from 1.'),
}).describe('A week event\'s name as its parts (#2314): a week event stores no name. Screens and emails word it with the display string word.eventWeekName ("{{league}} Week {{n}}") in the reader\'s language; the API never words it.'));

/**
 * The two fields every DTO spreads in where it carries an event's name (#2314): exactly one is
 * set. Screens show it with `eventNameLabel`.
 */
export const EVENT_NAME_FIELDS = {
  name: z.string().nullable().describe('The event\'s own name, such as "Super Bowl LX" or "Masters Tournament"; null for a week event, which is named by weekName. Exactly one of name and weekName is set.'),
  weekName: EventWeekNameSchema.nullable().describe('For a week event, which stores no name, its league and week number; null for every other event. Exactly one of name and weekName is set.'),
};

export const EventSyncKindSchema = z.enum(EVENT_SYNC_KINDS)
  .describe('What an event sync syncs: the event\'s FIELD or its SCORES. A sport league\'s EVENTS are synced by league, not by event.');

registerSchema('EventSyncKind', EventSyncKindSchema);

/**
 * A few of a list by name and how many more there are, as one fact (#4729): what a sentence names
 * when the whole list could be long. The API cuts it and counts the rest; no reader does either.
 */
export const NamedFewDtoSchema = registerSchema('NamedFewDto', z.object({
  names: z.array(z.string()).describe('The first few, by name.'),
  more: z.number().int().nonnegative().describe('How many more there are past those named; 0 when all are.'),
}).describe('A few of a list by name, and how many more there are. A refusal\'s sentence reads it as one list: "A, B, C, and 5 more".'));
