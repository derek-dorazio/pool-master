/**
 * Auth response envelopes.
 *
 * #202 step 3.4 — the `User` projection is no longer here. It lived here over a local
 * `UserRow` interface, one of four copies; `users.mapper.ts` owns the only one now, over the
 * canonical domain `User`.
 */
import type { AuthResponse, PasswordResetRequestedResponse, TokenRefreshResponse } from '@poolmaster/shared/dto';
import type { User } from '@poolmaster/shared/domain';
import { toUserDto } from './users.mapper';

/**
 * The tokens an answer's body may carry. The refresh token is not among them (#4619): it travels
 * only in its cookie, which no script on the page can read.
 */
interface AnsweredTokens {
  accessToken: string;
  csrfToken: string;
}

export function toAuthResponse(user: User, tokens: AnsweredTokens): AuthResponse {
  return {
    user: toUserDto(user),
    tokens: {
      accessToken: tokens.accessToken,
      csrfToken: tokens.csrfToken,
    },
  };
}

// #206 — `tokens.sessionId` is deliberately not mapped out. It lives in the access token's
// `sid` claim, which the browser cannot read (httpOnly) and does not need: the client-log
// ingest route reads it from the token server-side.
export function toTokenRefreshResponse(tokens: AnsweredTokens): TokenRefreshResponse {
  return {
    accessToken: tokens.accessToken,
    csrfToken: tokens.csrfToken,
  };
}

/** A password reset request's answer: the same for every caller, with how long a link works. */
export function toPasswordResetRequestedResponse(linkValidMinutes: number): PasswordResetRequestedResponse {
  return { success: true, linkValidMinutes };
}
