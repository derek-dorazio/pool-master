import { expect, test, type APIRequestContext } from '@playwright/test';
import { adminApiHeaders, attempt, type Log } from './helpers/admin-api';
import { readAdminCredentials, type AdminCredentials } from './helpers/admin-session';
import { submitAndRead } from './helpers/browser-writes';
import { removeLeague, removeUser, type JourneyUser } from './helpers/journey-teardown';
import { registerFreshUser } from './helpers/user-session';
import { newRunId, e2eName, e2eEmail, e2eUsername, e2eLeagueCode } from './helpers/test-marker';

/**
 * #2705 — the first run of someone who arrives with no invite link, against the real API:
 * Welcome asks whether they are joining or starting a league; they start one, and its Home shows
 * the commissioner's setup guide. Pasting two emails on Invites ticks the invite step, Looks good
 * on League settings ticks the settings step, and Hide guide takes it away for good.
 *
 * Outside the deploy gate, so it runs pre-merge against the local stack only and never writes to QA. Every name
 * carries a per-attempt run id, and `afterAll` removes each attempt's league and user through the
 * API whatever the outcome.
 */

test.use({ actionTimeout: 20_000 });

type FirstRunGuideRun = { runId: string; commissioner: JourneyUser; leagueName: string; leagueCode: string };

let admin: AdminCredentials | undefined;
const runs: FirstRunGuideRun[] = [];

test.afterAll(async ({ playwright }, testInfo) => {
  if (!admin || runs.length === 0) {
    return;
  }
  let api: APIRequestContext | undefined;
  try {
    api = await playwright.request.newContext({ baseURL: testInfo.project.use.baseURL });
    for (const run of runs) {
      const log: Log = (message) => console.log(`[teardown ${run.runId}] ${message}`);
      const headers = await adminApiHeaders(api, admin);
      if (!headers) {
        log(`admin login failed; nothing removed: league ${run.leagueCode}, user ${run.commissioner.username}`);
        continue;
      }
      await attempt(log, `league ${run.leagueCode}`, () => removeLeague(api as APIRequestContext, headers, run.leagueCode, log));
      await attempt(log, `user ${run.commissioner.username}`, () => removeUser(api as APIRequestContext, headers, run.commissioner, log));
    }
  } catch (error) {
    console.error('[teardown] could not start; every attempt of this worker may remain:', error);
  } finally {
    await api?.dispose();
  }
});

test('a newcomer with no link starts a league from Welcome, and its setup guide ticks off inviting by a pasted list and confirming settings, then hides for good', async ({ page }) => {
  test.setTimeout(120_000);
  admin = readAdminCredentials();

  const runId = newRunId();
  const run: FirstRunGuideRun = {
    runId,
    commissioner: {
      username: e2eUsername('fg', runId),
      // RFC 2606 reserves .invalid, so nothing sent to these can reach a real mailbox.
      email: e2eEmail('fg', runId),
      firstName: 'E2E',
      lastName: `Starter ${runId}`,
    },
    leagueName: e2eName('First Run League', runId),
    leagueCode: e2eLeagueCode('F', runId),
  };
  runs.push(run);
  let leagueId = '';

  await test.step('Welcome asks join or start; Join points to the emailed link, Start creates the league', async () => {
    await page.goto('/');
    await page.getByTestId('auth-mode-register').click();
    await registerFreshUser(page, run.commissioner);
    await expect(page.getByTestId('welcome-first-run')).toBeVisible();

    await page.getByTestId('welcome-join-league').click();
    await expect(page.getByTestId('join-league-email-hint')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('join-league-modal')).toBeHidden();

    await page.getByTestId('welcome-create-league').click();
    await page.getByTestId('create-league-code').fill(run.leagueCode);
    await page.getByTestId('create-league-name').fill(run.leagueName);
    const created = await submitAndRead<{ league: { id: string } }>(page, 'create-league-submit', 'POST', '/api/v1/leagues');
    leagueId = created.league.id;
    await expect(page.getByTestId('league-setup-guide')).toBeVisible();
    await expect(page.getByTestId('league-setup-step-INVITE_MEMBERS-go')).toBeVisible();
  });

  await test.step('pasting two emails on Invites sends both in one request and ticks the invite step', async () => {
    await page.getByTestId('league-setup-step-INVITE_MEMBERS-go').click();
    await page.getByTestId('league-waiting-invites-create').click();
    await page.getByTestId('league-invite-emails').fill(`${e2eEmail('fg1', runId)}\n${e2eEmail('fg2', runId)}`);
    const sent = await submitAndRead<{ sent: unknown[] }>(page, 'league-invite-save', 'POST', `/api/v1/leagues/${leagueId}/invitations`);
    expect(sent.sent).toHaveLength(2);

    await page.goto(`/league/${run.leagueCode}`);
    await expect(page.getByTestId('league-setup-step-INVITE_MEMBERS')).toContainText('Invitations sent');
  });

  await test.step('ticking a sport league on Favorite sports ticks the favorites step', async () => {
    await page.getByTestId('league-setup-step-CHOOSE_FAVORITES-go').click();
    await page.getByRole('group', { name: 'Sport leagues' }).getByRole('checkbox').first().check();
    await submitAndRead(page, 'edit-event-emails-save', 'PUT', `/api/v1/leagues/${leagueId}/event-email-settings`);

    await page.goto(`/league/${run.leagueCode}`);
    await expect(page.getByTestId('league-setup-step-CHOOSE_FAVORITES')).toContainText('Favorites chosen');
  });

  await test.step('turning cups off and on again on Championship settings ticks the championships step', async () => {
    const save = () => submitAndRead(page, 'edit-championships-save', 'PUT', `/api/v1/leagues/${leagueId}/championship-settings`);
    await page.getByTestId('league-setup-step-CHOOSE_CHAMPIONSHIPS-go').click();
    await expect(page.getByTestId('edit-championships-cupsSwitch-ON')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('edit-championships-cupsSwitch-OFF').click();
    await save();
    // Opened from the guide, the page comes back to it.
    await expect(page.getByTestId('league-setup-step-CHOOSE_CHAMPIONSHIPS-done')).toBeVisible();
    await page.goto(`/league/${run.leagueCode}/admin`);
    await page.getByTestId('commissioner-tools-settings-championships').click();
    await expect(page.getByTestId('edit-championships-cupsSwitch-OFF')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('edit-championships-cupsSwitch-ON').click();
    await save();

    await page.goto(`/league/${run.leagueCode}`);
    await expect(page.getByTestId('league-setup-step-CHOOSE_CHAMPIONSHIPS-done')).toBeVisible();
  });

  await test.step('Looks good on League settings ticks the settings step', async () => {
    await page.getByTestId('league-setup-step-REVIEW_SETTINGS-go').click();
    await submitAndRead(page, 'league-settings-looks-good', 'POST', `/api/v1/leagues/${leagueId}/setup-guide/settings-confirmed`);
    await expect(page.getByTestId('league-settings-setup-step')).toBeHidden();

    await page.goto(`/league/${run.leagueCode}`);
    await expect(page.getByTestId('league-setup-step-REVIEW_SETTINGS-done')).toBeVisible();
  });

  await test.step('Hide guide takes it away, and it stays away on the next visit', async () => {
    await page.getByTestId('league-setup-guide-hide').click();
    await submitAndRead(page, 'league-setup-guide-hide-confirm', 'POST', `/api/v1/leagues/${leagueId}/setup-guide/dismiss`);
    await expect(page.getByTestId('league-setup-guide')).toBeHidden();

    await page.reload();
    await expect(page.getByTestId('league-home-identity')).toBeVisible();
    await expect(page.getByTestId('league-setup-guide')).toBeHidden();
  });
});
