import type { QueryClient } from '@tanstack/react-query';
import { getUserQueryKey, type GetUserResponse, type UserDto } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { SELF_USER_ID } from '@/features/account/user-routing';

/** The signed-in user's read, `GET /users/me`: what the auth provider holds. */
export const AUTH_ME_READ = { path: { userId: SELF_USER_ID } };

/**
 * The signed-in user's one cache entry, the generated key of `getUser` for `me`. It holds the
 * API's whole answer (`{ user }`), or null once the session is gone. Built when asked, since the
 * generated key carries the client's base URL.
 */
export function authMeQueryKey() {
  return getUserQueryKey(AUTH_ME_READ);
}

/** The signed-in user's read: what a write to their own profile or preferences makes stale. */
export function authMeReads() {
  return [readsOf(getUserQueryKey, AUTH_ME_READ)];
}

/**
 * The cached session user is the canonical `UserDto` (#202).
 *
 * `AuthSessionUserUpdate` used to be a union of four response-map derivations — the `user`
 * field read out of the update-profile, update-preferences, enable-user and disable-user
 * response maps in turn. That was four spellings of one type, and it coupled this file to the
 * *shape of four response envelopes*. Every user operation now returns `UserResponse`, so the
 * union is `UserDto`.
 */
export type AuthSessionUser = UserDto;
export type AuthSessionData = AuthSessionUser | null;
/** What the session's cache entry holds: the API's answer, or null when no one is signed in. */
export type AuthSessionEntry = GetUserResponse | null;

// #206 — this used to carry a `withResolvedSessionId` merge, because account responses
// returned a user without the `sessionId` that the current-user read had supplied and a naive
// setQueryData would erase it. No response carries a session id any more, so the cached
// user is whatever the server last returned.
export function setAuthSessionUser(
  queryClient: QueryClient,
  user: AuthSessionUser,
): AuthSessionUser {
  const entry: AuthSessionEntry = { user };
  queryClient.setQueryData<AuthSessionEntry>(authMeQueryKey(), entry);
  return user;
}

export function clearAuthSession(queryClient: QueryClient): void {
  queryClient.setQueryData<AuthSessionEntry>(authMeQueryKey(), null);
}
