import { expect, test, type Page } from '@playwright/test';
import type { CreateContestMenuResponse, LeagueContextResponse } from '@poolmaster/contract/sdk';
import { adminApiHeaders } from './helpers/admin-api';
import { readAdminCredentials } from './helpers/admin-session';
import { removeLeague, removeUser, type JourneyUser } from './helpers/journey-teardown';
import { readCsrfToken, submitAndRead } from './helpers/browser-writes';
import { registerFreshUser } from './helpers/user-session';
import { newRunId, e2eEmail, e2eLeagueCode, e2eName, e2eUsername } from './helpers/test-marker';

/**
 * #929 — the app on a phone's browser: a commissioner signs up, creates a league and starts a
 * contest at iPhone width, and no page along the way runs wider than the screen; the league home
 * and Create contest are also checked at 320px. A page wider than the screen makes Safari and
 * Chrome zoom the whole page out or scroll it sideways, which is what the signed-in header and
 * the create-contest sport picker did before. Form fields must be at least 16px, or iOS Safari
 * zooms in on every field the person taps.
 *
 * Chromium with a phone's viewport, touch and user agent stands in for both phone browsers: the
 * suite installs Chromium only, and page width is decided by the CSS, not the engine.
 */

/** An iPhone 13 / 14: the most common phone width in the US. */
const PHONE_WIDTH = 390;
/** An iPhone SE: the narrowest phone the app supports (ux-rules §3). */
const NARROWEST_PHONE_WIDTH = 320;

test.use({
  viewport: { width: PHONE_WIDTH, height: 844 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
  userAgent:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  actionTimeout: 20_000,
});

/** Each attempt's league and users, recorded as the test creates them, for teardown. */
const created: { leagueCode: string; users: JourneyUser[] }[] = [];

test.afterAll(async ({ playwright }, testInfo) => {
  if (created.length === 0) return;
  const api = await playwright.request.newContext({ baseURL: testInfo.project.use.baseURL });
  const log = (message: string) => console.log(`[teardown] ${message}`);
  try {
    const headers = await adminApiHeaders(api, readAdminCredentials());
    if (!headers) {
      console.error('[teardown] admin sign-in failed; the phone layout spec\'s leagues and users may remain');
      return;
    }
    for (const { leagueCode, users } of created) {
      // Teardown is not the thing under test: report what was left, never fail the test.
      await removeLeague(api, headers, leagueCode, log)
        .catch((error: unknown) => console.error(`[teardown] could not remove league ${leagueCode}:`, error));
      for (const user of users) {
        await removeUser(api, headers, user, log)
          .catch((error: unknown) => console.error(`[teardown] could not remove ${user.username}:`, error));
      }
    }
  } finally {
    await api.dispose();
  }
});

/** The page's layout width; on a phone the browser widens it to fit content wider than the screen. */
async function expectFitsPhone(page: Page, phoneWidth = PHONE_WIDTH) {
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width, `${page.url()} is ${width}px wide on a ${phoneWidth}px phone`).toBeLessThanOrEqual(phoneWidth);
}

/** The same check on the narrowest supported phone, then back to the test's own width. */
async function expectFitsNarrowestPhone(page: Page) {
  await page.setViewportSize({ width: NARROWEST_PHONE_WIDTH, height: 568 });
  await expectFitsPhone(page, NARROWEST_PHONE_WIDTH);
  await page.setViewportSize({ width: PHONE_WIDTH, height: 844 });
}

/** Every visible text field, select and text box: under 16px, iOS Safari zooms in when it is tapped. */
async function expectNoZoomingFields(page: Page) {
  const small = await page.evaluate(() =>
    [...document.querySelectorAll('input, select, textarea')]
      .filter((field) => !['checkbox', 'radio', 'hidden', 'file'].includes((field as HTMLInputElement).type))
      .filter((field) => field.getClientRects().length > 0)
      .filter((field) => Number.parseFloat(getComputedStyle(field).fontSize) < 16)
      .map((field) => field.getAttribute('data-testid') ?? (field.id || field.tagName)),
  );
  expect(small, `fields under 16px on ${page.url()}`).toEqual([]);
}

test('a commissioner signs up, creates a league and starts a contest on a phone without any page running wider than the screen', async ({ page }) => {
  test.setTimeout(120_000);
  const runId = newRunId();
  const commissioner: JourneyUser = {
    username: e2eUsername('ph', runId),
    email: e2eEmail('ph', runId),
    firstName: 'E2E',
    lastName: `Phone ${runId}`,
  };
  const leagueCode = e2eLeagueCode('H', runId);
  const leagueName = e2eName('Phone', runId);
  created.push({ leagueCode, users: [commissioner] });

  await test.step('the sign-in page fits the phone and its fields do not zoom', async () => {
    await page.goto('/');
    await page.getByTestId('auth-mode-register').click();
    await expectFitsPhone(page);
    await expectNoZoomingFields(page);
    await registerFreshUser(page, commissioner);
    await expect(page.getByTestId('authenticated-landing')).toBeVisible();
    await expectFitsPhone(page);
  });

  await test.step('creating a league fits the phone, and so does the league home with its header', async () => {
    await page.getByTestId('welcome-choice-start').click();
    await page.getByTestId('welcome-create-league').click();
    await expectNoZoomingFields(page);
    await page.getByTestId('create-league-code').fill(leagueCode);
    await page.getByTestId('create-league-name').fill(leagueName);
    await page.getByTestId('create-league-submit').click();
    await expect(page.getByTestId('league-home')).toBeVisible();
    await expect(page.getByTestId('league-selector-toggle')).toBeVisible();
    await expectFitsPhone(page);
    await expectFitsNarrowestPhone(page);
  });

  await test.step('the Championships page fits the phone: its 1st-to-10th finishes grid scrolls sideways inside its box, not the page', async () => {
    await page.goto(`/league/${leagueCode}/championships`);
    await expect(page.getByTestId('championship-standings')).toBeVisible();
    await expectFitsPhone(page);
    await expectFitsNarrowestPhone(page);
    await page.goto(`/league/${leagueCode}`);
    await expect(page.getByTestId('league-home')).toBeVisible();
  });

  await test.step('the Commissioner tools button stays on screen and opens the create-contest page, which fits the phone', async () => {
    await expect(page.getByTestId('league-menu-commissioner-tools')).toBeInViewport();
    await page.getByTestId('league-menu-commissioner-tools').click();
    await page.getByTestId('commissioner-tools-menu-contests').click();
    await page.getByTestId('manage-contests-create').click();
    await expect(page.getByTestId('create-contest-list-page')).toBeVisible();
    await expectFitsPhone(page);
    await expectFitsNarrowestPhone(page);
    await expectNoZoomingFields(page);
  });

  await test.step('an event tile with six or more contest types wraps its pictures under the name, so the event list still fits the phone', async () => {
    // The loaded NFL playoffs offer the most contest types of the browser suite's leagues.
    await page.goto(`/league/${leagueCode}/admin/contests/new?sport=football&league=nfl`);
    await expect(page.locator('li:nth-child(6) > a[data-testid^="create-contest-event-"]').first()).toBeVisible();
    await expectFitsPhone(page);
    await expectFitsNarrowestPhone(page);
  });

  await test.step('Create contest opens with "Your leagues" in view: the league it opens on is chosen in the picker\'s first group', async () => {
    const { league } = (await (await page.request.get(`/api/v1/leagues/code/${leagueCode}`)).json()) as LeagueContextResponse;
    const menu = (await (await page.request.get(`/api/v1/leagues/${league.id}/contest-management/menu`)).json()) as CreateContestMenuResponse;
    // The last sport's league, which its own sport's group lists far down the picker.
    const lastSport = menu.sports[menu.sports.length - 1];
    const favorite = lastSport.leagues[0];
    const saved = await page.request.put(`/api/v1/leagues/${league.id}/event-email-settings`, {
      headers: { 'x-csrf-token': await readCsrfToken(page) },
      data: { favoriteSportLeagueIds: [favorite.sportLeagueId], eventEmailDelivery: 'PER_EVENT' },
    });
    expect(saved.ok(), `PUT event email settings answered ${saved.status()}`).toBe(true);
    await page.goto(`/league/${leagueCode}/admin/contests/new`);
    const picker = page.getByTestId('create-contest-leagues-picker');
    await expect(picker).toBeInViewport({ ratio: 1 });
    const chosen = picker.locator('option:checked');
    await expect(chosen).toContainText(favorite.name);
    expect(await chosen.evaluate((option) => option.parentElement === option.closest('select')?.querySelector('optgroup'))).toBe(true);
    await expectFitsPhone(page);
  });
});

test('an invited member joins a league on a phone from the bar at the bottom of the screen, without scrolling down to the button under the icons', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const runId = newRunId();
  const [commissioner, member] = (['pc', 'pm'] as const).map((role): JourneyUser => ({
    username: e2eUsername(role, runId),
    email: e2eEmail(role, runId),
    firstName: 'E2E',
    lastName: `Phone ${runId}`,
  }));
  const leagueCode = e2eLeagueCode('J', runId);
  created.push({ leagueCode, users: [commissioner, member] });
  let joinUrl = '';

  await test.step('a commissioner creates a league and its join link', async () => {
    await page.goto('/');
    await page.getByTestId('auth-mode-register').click();
    await registerFreshUser(page, commissioner);
    await page.getByTestId('welcome-choice-start').click();
    await page.getByTestId('welcome-create-league').click();
    await page.getByTestId('create-league-code').fill(leagueCode);
    await page.getByTestId('create-league-name').fill(e2eName('Phone join', runId));
    const { league } = await submitAndRead<{ league: { id: string } }>(page, 'create-league-submit', 'POST', '/api/v1/leagues');
    await expect(page.getByTestId('league-home')).toBeVisible();
    await page.goto(`/league/${leagueCode}/admin/invites`);
    const { invitation } = await submitAndRead<{ invitation: { inviteCode: string } }>(page, 'league-create-join-url', 'POST', `/api/v1/leagues/${league.id}/invite-link`);
    const joinUrlField = page.getByTestId('league-join-url');
    await expect(joinUrlField).toHaveValue(new RegExp(`/invite/${invitation.inviteCode}$`));
    joinUrl = await joinUrlField.inputValue();
  });

  // The member's own browser: a new context takes this file's phone settings.
  const context = await browser.newContext();
  try {
    const phone = await context.newPage();
    await test.step('the member signs up from the link, and Join league is on screen before any scrolling', async () => {
      await phone.goto(joinUrl);
      await phone.getByTestId('invite-create-account').click();
      await registerFreshUser(phone, member);
      await expect(phone.getByTestId('join-league-team-form')).toBeVisible();
      await expect(phone.getByTestId('join-league-team-save')).not.toBeInViewport();
      await expect(phone.getByTestId('join-league-team-save-sticky')).toBeInViewport({ ratio: 1 });
      expect(await phone.evaluate(() => window.scrollY)).toBe(0);
    });

    await test.step('tapping it joins the league and opens its home', async () => {
      await phone.getByTestId('join-league-team-save-sticky').tap();
      await expect(phone.getByTestId('league-home')).toBeVisible();
    });
  } finally {
    await context.close();
  }
});

test('a page opened from the foot of a long page opens at the top, and Back returns to the foot of the first page', async ({ page }) => {
  const scrolledTo = () => page.evaluate(() => window.scrollY);
  // Plans is read first, so it opens at its full length the second time. A page that opens short
  // while it loads makes the browser drop the old scroll position by itself.
  await page.goto('/plans');
  await expect(page.getByTestId('public-plans-compare')).toBeVisible();
  await page.getByTestId('app-shell-footer-how-to-play').tap();
  // The contest types are read from the API and fill most of the page: its foot is not in place before them.
  await expect(page.locator('[data-testid^="how-to-play-format-"]').first()).toBeVisible();
  // The events coming up are a second read under them: a row arriving after the position is noted moves the foot down.
  await page.waitForLoadState('networkidle');
  const plansLink = page.getByTestId('app-shell-footer-plans');
  await plansLink.scrollIntoViewIfNeeded();
  const leftAt = await scrolledTo();
  expect(leftAt, 'the page is longer than the phone, so its footer is reached by scrolling').toBeGreaterThan(500);

  await plansLink.tap();
  await expect(page).toHaveURL(/\/plans$/);
  await expect.poll(scrolledTo).toBe(0);

  await page.goBack();
  await expect(page).toHaveURL(/\/how-to-play$/);
  await expect.poll(scrolledTo).toBe(leftAt);
});
