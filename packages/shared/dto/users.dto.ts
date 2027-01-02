/**
 * User DTOs — the canonical `User` shape (#202 step 3.4).
 *
 * `UserDto` was `UserProfileDto`, declared inside `auth.dto.ts`. Two things were wrong with
 * that. The name said "profile", which reads as a *view* of a user rather than the user — and
 * a view is exactly what invites a second one (`AdminTeamOwnerSummaryDto` was that second
 * one, a userId plus two name fields). And the home said "auth", which is one caller: the
 * league member roster, the squad roster and every root-admin user surface all return the
 * same object and had no reason to import it from the authentication module.
 *
 * One module. Every DTO module that returns a user references a schema here rather than
 * restating any part of it. There are two shapes, split by whose account it is: `UserDto` for
 * the caller's own account and root-admin surfaces, and `MemberUserDto` (id and name) for
 * another member in a league or team member list, which must not see that member's email or
 * settings.
 *
 * **No viewer context lives here.** Access rule A8: the requester's relationship to what they
 * are reading travels once per league, not as fields on the entity. `UserDetailResponse`'s
 * `viewerAuthority` block is gone for that reason.
 */
import { z } from 'zod';
import { registerSchema } from './schema-registry';
import { AccountDeleteRefusal, AccountLimit, AuthProvider, ColorScheme, PasswordResetLinkOutcome, TimeFormat, UserStatus, NAME_MAX_LENGTH, PASSWORD_MAX_LENGTH, LOCALE_MAX_LENGTH, TIME_ZONE_MAX_LENGTH } from '@poolmaster/shared/domain';
import { EmailInputSchema, NewPasswordInputSchema, UsernameInputSchema } from './common.dto';

export const UserStatusSchema = z.enum(UserStatus).describe(
  'An account\'s standing: ACTIVE; INACTIVE, the member left the site (hidden from views, still signs in to come back '
  + 'or delete the account); SUSPENDED, locked out by a root admin (sessions revoked, sign-in and session refresh refused). '
  + 'A member moves only between ACTIVE and INACTIVE; only a root admin sets or clears SUSPENDED.',
);

export const UserDtoSchema = z.object({
  id: z.string().describe('Stable user identifier.'),
  email: z.string().describe('Primary email address for the user account.'),
  username: z.string().describe('Unique login identifier for the account.'),
  firstName: z.string().describe('First name shown in account and member-management surfaces.'),
  lastName: z.string().describe('Last name shown in account and member-management surfaces.'),
  status: UserStatusSchema,
  accountLimit: z.enum(AccountLimit).nullable().describe('What the account is limited to; null for an active one. HIDDEN_FROM_LEAGUES: its leagues do not see it, so My account is the only page with anything for it; it may still sign in and save its own details. Read this to choose where sign-in lands and whether to say the account is hidden, never `status`.'),
  canInactivate: z.boolean().describe('Whether the account\'s own user can leave the site with disableUser: true for an active account, false for one they already left and for a suspended one. It can still be refused when it is asked for: the platform\'s only root admin cannot leave.'),
  canReactivate: z.boolean().describe('Whether the account\'s own user can bring it back with enableUser: true for one they left, false for an active one and for a suspended one, which only a root admin clears.'),
  name: z.string().describe('The name to show for this person, worked out by the API (first and last name, else username, else email). Show it as given; never format a name from firstName and lastName.'),
  isRootAdmin: z.boolean().describe('Whether the user has platform-level root-admin access.'),
  authProvider: z
    .enum([AuthProvider.EMAIL, AuthProvider.GOOGLE, AuthProvider.APPLE])
    .optional()
    .describe('Authentication provider used for the account when known.'),
  timezone: z.string().optional().describe('IANA time zone the member sees dates and times in, picked at signup. Absent means US Eastern.'),
  locale: z.string().optional().describe('BCP 47 locale the member\'s dates are formatted in, e.g. en-US.'),
  displayTimeZone: z.string().describe('The IANA zone the member\'s dates and times are shown in, worked out by the API: their timezone when it is a known zone, else US Eastern. Show dates in it as given.'),
  displayLocale: z.string().describe('The BCP 47 locale the member\'s dates are written in, worked out by the API: English in the region of their locale (en-DE for de-DE; en-150 where the region has no English locale of its own), else en-US. Format dates in it as given.'),
  timeFormat: z
    .enum([TimeFormat.TWELVE_HOUR, TimeFormat.TWENTY_FOUR_HOUR])
    .optional()
    .describe('12-hour or 24-hour clock for the times the member sees. Absent means the locale\'s own.'),
  colorScheme: z
    .enum([ColorScheme.DEVICE, ColorScheme.LIGHT, ColorScheme.DARK])
    .optional()
    .describe('Appearance the member chose: follow the device, light or dark. Absent means no choice yet; the website then follows the device.'),
  createdAt: z.iso.datetime().optional().describe('Account creation timestamp in ISO 8601 format.'),
}).describe('A user account. The canonical User shape, returned for the authenticated caller and on root-admin management rows. A league or squad peer is a MemberUserDto.');
export type UserDto = z.infer<typeof UserDtoSchema>;

/**
 * Another member, as a league or team member list shows them: who they are and the name to
 * show. A member list never carries another member's email or account settings; a member's own
 * account is the `UserDto` on `/auth/me`.
 */
export const MemberUserDtoSchema = z.object({
  id: z.string().describe('Stable user identifier.'),
  name: UserDtoSchema.shape.name,
}).describe('Another member of a league or team: id and the name to show, and nothing from their account.');
export type MemberUserDto = z.infer<typeof MemberUserDtoSchema>;

export const UserResponseSchema = z.object({
  user: UserDtoSchema,
}).describe('Single-user response.');
export type UserResponse = z.infer<typeof UserResponseSchema>;

// --- Requests -----------------------------------------------------------------
// #202 step 3.4 — these were `account.dto.ts`'s `Account*Request` schemas, which named the
// caller rather than the object. Every one of them is a payload for an operation on a User;
// who is allowed to send it is the route's business, not the schema's. `account.dto.ts` is
// deleted with them.

const UserProfileUpdateRequestSchema = z.object({
  email: EmailInputSchema.describe('Updated primary contact email address.'),
  firstName: z
    .string()
    .trim()
    .min(1)
    .max(NAME_MAX_LENGTH)
    .describe('Updated first name.'),
  lastName: z
    .string()
    .trim()
    .min(1)
    .max(NAME_MAX_LENGTH)
    .describe('Updated last name.'),
  username: UsernameInputSchema.optional().describe('Updated login username, unique across usernames AND emails because login accepts either (409 ACCOUNT_USERNAME_TAKEN). Left out, it is unchanged.'),
  isRootAdmin: z.boolean().optional().describe('Whether the user holds the platform root-admin role after the save. Root admin only (403 otherwise); the platform keeps at least one root admin (409 ACCOUNT_LAST_ROOT_ADMIN), and a demotion revokes the user\'s sessions. Left out, it is unchanged.'),
  currentPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH).optional().describe('The caller\'s current password. Needed when they change their own email (422 CURRENT_PASSWORD_REQUIRED when left out, 422 INVALID_CURRENT_PASSWORD when wrong), and checked whenever they send it with their own profile. Not read on anyone else\'s.'),
}).describe("Profile update payload: every field of one save, written together or not at all (#3132). Sent by the user themselves or by a root admin (access rule A6).");
export type UserProfileUpdateRequest = z.infer<typeof UserProfileUpdateRequestSchema>;

const UserPreferencesUpdateRequestSchema = z.object({
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(TIME_ZONE_MAX_LENGTH)
    .nullable()
    .optional()
    .describe('Preferred IANA timezone. Omit to leave unchanged; null to clear it.'),
  locale: z
    .string()
    .trim()
    .min(1)
    .max(LOCALE_MAX_LENGTH)
    .nullable()
    .optional()
    .describe('Preferred locale. Omit to leave unchanged; null to clear it.'),
  timeFormat: z
    .enum([TimeFormat.TWELVE_HOUR, TimeFormat.TWENTY_FOUR_HOUR])
    .nullable()
    .optional()
    .describe('Preferred clock display format. Omit to leave unchanged; null to clear it.'),
  colorScheme: z
    .enum([ColorScheme.DEVICE, ColorScheme.LIGHT, ColorScheme.DARK])
    .nullable()
    .optional()
    .describe('Appearance: follow the device, light or dark. Omit to leave unchanged; null to clear it.'),
}).describe('Preferences update payload. Omitted fields are untouched; null clears a field.');
export type UserPreferencesUpdateRequest = z.infer<typeof UserPreferencesUpdateRequestSchema>;

const UserPasswordChangeRequestSchema = z.object({
  currentPassword: z
    .string()
    .min(1)
    .max(PASSWORD_MAX_LENGTH)
    .describe('Existing password, which must match before the password can be changed.'),
  newPassword: NewPasswordInputSchema.describe('New password to persist for future sign-in attempts.'),
}).describe('Password-change payload. Self only, because it requires the current password (A6).');
export type UserPasswordChangeRequest = z.infer<typeof UserPasswordChangeRequestSchema>;

export const UserResetPasswordResponseSchema = z.object({
  outcome: z.enum(PasswordResetLinkOutcome).describe('Whether the reset link was sent to the account\'s email address, and if not, why: the email settings held it back, the account signs in without a password, or it was sent as many links this hour as it may be.'),
}).describe('What came of sending a person a password reset link (#849).');
export type UserResetPasswordResponse = z.infer<typeof UserResetPasswordResponseSchema>;

export const UserDeleteRequestSchema = z.object({
  email: EmailInputSchema.describe('Email confirmation required before permanently deleting the inactive account. Matched after trimming and lowercasing.'),
}).describe('Permanent-delete confirmation payload.');
export type UserDeleteRequest = z.infer<typeof UserDeleteRequestSchema>;

const UserDeletionResponseSchema = z.object({
  refusal: z.enum(AccountDeleteRefusal).nullable().describe('Why deleteUser would refuse the account now, the first reason that applies; null when it would delete it, once its email is typed back. ACCOUNT_ACTIVE: it is inactivated first (409 ACCOUNT_DELETE_REQUIRES_INACTIVE). LAST_ROOT_ADMIN: no other active root admin would be left (409 ACCOUNT_LAST_ROOT_ADMIN). LEAGUE_RECORDS: a league membership, a seat on a team or a team it created still names it, whatever their status (409 ACCOUNT_DELETE_DEPENDENCIES_EXIST). A client shows Delete account held with this reason.'),
}).describe('Whether an account can be permanently deleted now, and why not (#4662).');
export type UserDeletionResponse = z.infer<typeof UserDeletionResponseSchema>;

const SetUserStatusRequestSchema = z.object({
  status: UserStatusSchema.describe('The status the account should have after the change. Root admin only.'),
}).describe('Root-admin status-change payload.');
export type SetUserStatusRequest = z.infer<typeof SetUserStatusRequestSchema>;

// --- Published contract (#192) -------------------------------------------------
registerSchema('UserDto', UserDtoSchema);
registerSchema('MemberUserDto', MemberUserDtoSchema);
registerSchema('UserResponse', UserResponseSchema);
registerSchema('UserProfileUpdateRequest', UserProfileUpdateRequestSchema);
registerSchema('UserPreferencesUpdateRequest', UserPreferencesUpdateRequestSchema);
registerSchema('UserPasswordChangeRequest', UserPasswordChangeRequestSchema);
registerSchema('UserResetPasswordResponse', UserResetPasswordResponseSchema);
registerSchema('UserDeleteRequest', UserDeleteRequestSchema);
registerSchema('UserDeletionResponse', UserDeletionResponseSchema);
registerSchema('SetUserStatusRequest', SetUserStatusRequestSchema);
registerSchema('UserStatus', UserStatusSchema);
