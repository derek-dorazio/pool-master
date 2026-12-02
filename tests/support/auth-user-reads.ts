/**
 * The auth guard's user reads for app tests that sign their own access tokens (#2407): root admin
 * is read from the user row, not the token, so a test names which of its users are root admins.
 * Every other id reads as an ordinary user. A set is read at each request, so a test may add to it.
 */
import type { AuthUserReads } from '../../packages/core-api/src/plugins/auth-guard';
import { buildUser } from '../factories';

export function authUserReads(rootAdminIds: readonly string[] | ReadonlySet<string> = []): AuthUserReads {
  const isRootAdmin = (id: string) => (rootAdminIds instanceof Set ? rootAdminIds.has(id) : (rootAdminIds as readonly string[]).includes(id));
  return { findById: async (id) => buildUser({ id, isRootAdmin: isRootAdmin(id) }) };
}
