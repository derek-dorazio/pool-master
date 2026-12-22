import { randomUUID } from 'node:crypto';

/**
 * The API refuses to start on a platform with no root admin unless it is given the first one to
 * make (#3293). A test that boots the real app (`buildApp`) calls this first, so the boot does not
 * depend on whether an earlier test left a root admin behind. The test's own root admins are made
 * by the test; this one only lets the app start, with a password nothing else knows. Its email is
 * in `emailDomain`, the suite's own, so the suite's clean-up removes the admin a boot makes.
 */
export function setFirstRootAdminSignIn(suite: string, emailDomain: `@${string}`, env: NodeJS.ProcessEnv = process.env): void {
  env['FIRST_ROOT_ADMIN_EMAIL'] = `${suite}-first-admin${emailDomain}`;
  env['FIRST_ROOT_ADMIN_USERNAME'] = `${suite}-first-admin`;
  env['FIRST_ROOT_ADMIN_PASSWORD'] = `${suite}-${randomUUID()}`;
}
