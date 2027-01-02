/**
 * The `User` operation set (#202 step 3.4).
 *
 * One route per operation, mounted at `/api/v1/users`. `:userId` accepts `me`, which resolves
 * to the authenticated caller, so a user editing their own profile and a root admin editing
 * somebody's are the same endpoint with a different subject — which is what
 * `docs/DOMAIN-OPERATIONS.md` means by "scope is a parameter of the operation".
 *
 * This replaces `/api/v1/account/*` (seven routes), `/api/v1/admin/users/*` (eight routes) and
 * `/api/v1/auth/me`. Sixteen routes over two DTO families become eleven over one.
 *
 * None of these responses carries viewer context — who is asking is not a property of the user
 * being read (access rule A8).
 */
import type { FastifyInstance } from 'fastify';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { errorResponses, schemaComponentsPlugin } from '../../plugins/schema-components';
// Registers the named components these routes $ref (#192).
import '@poolmaster/shared/dto/users.dto';
import '@poolmaster/shared/dto/email-preferences.dto';
import '@poolmaster/shared/dto/billing.dto';
// Registers ErrorEnvelope and SuccessResponse, which this module's routes $ref (#192).
import '@poolmaster/shared/dto';
import type { SessionCookies } from '../../core/session-cookies';
import { createUserHandlers } from './handler';
import type { UserService } from './user-service';
import type { PaymentHistoryService } from '../billing/payment-history-service';
import type { AuthService } from '../auth/auth-service';
import type { EmailPreferencesService } from '../email/email-preferences-service';
import { ME_OR_USER_ID_PATTERN } from '../../plugins/id-path-parameters';
import { accountInPath, subjectOf } from './user-access';
import { AccessRole } from '../../plugins/route-access';

export interface UsersModuleOptions {
  userService: UserService;
  authService: AuthService;
  paymentHistoryService: PaymentHistoryService;
  emailPreferences: EmailPreferencesService;
  /** The session cookies of this environment. */
  sessionCookies: SessionCookies;
}

/**
 * `:userId` is the caller's `me` or a user id. Anything else is a 400 here rather than reaching
 * the database: the column is a uuid, and Postgres answered a malformed one with an error that
 * surfaced as a 500.
 */
const USER_ID_PARAMS = {
  type: 'object',
  required: ['userId'],
  properties: {
    userId: {
      type: 'string',
      pattern: ME_OR_USER_ID_PATTERN,
      description: '`me` for the authenticated caller, or a user id.',
    },
  },
} as const;

/** Every user route can 401, 403 and 404, and every `:userId` route 400; the rest are per-operation. */
function withUserErrorResponses(
  success: Record<number, unknown>,
  extra: number[] = [],
): Record<number, unknown> {
  return { ...success, ...errorResponses(400, 401, 403, 404, ...extra) };
}

export function usersModule(fastify: FastifyInstance, opts: UsersModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const handlers = createUserHandlers(opts.userService, opts.authService, opts.emailPreferences, opts.paymentHistoryService, opts.sessionCookies);

  fastify.get('/:userId', {
    access: { roles: [AccessRole.ACCOUNT_OWNER, AccessRole.ROOT_ADMIN], scope: accountInPath },
    schema: {
      tags: ['Users'],
      summary: 'Read one user',
      description:
        'Returns one user as the canonical UserDto. `me` resolves to the authenticated caller. Access rule A6: the subject themselves, or a root admin. Carries no viewer context (A8).',
      operationId: 'getUser',
      params: USER_ID_PARAMS,
      response: withUserErrorResponses({ 200: schemaRef('UserResponse') }),
    },
    handler: handlers.readUser,
  });

  fastify.get('/:userId/deletion', {
    access: { roles: [AccessRole.ACCOUNT_OWNER, AccessRole.ROOT_ADMIN], scope: accountInPath },
    schema: {
      tags: ['Users'],
      summary: 'Read whether a user can be deleted now',
      description:
        'Answers why deleteUser would refuse the account, or null when it would delete it (#4662). It is the delete\'s own rule at the moment asked; the delete asks it again behind its locks and is the guard. A read of its own because it counts the account\'s leagues and teams and only the page that offers the delete needs it. Access as the delete\'s, rule A6: the subject themselves, or a root admin.',
      operationId: 'getUserDeletion',
      params: USER_ID_PARAMS,
      response: withUserErrorResponses({ 200: schemaRef('UserDeletionResponse') }),
    },
    handler: handlers.readDeletion,
  });

  fastify.put('/:userId/profile', {
    access: { roles: [AccessRole.ACCOUNT_OWNER, AccessRole.ROOT_ADMIN], scope: accountInPath },
    schema: {
      tags: ['Users'],
      summary: 'Update a user profile',
      description:
        'Updates every field of one profile save together (#3132): email, first name and last name, and optionally the login username and the root-admin role, written in one transaction so a refused part leaves nothing written. One operation for either caller — the subject themselves or a root admin (A6). The email and username must each be unique across account emails and usernames, because login accepts either (409 ACCOUNT_EMAIL_TAKEN, its `details` an `AccountEmailRefusalDetails` naming the field `email`; 409 ACCOUNT_USERNAME_TAKEN, its `details` an `AccountUsernameRefusalDetails` naming the field `username`). A person who changes their own email sends `currentPassword` too, and every other session of the account ends while the caller stays signed in: left out, 422 CURRENT_PASSWORD_REQUIRED; wrong, 422 INVALID_CURRENT_PASSWORD; the `details` of each a `CurrentPasswordRefusalDetails` naming the field `currentPassword`, and nothing is saved. An email that differs only in capitals is no change, and a root admin changing another account\'s email sends none. `isRootAdmin` is root admin only (403 ROOT_ADMIN_ACCESS_REQUIRED); self-demotion is permitted, the platform keeps an administrator (409 ACCOUNT_LAST_ROOT_ADMIN), and a demotion revokes the user\'s sessions so the removed authority cannot be used until re-login.',
      operationId: 'updateUserProfile',
      params: USER_ID_PARAMS,
      body: schemaRef('UserProfileUpdateRequest'),
      response: withUserErrorResponses({ 200: schemaRef('UserResponse') }, [400, 409, 422]),
    },
    handler: handlers.updateProfile,
  });

  fastify.put('/:userId/preferences', {
    access: { roles: [AccessRole.ACCOUNT_OWNER, AccessRole.ROOT_ADMIN], scope: accountInPath },
    schema: {
      tags: ['Users'],
      summary: 'Update user preferences',
      description:
        'Updates the time zone, locale and 12- or 24-hour clock the member sees dates in. An omitted field is left unchanged; an explicit null clears it. An unknown time zone answers 422 TIME_ZONE_UNKNOWN, its `details` a `TimeZoneRefusalDetails` naming the field `timezone`; a malformed locale 422 LOCALE_UNKNOWN, its `details` a `LocaleRefusalDetails` naming the field `locale`.',
      operationId: 'updateUserPreferences',
      params: USER_ID_PARAMS,
      body: schemaRef('UserPreferencesUpdateRequest'),
      response: withUserErrorResponses({ 200: schemaRef('UserResponse') }, [409, 422]),
    },
    handler: handlers.updatePreferences,
  });

  fastify.get('/:userId/email-preferences', {
    access: { roles: [AccessRole.ACCOUNT_OWNER, AccessRole.ROOT_ADMIN], scope: accountInPath },
    schema: {
      tags: ['Users'],
      summary: 'Read which categories of email a user gets',
      description:
        'One switch per category of email a member can turn off, the same for every league; account and membership emails have none. Also says why the address gets no email at all, when it bounced for good or was marked as spam. Access rule A6: the subject themselves, or a root admin.',
      operationId: 'getUserEmailPreferences',
      params: USER_ID_PARAMS,
      response: withUserErrorResponses({ 200: schemaRef('EmailPreferencesResponse') }),
    },
    handler: handlers.readEmailPreferences,
  });

  fastify.put('/:userId/email-preferences', {
    access: { roles: [AccessRole.ACCOUNT_OWNER, AccessRole.ROOT_ADMIN], scope: accountInPath },
    schema: {
      tags: ['Users'],
      summary: 'Turn one category of email on or off',
      description:
        'Sets one category\'s switch and returns them all. The same switch an email\'s "Stop these emails" link turns off. Access rule A6: the subject themselves, or a root admin.',
      operationId: 'updateUserEmailPreference',
      params: USER_ID_PARAMS,
      body: schemaRef('EmailPreferenceUpdateRequest'),
      response: withUserErrorResponses({ 200: schemaRef('EmailPreferencesResponse') }),
    },
    handler: handlers.updateEmailPreference,
  });

  fastify.get('/:userId/payments', {
    access: { roles: [AccessRole.ACCOUNT_OWNER, AccessRole.ROOT_ADMIN], scope: accountInPath },
    schema: {
      tags: ['Users'],
      summary: 'List the payments a user made',
      description:
        'Every payment the user made, in any of their leagues, newest first (#987): date, amount in US cents, what it was for and the league. While payments are off, each expansion is a $0 line that says it was free. No card data is kept. Access rule A6: the subject themselves, or a root admin.',
      operationId: 'listUserPayments',
      params: USER_ID_PARAMS,
      response: withUserErrorResponses({ 200: schemaRef('UserPaymentListResponse') }),
    },
    handler: handlers.listPayments,
  });

  fastify.post('/:userId/password', {
    access: { roles: [AccessRole.ACCOUNT_OWNER], scope: accountInPath },
    schema: {
      tags: ['Users'],
      summary: 'Change your own password',
      description:
        'Changes the password after validating the current one. Self only (A6): a root admin resetting somebody else uses the reset operation, which has a different subject rather than merely a different precondition. Other sessions are revoked while the caller stays signed in. A wrong current password answers 422 INVALID_CURRENT_PASSWORD, its `details` a `CurrentPasswordRefusalDetails` naming the field `currentPassword`.',
      operationId: 'changeUserPassword',
      params: USER_ID_PARAMS,
      body: schemaRef('UserPasswordChangeRequest'),
      response: withUserErrorResponses({ 200: schemaRef('SuccessResponse') }, [400, 409, 422]),
    },
    handler: handlers.changePassword,
  });

  fastify.post('/:userId/reset-password', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Users'],
      summary: "Reset another user's password",
      description:
        "Emails the target user a password reset link, the same one they could ask for on sign in and under the same per-account hourly limit (#849); they set the new password themselves, and their sessions end when they do. To lock someone out, set the account Inactive or Suspended (`setUserStatus`), which ends their sessions everywhere; an access token they hold lasts until it expires, at most 15 minutes. Answers what came of it: SENT, EMAIL_SKIPPED (the email settings or allow list held it back), NO_PASSWORD (the account signs in without one) or ACCOUNT_RATE_LIMITED. Root admin only (A6).",
      operationId: 'resetUserPassword',
      params: USER_ID_PARAMS,
      response: withUserErrorResponses({ 200: schemaRef('UserResetPasswordResponse') }),
    },
    handler: handlers.resetPassword,
  });

  fastify.post('/:userId/disable', {
    access: { roles: [AccessRole.ACCOUNT_OWNER], scope: accountInPath },
    schema: {
      tags: ['Users'],
      summary: 'Leave the site',
      description:
        'Moves your own account from ACTIVE to INACTIVE and revokes every live session, atomically, except the cookie session you did it from (A9: an inactive account may still sign in to come back or delete itself). Your own account only: another account answers 403 USER_WRITE_FORBIDDEN, and a root admin sets it with setUserStatus. Idempotent: already inactive succeeds unchanged. A suspended account answers 403 ACCOUNT_SUSPENDED. Rejected for the last remaining active root admin. A status another request changed after this one read it answers 409 ACCOUNT_STATUS_CHANGED, and the other change stands.',
      operationId: 'disableUser',
      params: USER_ID_PARAMS,
      response: withUserErrorResponses({ 200: schemaRef('UserResponse') }, [409]),
    },
    handler: handlers.disableUser,
  });

  fastify.post('/:userId/enable', {
    access: { roles: [AccessRole.ACCOUNT_OWNER], scope: accountInPath },
    schema: {
      tags: ['Users'],
      summary: 'Come back to the site',
      description:
        'Moves your own account from INACTIVE to ACTIVE and rotates a fresh session so it is immediately usable. Your own account only: another account answers 403 USER_WRITE_FORBIDDEN, and a root admin sets it with setUserStatus. Idempotent. A suspended account answers 403 ACCOUNT_SUSPENDED. A status another request changed after this one read it answers 409 ACCOUNT_STATUS_CHANGED, and the other change stands.',
      operationId: 'enableUser',
      params: USER_ID_PARAMS,
      response: withUserErrorResponses({ 200: schemaRef('UserResponse') }, [409]),
    },
    handler: handlers.enableUser,
  });

  fastify.put('/:userId/status', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Users'],
      summary: "Set a user's status",
      description:
        'Root admin only (#2415): sets any account to ACTIVE, INACTIVE or SUSPENDED. Leaving ACTIVE revokes every live session of the account in the same transaction: a suspended account cannot sign in (403 ACCOUNT_SUSPENDED) or refresh a session (401) until a root admin sets it back, and an access token it already holds keeps working until it expires, at most 15 minutes (rule A9; the token is not re-checked per request). Idempotent. Rejected for the last remaining active root admin. A status another request changed after this one read it answers 409 ACCOUNT_STATUS_CHANGED, and the other change stands.',
      operationId: 'setUserStatus',
      params: USER_ID_PARAMS,
      body: schemaRef('SetUserStatusRequest'),
      response: withUserErrorResponses({ 200: schemaRef('UserResponse') }, [409]),
    },
    handler: handlers.setStatus,
  });

  fastify.delete('/:userId', {
    access: { roles: [AccessRole.ACCOUNT_OWNER, AccessRole.ROOT_ADMIN], scope: accountInPath },
    // An account deleting itself locks its row as the delete does from the start (#3580).
    config: {
      deletesOwnAccount: (request) => {
        const actor = request.authUser;
        const { userId } = request.params as { userId: string };
        return actor !== undefined && subjectOf(actor, userId) === actor.userId;
      },
    },
    schema: {
      tags: ['Users'],
      summary: 'Permanently delete an inactive user',
      description:
        'Removes the user row and the user-owned data that references it, in one transaction. Self-delete and admin-delete are ONE operation (A6). Gated: the account must not be ACTIVE — the one place the status is a write precondition rather than a read filter (A9) — the exact email must be confirmed, no league-scoped data may remain, and the last root admin cannot be removed. An account another request brought back to ACTIVE after this one read it answers 409 ACCOUNT_STATUS_CHANGED, and the account stays; one another delete removed first (its own, or a root admin\'s) answers 404 USER_NOT_FOUND.',
      operationId: 'deleteUser',
      params: USER_ID_PARAMS,
      body: schemaRef('UserDeleteRequest'),
      response: withUserErrorResponses({ 200: schemaRef('SuccessResponse') }, [400, 409]),
    },
    handler: handlers.deleteUser,
  });
}
