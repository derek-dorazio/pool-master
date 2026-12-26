import { expect, test, type APIRequestContext } from '@playwright/test';
import { adminApiHeaders } from './helpers/admin-api';
import { adminSignIn, logOut, readAdminCredentials, type AdminCredentials } from './helpers/admin-session';
import { submitAndRead } from './helpers/browser-writes';
import { removeJourneyRun, type JourneyRun } from './helpers/journey-teardown';
import { loadedEvent, type LoadedEventName } from './helpers/loaded-world';
import { generatePassword, registerFreshUser } from './helpers/user-session';
import { newRunId, e2eName, e2eEmail, e2eUsername, e2eLeagueCode } from './helpers/test-marker';
import { firstSquaresGameThroughApi } from './helpers/squares-games';

/**
 * #711 — the squares pool journey: the root admin finds the loaded NFL playoffs released for
 * contests and the Wild Card game the pool is played on (act 1: the setting, not the thing under
 * test); a new commissioner creates a Squares contest on that game and opens it (act 2); a new
 * member joins by link, enters, and claims a box, which the grid then shows under their name
 * (act 3); and the commissioner draws the numbers, which appear along the grid's edges (act 4).
 *
 * The golden journey's shape and safety rules, for the same reasons (its header has them in full):
 * a serial file sharing module state between acts, run-unique names, assertions only about what
 * this run created, and teardown of every attempt in `afterAll`. The event is the loaded world's
 * (#3291, `helpers/loaded-world.ts`): this spec only adds its own league and contest to it, so it
 * runs in the first phase. It runs before merge only, never in the deploy gate.
 */

/** The NFL playoffs as the committed set loads them; squares are played on a postseason game (#2476). */
const NFL_PLAYOFFS: LoadedEventName = { set: 'american-football-2026-nfl-playoffs/nfl', eventExternalId: 'nfl-playoffs-2025-season' };

type SquaresJourneyState = {
  run: JourneyRun;
  commissionerPassword?: string;
  eventId?: string;
  gameId?: string;
  /** The game's teams, as the picker bills them. */
  teams?: string;
  leagueId?: string;
  contestId?: string;
  joinUrl?: string;
  entryId?: string;
};

test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 20_000 });

let admin: AdminCredentials | undefined;
let journey: SquaresJourneyState | undefined;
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

function requireJourney(): Required<SquaresJourneyState> {
  if (!journey) {
    throw new Error('act 1 did not record this attempt; the later acts have nothing to consume');
  }
  return journey as Required<SquaresJourneyState>;
}

test('act 1: the root admin finds the loaded NFL playoffs released for contests, and the game the pool is played on', async ({ playwright }, testInfo) => {
  test.setTimeout(120_000);
  const credentials = readAdminCredentials();
  admin = credentials;

  const runId = newRunId();
  const run: JourneyRun = {
    runId,
    commissioner: {
      username: e2eUsername('sc', runId),
      email: e2eEmail('sc', runId),
      firstName: 'E2E',
      lastName: `Squares Commissioner ${runId}`,
    },
    member: {
      username: e2eUsername('sm', runId),
      email: e2eEmail('sm', runId),
      firstName: 'E2E',
      lastName: `Squares Member ${runId}`,
    },
    leagueName: e2eName('Squares Pool League', runId),
    leagueCode: e2eLeagueCode('S', runId),
    contestName: e2eName('Squares', runId),
    squadName: e2eName('Boxers', runId),
  };
  runs.push(run);
  journey = { run };
  console.log(`[squares journey ${runId}] league=${run.leagueCode}`);

  const api = await playwright.request.newContext({ baseURL: testInfo.project.use.baseURL });
  try {
    const headers = await adminApiHeaders(api, credentials);
    if (!headers) {
      throw new Error('the root admin could not sign in to the API');
    }
    const event = await loadedEvent(api, headers, NFL_PLAYOFFS);
    // Released as it loaded: a released event that has not started is scheduled.
    expect(event.status).toBe('SCHEDULED');
    journey.eventId = event.id;
    // The pool is on the first Game 1 the event offers squares on (#2050), which the picker starts on.
    const first = await firstSquaresGameThroughApi(api, headers, event.id);
    journey.gameId = first.gameId;
    journey.teams = first.teams;
  } finally {
    await api.dispose();
  }
});

test('act 2: a new commissioner creates a Squares contest on the game, opens it, and hands out a join link', async ({ page }) => {
  test.setTimeout(120_000);
  const state = requireJourney();
  const { run } = state;

  await test.step('a fresh commissioner registers and creates a league', async () => {
    await page.goto('/');
    await page.getByTestId('auth-mode-register').click();
    state.commissionerPassword = generatePassword();
    await registerFreshUser(page, run.commissioner, state.commissionerPassword);
    await page.getByTestId('welcome-choice-start').click();
    await page.getByTestId('welcome-create-league').click();
    await page.getByTestId('create-league-code').fill(run.leagueCode);
    await page.getByTestId('create-league-name').fill(run.leagueName);
    const created = await submitAndRead<{ league: { id: string } }>(page, 'create-league-submit', 'POST', '/api/v1/leagues');
    state.leagueId = created.league.id;
    await expect(page.getByTestId('league-home')).toBeVisible();
  });

  await test.step('choose American football, the event, the Squares format and its game', async () => {
    await page.goto(`/league/${run.leagueCode}/admin/contests/new`);
    await expect(page.getByTestId('create-contest-page')).toBeVisible();
    await page.getByTestId('contest-sport-FOOTBALL').click();
    // The event first: choosing one sets the format to its first, so the format follows it.
    const event = page.getByTestId(`contest-event-${state.eventId}`);
    await event.click();
    await expect(event).toBeChecked();
    await page.getByTestId('contest-format-SQUARES').click();
    await expect(page.getByTestId('contest-squares-game')).toHaveValue(state.gameId);
    await expect(page.getByTestId('contest-squares-game')).toContainText(state.teams);
    await page.getByTestId('contest-name').fill(run.contestName);
  });

  await test.step('create the squares contest on that game', async () => {
    const created = await submitAndRead<{ contest: { id: string; contestFormat: string; contestType: string } }>(
      page,
      'create-contest-submit',
      'POST',
      `/api/v1/leagues/${state.leagueId}/contests`,
    );
    expect(created.contest.contestFormat).toBe('SQUARES');
    expect(created.contest.contestType).toBe('SQUARES');
    state.contestId = created.contest.id;
    await expect(page.getByTestId('manage-contest-page')).toBeVisible();
  });

  await test.step('open the contest to the league', async () => {
    await page.getByTestId('contest-open-to-league').click();
    const opened = await submitAndRead<{ contest: { status: string } }>(
      page,
      'contest-open-confirm',
      'POST',
      `/api/v1/leagues/${state.leagueId}/contest-management/contests/${state.contestId}/open`,
    );
    expect(opened.contest.status).toBe('OPEN');
  });

  await test.step('generate the join URL', async () => {
    await page.goto(`/league/${run.leagueCode}/admin/invites`);
    const created = await submitAndRead<{ invitation: { inviteCode: string } }>(
      page,
      'league-create-join-url',
      'POST',
      `/api/v1/leagues/${state.leagueId}/invite-link`,
    );
    const joinUrl = page.getByTestId('league-join-url');
    await expect(joinUrl).toHaveValue(new RegExp(`/invite/${created.invitation.inviteCode}$`));
    state.joinUrl = await joinUrl.inputValue();
  });

  await test.step('the commissioner logs out', async () => {
    await logOut(page);
  });
});

test('act 3: a new member joins, enters, and claims a box, which the grid shows under their name', async ({ page }) => {
  test.setTimeout(120_000);
  const state = requireJourney();
  const { run } = state;

  await test.step('register through the join link and accept', async () => {
    await page.goto(state.joinUrl);
    await page.getByTestId('invite-create-account').click();
    await registerFreshUser(page, run.member);
    await expect(page.getByTestId('join-league-page')).toBeVisible();
    await page.getByTestId('join-league-team-name').fill(run.squadName);
    await page.getByTestId('join-league-team-icon-CAPTAIN_SMILE_OCEAN').click();
    await page.getByTestId('invite-accept').click();
    await expect(page.getByTestId('league-home')).toBeVisible();
  });

  await test.step('create an entry and stay on the contest page, its board empty', async () => {
    await page.goto(`/league/${run.leagueCode}/contests/${state.contestId}`);
    const created = await submitAndRead<{ entry: { id: string } }>(
      page,
      'contest-board-create-entry',
      'POST',
      `/api/v1/contests/${state.contestId}/entries/me`,
    );
    state.entryId = created.entry.id;
    // A squares contest has no entry page: the new entry's link brings the viewer back here.
    await expect(page).toHaveURL(new RegExp(`/league/${run.leagueCode}/contests/${state.contestId}\\?entry=${state.entryId}$`));
    await expect(page.getByTestId(`squares-entry-line-${state.entryId}-count`)).toHaveText('0 of 10 boxes');
  });

  await test.step('claim the box in row 3, column 5', async () => {
    const board = await submitAndRead<{ boxes: Array<{ rowIndex: number; columnIndex: number; contestEntryId: string }> }>(
      page,
      'squares-box-2-4',
      'PUT',
      `/api/v1/selections/${state.contestId}/squares/2/4`,
    );
    expect(board.boxes).toEqual([expect.objectContaining({ rowIndex: 2, columnIndex: 4, contestEntryId: state.entryId })]);
    // The box shows the entry's initials; its accessible name keeps the full name.
    await expect(page.getByTestId('squares-box-2-4')).toHaveAttribute('aria-label', new RegExp(run.squadName));
    await expect(page.getByTestId('squares-box-2-4')).toHaveAttribute('data-mine', 'true');
    await expect(page.getByTestId(`squares-entry-line-${state.entryId}-count`)).toHaveText('1 of 10 boxes');
  });

  await test.step('the member logs out', async () => {
    await logOut(page);
  });
});

test('act 4: the commissioner draws the numbers, and the digits appear along the grid with the box still the member\'s', async ({ page }) => {
  test.setTimeout(120_000);
  const state = requireJourney();
  const { run } = state;

  await adminSignIn(page, { identifier: run.commissioner.username, password: state.commissionerPassword });
  // Before kickoff the contest's page lists its entries under the grid, where the commissioner draws.
  await page.goto(`/league/${run.leagueCode}/contests/${state.contestId}`);
  await expect(page.getByTestId('squares-board')).toBeVisible();
  await expect(page.getByTestId('squares-row-digit-0')).toHaveText('?');

  await page.getByTestId('squares-draw').click();
  const drawn = await submitAndRead<{ digits: { rowDigits: number[]; columnDigits: number[] } | null }>(
    page,
    'squares-draw-confirm',
    'POST',
    `/api/v1/selections/${state.contestId}/squares/draw`,
  );
  expect([...(drawn.digits?.rowDigits ?? [])].sort((left, right) => left - right)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  for (const [index, digit] of (drawn.digits?.rowDigits ?? []).entries()) {
    await expect(page.getByTestId(`squares-row-digit-${index}`)).toHaveText(String(digit));
  }
  await expect(page.getByTestId('squares-column-digit-0')).toHaveText(String(drawn.digits?.columnDigits[0]));
  await expect(page.getByTestId('squares-box-2-4-peek')).toHaveAttribute('aria-label', new RegExp(run.squadName));
  await expect(page.getByTestId('squares-draw')).toHaveCount(0);

  await logOut(page);
});
