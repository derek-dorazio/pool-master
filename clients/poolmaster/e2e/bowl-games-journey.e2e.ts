import { expect, test, type APIRequestContext } from '@playwright/test';
import { adminApiHeaders } from './helpers/admin-api';
import { readAdminCredentials, type AdminCredentials } from './helpers/admin-session';
import { submitAndRead } from './helpers/browser-writes';
import { removeJourneyRun, type JourneyRun } from './helpers/journey-teardown';
import { loadedEvent, type LoadedEventName } from './helpers/loaded-world';
import { registerFreshUser } from './helpers/user-session';
import { newRunId, e2eName, e2eEmail, e2eUsername, e2eLeagueCode } from './helpers/test-marker';
import { firstSquaresGameThroughApi } from './helpers/squares-games';

/**
 * #2154 — the bowl games journey: the root admin finds the loaded 2025-26 bowl games of NCAA men's
 * football, one event on the league's BOWLS slot, released for contests with no seeds, tiers or
 * prices, since no tiered or budget setup covers the bowls (act 1: the setting, not the thing under
 * test); and a new commissioner creates a Pick'em contest on the bowls from the bowls' straight-up
 * preset, then a Squares contest on the first bowl game (act 2).
 *
 * The golden journey's shape and safety rules, for the same reasons (its header has them in full):
 * a serial file sharing module state between acts, run-unique names, assertions only about what
 * this run created, and teardown of every attempt in `afterAll`. The event is the loaded world's
 * (#3291, `helpers/loaded-world.ts`): this spec only adds its own league and contests to it, so it
 * runs in the first phase. It runs before merge only, never in the deploy gate.
 */

/** The 2025-26 bowl games, one event on the league's BOWLS slot, as the committed set loads them. */
const BOWL_GAMES: LoadedEventName = { set: 'american-football-2025-ncaa-bowls/ncaamf', eventExternalId: 'ncaaf-bowl-games-2025-26' };

type BowlJourneyState = {
  run: JourneyRun;
  eventId?: string;
  eventName?: string;
  /** The first bowl game, which the squares picker starts on, and its teams as the picker bills them. */
  gameId?: string;
  teams?: string;
  leagueId?: string;
};

test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 20_000 });

let admin: AdminCredentials | undefined;
let journey: BowlJourneyState | undefined;
const runs: JourneyRun[] = [];

test.afterAll(async ({ playwright }, testInfo) => {
  if (!admin || runs.length === 0) {
    return;
  }
  let api: APIRequestContext | undefined;
  try {
    api = await playwright.request.newContext({ baseURL: testInfo.project.use.baseURL });
    for (const run of runs) {
      try {
        await removeJourneyRun(api, admin, run);
      } catch (error) {
        console.error(`[teardown ${run.runId}] aborted, run data may remain:`, error);
      }
    }
  } catch (error) {
    console.error('[teardown] could not start; every attempt of this worker may remain:', error);
  } finally {
    await api?.dispose();
  }
});

function requireJourney(): Required<BowlJourneyState> {
  if (!journey) {
    throw new Error('act 1 did not record this attempt; the later acts have nothing to consume');
  }
  return journey as Required<BowlJourneyState>;
}

test('act 1: the root admin finds the loaded bowl games released for contests, with no seeds, tiers or prices', async ({ playwright }, testInfo) => {
  test.setTimeout(120_000);
  const credentials = readAdminCredentials();
  admin = credentials;

  const runId = newRunId();
  const run: JourneyRun = {
    runId,
    commissioner: {
      username: e2eUsername('bc', runId),
      email: e2eEmail('bc', runId),
      firstName: 'E2E',
      lastName: `Bowl Commissioner ${runId}`,
    },
    member: {
      username: e2eUsername('bm', runId),
      email: e2eEmail('bm', runId),
      firstName: 'E2E',
      lastName: `Bowl Member ${runId}`,
    },
    leagueName: e2eName('Bowl League', runId),
    leagueCode: e2eLeagueCode('B', runId),
    contestName: e2eName('Bowl Pickem', runId),
    squadName: e2eName('Bowlers', runId),
  };
  runs.push(run);
  journey = { run };
  console.log(`[bowl games journey ${runId}] league=${run.leagueCode}`);

  const api = await playwright.request.newContext({ baseURL: testInfo.project.use.baseURL });
  try {
    const headers = await adminApiHeaders(api, credentials);
    if (!headers) {
      throw new Error('the root admin could not sign in to the API');
    }
    const event = await loadedEvent(api, headers, BOWL_GAMES);
    // Released as it loaded, though no tiered or budget setup covers the bowls, so it has no tiers or prices.
    expect(event.status).toBe('SCHEDULED');
    journey.eventId = event.id;
    if (event.name === null) throw new Error('the loaded bowl games have no name');
    journey.eventName = event.name;
    const first = await firstSquaresGameThroughApi(api, headers, event.id);
    journey.gameId = first.gameId;
    journey.teams = first.teams;
  } finally {
    await api.dispose();
  }
});

test('act 2: a new commissioner creates a bowls Pick\'em from the straight-up preset, then Squares on one bowl game', async ({ page }) => {
  test.setTimeout(120_000);
  const state = requireJourney();
  const { run } = state;

  await test.step('a fresh commissioner registers and creates a league', async () => {
    await page.goto('/');
    await page.getByTestId('auth-mode-register').click();
    await registerFreshUser(page, run.commissioner);
    await page.getByTestId('welcome-choice-start').click();
    await page.getByTestId('welcome-create-league').click();
    await page.getByTestId('create-league-code').fill(run.leagueCode);
    await page.getByTestId('create-league-name').fill(run.leagueName);
    const created = await submitAndRead<{ league: { id: string } }>(page, 'create-league-submit', 'POST', '/api/v1/leagues');
    state.leagueId = created.league.id;
    await expect(page.getByTestId('league-home')).toBeVisible();
  });

  await test.step('choose American football, the bowls and the Pick\'em format, straight up, and create it', async () => {
    await page.goto(`/league/${run.leagueCode}/admin/contests/new`);
    await expect(page.getByTestId('create-contest-page')).toBeVisible();
    await page.getByTestId('contest-sport-FOOTBALL').click();
    const bowls = page.getByTestId(`contest-event-${state.eventId}`);
    await expect(bowls).toContainText(state.eventName);
    await bowls.click();
    await expect(bowls).toBeChecked();
    await page.getByTestId('contest-format-PICK_EM').click();
    await expect(page.getByTestId('contest-pick-em-mode-STRAIGHT_UP')).toBeChecked();
    await page.getByTestId('contest-name').fill(run.contestName);
    const created = await submitAndRead<{ contest: { contestFormat: string; contestType: string } }>(
      page,
      'create-contest-submit',
      'POST',
      `/api/v1/leagues/${state.leagueId}/contests`,
    );
    expect([created.contest.contestFormat, created.contest.contestType]).toEqual(['PREDICTION', 'PICK_EM']);
    await expect(page.getByTestId('manage-contest-page')).toBeVisible();
  });

  await test.step('choose the bowls, the Squares format and the first bowl game, and create it', async () => {
    await page.goto(`/league/${run.leagueCode}/admin/contests/new`);
    await expect(page.getByTestId('create-contest-page')).toBeVisible();
    await page.getByTestId('contest-sport-FOOTBALL').click();
    // The event first: choosing one sets the format to its first, so the format follows it.
    const bowls = page.getByTestId(`contest-event-${state.eventId}`);
    await bowls.click();
    await expect(bowls).toBeChecked();
    await page.getByTestId('contest-format-SQUARES').click();
    const game = page.getByTestId('contest-squares-game');
    await game.selectOption(state.gameId);
    await expect(game).toHaveValue(state.gameId);
    await expect(game).toContainText(state.teams);
    await page.getByTestId('contest-name').fill(e2eName('Bowl Squares', run.runId));
    const created = await submitAndRead<{ contest: { contestFormat: string; contestType: string } }>(
      page,
      'create-contest-submit',
      'POST',
      `/api/v1/leagues/${state.leagueId}/contests`,
    );
    expect([created.contest.contestFormat, created.contest.contestType]).toEqual(['SQUARES', 'SQUARES']);
    await expect(page.getByTestId('manage-contest-page')).toBeVisible();
  });
});
