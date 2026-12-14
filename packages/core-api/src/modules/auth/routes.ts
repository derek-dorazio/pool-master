/**
 * Auth module — registers authentication routes under /api/v1/auth.
 *
 * Routes:
 *   POST /register        — Create account with username/email/password
 *   POST /login           — Authenticate with username or email and receive tokens
 *   POST /refresh         — Exchange refresh token for new access token
 *   POST /logout          — Revoke refresh token
 *   POST /password-reset/request — Email a one-time reset link (#847)
 *   POST /password-reset/confirm — Set a new password with that link (#847)
 *   POST /email-change/undo      — Put back an account's old email address (#903 A5)
 */

import { systemClock } from '../../core/clock';
import type { FastifyInstance } from 'fastify';
import { AuthService } from './auth-service';
import { PasswordResetService } from './password-reset-service';
import { EmailChangeUndoService } from './email-change-undo-service';
import { createAuthHandlers } from './handler';
import type { SignInRateLimitModuleOptions } from './sign-in-rate-limit';
import { readApplicationBaseUrl, type MailModuleOptions } from '../email';
import { getAppPrisma } from '../../core/prisma-context';
import { PrismaEmailChangeTransaction, PrismaUserRepository } from '../../adapters';
// Registers ErrorEnvelope and SuccessResponse, which this module's routes $ref (#192).
import '@poolmaster/shared/dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
// Registers the named components this module's routes $ref (#192).
import '@poolmaster/shared/dto/auth.dto';
import { AccessRole, PublicReason } from '../../plugins/route-access';

export function authModule(fastify: FastifyInstance, opts: MailModuleOptions & SignInRateLimitModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const prisma = getAppPrisma(fastify);
  const users = new PrismaUserRepository(prisma);
  const authService = new AuthService(users, prisma, systemClock, fastify.log);
  const appBaseUrl = readApplicationBaseUrl(process.env);
  const passwordResetService = new PasswordResetService({ now: systemClock,
    users,
    prisma,
    email: opts.email,
    appBaseUrl,
    logger: fastify.log,
  });
  const emailChangeUndoService = new EmailChangeUndoService({ now: systemClock, users, prisma, emailChanges: new PrismaEmailChangeTransaction(prisma), email: opts.email, appBaseUrl, logger: fastify.log });
  const handlers = createAuthHandlers(authService, passwordResetService, emailChangeUndoService, opts.signInRateLimit);

  // --- Registration ---
  fastify.post('/register', {
    access: { roles: [AccessRole.PUBLIC], reason: PublicReason.CREDENTIAL_IN_REQUEST },
    schema: {
      tags: ['Auth'],
      summary: 'Register a new user account',
      description:
        'Creates a new username/email/password account, issues the initial auth tokens, and returns the authenticated user profile used to enter the PoolMaster app. 429 SIGN_UP_RATE_LIMITED when this address has created too many accounts in the last minute.',
      operationId: 'registerUser',
      body: schemaRef('RegisterRequest'),
      response: {
        201: schemaRef('AuthResponse'),
        400: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
        429: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handlers.register,
  });

  // --- Login ---
  fastify.post('/login', {
    access: { roles: [AccessRole.PUBLIC], reason: PublicReason.CREDENTIAL_IN_REQUEST },
    schema: {
      tags: ['Auth'],
      summary: 'Authenticate with username or email and password',
      description:
        'Authenticates an existing account using username or email plus password, then returns the authenticated user profile plus fresh access, refresh, and CSRF tokens. 429 SIGN_IN_RATE_LIMITED when this address, or this username or email from any address, has tried too often in the last minute; every try counts, right or wrong.',
      operationId: 'loginUser',
      body: schemaRef('LoginRequest'),
      response: {
        200: schemaRef('AuthResponse'),
        401: schemaRef('ErrorEnvelope'),
        429: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handlers.login,
  });

  // --- Token Refresh ---
  fastify.post('/refresh', {
    access: { roles: [AccessRole.PUBLIC], reason: PublicReason.CREDENTIAL_IN_REQUEST },
    schema: {
      tags: ['Auth'],
      summary: 'Exchange refresh token for new access token',
      description:
        'Rotates the refresh-token session forward and returns a new token bundle. Browser clients normally rely on the refresh cookie rather than sending a body payload.',
      operationId: 'refreshToken',
      response: {
        200: schemaRef('TokenRefreshResponse'),
        401: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handlers.refresh,
  });

  // --- Logout ---
  fastify.post('/logout', {
    access: { roles: [AccessRole.PUBLIC], reason: PublicReason.CREDENTIAL_IN_REQUEST },
    schema: {
      tags: ['Auth'],
      summary: 'Revoke refresh token',
      description:
        'Revokes the current refresh-token session so the browser or client must authenticate again before making further authenticated requests.',
      operationId: 'logoutUser',
      response: {
        200: schemaRef('SuccessResponse'),
        400: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handlers.logout,
  });

  // --- Password recovery (#847) ---
  fastify.post('/password-reset/request', {
    // #847 — for someone who cannot sign in; it answers the same whether or not an account matches.
    access: { roles: [AccessRole.PUBLIC], reason: PublicReason.CREDENTIAL_IN_REQUEST },
    schema: {
      tags: ['Auth'],
      summary: 'Email a password reset link',
      description:
        'Public. Looks up the account by email or username and, when one matches, emails it a link that sets a new password. The link works once and expires after `linkValidMinutes`, and a newer request cancels it. The answer is the same 202 whether or not an account matched, so it never tells a caller which emails or usernames have accounts. 429 PASSWORD_RESET_RATE_LIMITED when this address has asked too often in the last minute.',
      operationId: 'requestPasswordReset',
      body: schemaRef('PasswordResetRequest'),
      response: {
        202: schemaRef('PasswordResetRequestedResponse'),
        400: schemaRef('ErrorEnvelope'),
        429: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handlers.requestPasswordReset,
  });

  fastify.post('/password-reset/confirm', {
    // #847 — the reset token is its whole authority.
    access: { roles: [AccessRole.PUBLIC], reason: PublicReason.CREDENTIAL_IN_REQUEST },
    schema: {
      tags: ['Auth'],
      summary: 'Set a new password with a reset link',
      description:
        'Public; the token from the reset link is the whole authority. Sets the new password, cancels the account\'s other reset links and signs the account out on every device; the caller then signs in with the new password. 400 PASSWORD_RESET_LINK_INVALID for a link that is unknown, used, cancelled or expired (one code for all four), 400 PASSWORD_CONFIRMATION_MISMATCH when the two passwords differ, 429 PASSWORD_RESET_RATE_LIMITED when this address has tried too often in the last minute.',
      operationId: 'confirmPasswordReset',
      body: schemaRef('PasswordResetConfirmRequest'),
      response: {
        200: schemaRef('SuccessResponse'),
        400: schemaRef('ErrorEnvelope'),
        429: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handlers.confirmPasswordReset,
  });

  // --- Undoing an email change (#903 A5) ---
  fastify.post('/email-change/undo', {
    // #903 A5 — for someone whose account was taken over; the emailed token is its whole authority.
    access: { roles: [AccessRole.PUBLIC], reason: PublicReason.CREDENTIAL_IN_REQUEST },
    schema: {
      tags: ['Auth'],
      summary: 'Put back an account\'s old email address',
      description:
        'Public; the token from the link in the "your email address was changed" email, sent to the old address, is the whole authority. Puts the old address back, replaces the password with a random one nobody knows (an account without a password stays without one), cancels the links from any later email change and the account\'s open reset links, and signs the account out on every device; the caller then resets the password, which now reaches the old address. The link works once and for 7 days. 400 EMAIL_CHANGE_UNDO_LINK_INVALID for a link that is unknown, used, cancelled or expired (one code for all four), 409 EMAIL_CHANGE_UNDO_ADDRESS_TAKEN when another account has the old address now, 429 EMAIL_CHANGE_UNDO_RATE_LIMITED when this address has tried too often in the last minute.',
      operationId: 'undoEmailChange',
      body: schemaRef('EmailChangeUndoRequest'),
      response: {
        200: schemaRef('SuccessResponse'),
        400: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
        429: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handlers.undoEmailChange,
  });

  // #202 step 3.4 — `GET /auth/me` is gone. "Read a user" was one operation split two ways:
  // `getCurrentUser` here and `adminGetUserDetail` under `/admin/users/:userId`. Both are now
  // `GET /api/v1/users/:userId`, where `me` resolves to the caller — the subject is a
  // parameter, and access rule A6 decides who may ask.
}
