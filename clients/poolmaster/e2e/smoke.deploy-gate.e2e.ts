import { test } from '@playwright/test';
import { adminSignInReachManageLogOut, readAdminCredentials } from './helpers/admin-session';

/**
 * #278 — the deploy gate's sign-in check. In the `deploy-gate` project by its file name (#3951),
 * which is all the run against QA runs, and run pre-merge too so the test itself is proven before
 * it first meets a deploy. It assumes nothing about which leagues the site feeds or which test
 * sets it holds.
 *
 * Creates no domain data, so it needs no teardown. It is not read-only: sign-in issues a
 * refresh token and log-out revokes it, leaving one revoked token row per run.
 */
test(
  'root admin signs in, reaches the manage hub, and logs out back to the sign-in shell',
  async ({ page }) => {
    await adminSignInReachManageLogOut(page, readAdminCredentials());
  },
);
