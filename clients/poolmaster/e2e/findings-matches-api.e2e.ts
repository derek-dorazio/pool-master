import { expect, test } from '@playwright/test';
import type { ProviderSyncFindingCountsResponse, ProviderSyncFindingListResponse, UpcomingStartsResponse } from '@poolmaster/shared/generated/hey-api';
import { adminApiHeaders } from './helpers/admin-api';
import { adminSignIn, readAdminCredentials } from './helpers/admin-session';

/**
 * #3308 — Findings, the root admin's start page, shows what the API decides. A root admin lands on
 * Findings from /manage; its Open tab lists exactly the findings the API marks as needing an action,
 * in the API's order (errors first), and the Findings menu item and the Open tab carry the API's
 * count; showing everything lists every finding the API keeps. Its Starting soon tab lists exactly
 * the slots the API's watch reads for the next 2 days, and for the next 7 once chosen.
 *
 * Read-only: it reads whatever findings and starts the stack holds, so it builds no world and
 * leaves nothing behind (`rules/testing-rules.md` §6 *Browser E2E Tests*).
 */

test('Findings lists exactly what the API marks as needing an action, with its count, and Starting soon what its watch reads', async ({ page, playwright }, testInfo) => {
  const credentials = readAdminCredentials();
  const api = await playwright.request.newContext({ baseURL: testInfo.project.use.baseURL });
  try {
    const headers = await adminApiHeaders(api, credentials);
    if (headers === null) throw new Error('The root admin could not sign in to the API.');
    const read = async <T>(path: string): Promise<T> => {
      const response = await api.get(path, { headers });
      expect(response.status(), path).toBe(200);
      return (await response.json()) as T;
    };

    await adminSignIn(page, credentials);
    await page.goto('/manage');
    await expect(page).toHaveURL(/\/manage\/findings(\?.*)?$/);
    // Read after the page, so a finding raised in between is on both.
    const [{ findings }, { needsAction }] = await Promise.all([
      read<ProviderSyncFindingListResponse>('/api/v1/ingestion/sync-findings'),
      read<ProviderSyncFindingCountsResponse>('/api/v1/ingestion/sync-findings/counts'),
    ]);
    const rowIds = async () => (await page.getByTestId('root-admin-sync-findings-table').locator('tr[data-row-id]').evaluateAll(
      (rows) => rows.map((row) => row.getAttribute('data-row-id')),
    ));

    await test.step('the Open tab lists the findings needing an action, errors first, and the menu shows their count', async () => {
      await expect(page.getByTestId('root-admin-sync-findings-table')).toBeVisible();
      await expect(page.getByRole('alert')).toHaveCount(0);
      expect(await rowIds()).toEqual(findings.filter((finding) => finding.needsAction).map((finding) => finding.id));
      expect(findings.filter((finding) => finding.needsAction)).toHaveLength(needsAction);
      await expect(page.getByTestId('root-admin-manage-menu-findings')).toContainText(String(needsAction));
      await expect(page.getByTestId('root-admin-findings-tab-open')).toContainText(String(needsAction));
    });

    await test.step('showing everything lists every finding the API keeps, its status filter aside', async () => {
      await page.getByTestId('root-admin-sync-findings-view-all').click();
      await expect(page).toHaveURL(/show=all/);
      const openIds = findings.filter((finding) => finding.status === 'OPEN').map((finding) => finding.id);
      await expect.poll(rowIds).toEqual(openIds);
    });

    await test.step('Starting soon lists the slots the watch reads for the next 2 days, then the next 7', async () => {
      await page.getByTestId('root-admin-findings-tab-starting-soon').click();
      await expect(page.getByTestId('root-admin-starting-soon-table')).toBeVisible();
      await expect(page.getByRole('alert')).toHaveCount(0);
      const slotRowIds = async () => (await page.getByTestId('root-admin-starting-soon-table').locator('tr[data-row-id]').evaluateAll(
        (rows) => rows.map((row) => row.getAttribute('data-row-id')),
      ));
      const twoDays = await read<UpcomingStartsResponse>('/api/v1/ingestion/upcoming-starts?horizon=NEXT_2_DAYS');
      await expect.poll(async () => new Set(await slotRowIds())).toEqual(new Set(twoDays.slots.flatMap((slot) => [slot.seasonSlotId, ...slot.games.map((game) => game.id)])));

      await page.getByTestId('root-admin-starting-soon-horizon-NEXT_7_DAYS').click();
      await expect(page).toHaveURL(/within=NEXT_7_DAYS/);
      const sevenDays = await read<UpcomingStartsResponse>('/api/v1/ingestion/upcoming-starts?horizon=NEXT_7_DAYS');
      await expect.poll(async () => new Set(await slotRowIds())).toEqual(new Set(sevenDays.slots.flatMap((slot) => [slot.seasonSlotId, ...slot.games.map((game) => game.id)])));
    });
  } finally {
    await api.dispose();
  }
});
