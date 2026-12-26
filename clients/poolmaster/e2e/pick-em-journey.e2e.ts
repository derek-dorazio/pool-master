import { expect, test, type APIRequestContext } from '@playwright/test';
import type { SportEventBracketResponse } from '@poolmaster/contract/sdk';
import { adminApiHeaders, expectOk } from './helpers/admin-api';
import { logOut, readAdminCredentials, type AdminCredentials } from './helpers/admin-session';
import { submitAndRead } from './helpers/browser-writes';
import { entrySlotRoute } from './helpers/entry-slots';
import { removeJourneyRun, type JourneyRun } from './helpers/journey-teardown';
import { loadedEvent, loadedFieldOf, type LoadedEventName } from './helpers/loaded-world';
import { registerFreshUser } from './helpers/user-session';
import { newRunId, e2eName, e2eEmail, e2eUsername, e2eLeagueCode } from './helpers/test-marker';

/**
 * #718 — the pick'em pool journey: the root admin finds two loaded Premier League matchweeks
 * released for contests (act 1: it is the setting, not the thing under test); a new commissioner
 * creates a Pick'em contest on the first week, which its one-week setup covers alone (#2014), and
 * opens it (act 2); and a new member joins by link, picks every game of week 1, saves the tiebreaker
 * on it, submits the week, and finds the entry on the contest page (act 3).
 *
 * The golden journey's shape and safety rules, for the same reasons (its header has them in full):
 * a serial file sharing module state between acts, run-unique names, assertions only about what
 * this run created, and teardown of every attempt in `afterAll`. The weeks are the loaded world's
 * (#3291, `helpers/loaded-world.ts`): this spec only adds its own league and contest to them, so it
 * runs in the first phase. It runs before merge only, never in the deploy gate.
 */

/** The set's first two matchweeks, as the committed set loads them: the contest is on the first. */
const WEEKS: readonly LoadedEventName[] = [
  { set: 'soccer-2026-premier-league-weeks/epl', eventExternalId: 'premier-league-2025-26-matchweek-20' },
  { set: 'soccer-2026-premier-league-weeks/epl', eventExternalId: 'premier-league-2025-26-matchweek-21' },
];
const TIEBREAKER = 3;

type PickEmJourneyState = {
  run: JourneyRun;
  eventIds?: string[];
  /** Week 1's number in its league, which the create page names it by. */
  week1Number?: number;
  /** Week 1's games in match order, each by its round, match and its side 1's field row: the team the member picks. */
  week1Picks?: Array<{ roundNumber: number; matchNumber: number; sportEventParticipantId: string }>;
  leagueId?: string;
  contestId?: string;
  joinUrl?: string;
  entryId?: string;
};

test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 20_000 });

let admin: AdminCredentials | undefined;
let journey: PickEmJourneyState | undefined;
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

function requireJourney(): Required<PickEmJourneyState> {
  if (!journey) {
    throw new Error('act 1 did not record this attempt; the later acts have nothing to consume');
  }
  return journey as Required<PickEmJourneyState>;
}

test('act 1: the root admin finds two loaded Premier League matchweeks released for contests', async ({ playwright }, testInfo) => {
  test.setTimeout(120_000);
  const credentials = readAdminCredentials();
  admin = credentials;

  const runId = newRunId();
  const run: JourneyRun = {
    runId,
    commissioner: {
      username: e2eUsername('pc', runId),
      email: e2eEmail('pc', runId),
      firstName: 'E2E',
      lastName: `Pickem Commissioner ${runId}`,
    },
    member: {
      username: e2eUsername('pm', runId),
      email: e2eEmail('pm', runId),
      firstName: 'E2E',
      lastName: `Pickem Member ${runId}`,
    },
    leagueName: e2eName('Pickem League', runId),
    leagueCode: e2eLeagueCode('P', runId),
    contestName: e2eName('Pickem Pool', runId),
    squadName: e2eName('Pickers', runId),
  };
  runs.push(run);
  journey = { run };
  console.log(`[pick'em journey ${runId}] league=${run.leagueCode}`);

  const api = await playwright.request.newContext({ baseURL: testInfo.project.use.baseURL });
  try {
    const headers = await adminApiHeaders(api, credentials);
    if (!headers) {
      throw new Error('the root admin could not sign in to the API');
    }

    const eventIds: string[] = [];
    for (const week of WEEKS) {
      const event = await loadedEvent(api, headers, week);
      // Released as it loaded: a released week that has not started is scheduled.
      expect(event.status).toBe('SCHEDULED');
      eventIds.push(event.id);
    }
    journey.eventIds = eventIds;
    const week1 = await loadedEvent(api, headers, WEEKS[0]);
    if (week1.weekNumber === null) throw new Error('the first matchweek has no week number');
    journey.week1Number = week1.weekNumber;
    const { matches } = await (await expectOk(api.get(`/api/v1/events/${week1.id}/bracket`, { headers }), 'read week 1\'s games')).json() as SportEventBracketResponse;
    // Every game the set's field states for the week is one to pick.
    expect(matches).toHaveLength((loadedFieldOf(WEEKS[0]).games ?? []).length);
    journey.week1Picks = matches.map((match) => {
      const sportEventParticipantId = match.sides.find((side) => side.sideNumber === 1)?.sportEventParticipantId;
      if (sportEventParticipantId === undefined || sportEventParticipantId === null) throw new Error(`week 1's match ${match.matchNumber} has no team on side 1`);
      return { roundNumber: match.roundNumber, matchNumber: match.matchNumber, sportEventParticipantId };
    }).sort((left, right) => left.matchNumber - right.matchNumber);
  } finally {
    await api.dispose();
  }
});

test('act 2: a new commissioner creates a Pick\'em contest on week 1, opens it, and hands out a join link', async ({ page }) => {
  test.setTimeout(120_000);
  const state = requireJourney();
  const { run } = state;
  const [week1Id] = state.eventIds;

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

  await test.step('choose soccer, week 1 and the Pick\'em format, straight up', async () => {
    await page.goto(`/league/${run.leagueCode}/admin/contests/new`);
    await expect(page.getByTestId('create-contest-page')).toBeVisible();
    await page.getByTestId('contest-sport-SOCCER').click();
    const week1 = page.getByTestId(`contest-event-${week1Id}`);
    await expect(week1).toContainText(`Week ${state.week1Number}`);
    await week1.click();
    await expect(week1).toBeChecked();
    await page.getByTestId('contest-format-PICK_EM').click();
    await expect(page.getByTestId('contest-pick-em-mode-STRAIGHT_UP')).toBeChecked();
    await page.getByTestId('contest-name').fill(run.contestName);
  });

  await test.step('create the contest as a prediction contest with the pick\'em contest type', async () => {
    const created = await submitAndRead<{ contest: { id: string; contestFormat: string; contestType: string } }>(
      page,
      'create-contest-submit',
      'POST',
      `/api/v1/leagues/${state.leagueId}/contests`,
    );
    expect(created.contest.contestFormat).toBe('PREDICTION');
    expect(created.contest.contestType).toBe('PICK_EM');
    state.contestId = created.contest.id;
    await expect(page.getByTestId('manage-contest-page')).toBeVisible();
    await expect(page.getByTestId('manage-contest-format')).toContainText('Pick’em');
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

test('act 3: a new member joins, picks every game of week 1, saves the tiebreaker on it, submits the week and finds the entry on the contest page', async ({ page }) => {
  test.setTimeout(120_000);
  const state = requireJourney();
  const { run, week1Picks } = state;
  const [week1Id] = state.eventIds;
  const gamePicksPath = async () => `${await entrySlotRoute(page.request, state.contestId, state.entryId, week1Id)}/game-picks`;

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

  await test.step('create an entry and land on week 1, not yet submitted', async () => {
    await page.goto(`/league/${run.leagueCode}/contests/${state.contestId}`);
    const created = await submitAndRead<{ entry: { id: string } }>(
      page,
      'contest-board-create-entry',
      'POST',
      `/api/v1/contests/${state.contestId}/entries/me`,
    );
    state.entryId = created.entry.id;
    await expect(page.getByTestId('pick-em-entry-page')).toBeVisible();
    await expect(page.getByTestId('pick-em-picked-count')).toHaveText(`0 of ${week1Picks.length}`);
    await expect(page.getByTestId('contest-entry-status-line')).toContainText('Not submitted · submit by');
  });

  await test.step('pick a team in every game of the week', async () => {
    for (const [index, pick] of week1Picks.entries()) {
      const teamTestId = `pick-em-game-${pick.roundNumber}-${pick.matchNumber}-team-${pick.sportEventParticipantId}`;
      await submitAndRead(page, teamTestId, 'PUT', await gamePicksPath());
      await expect(page.getByTestId(teamTestId)).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('pick-em-picked-count')).toHaveText(`${index + 1} of ${week1Picks.length}`);
    }
  });

  await test.step(`type a tiebreaker of ${TIEBREAKER} total points and submit the week, which saves the tiebreaker first`, async () => {
    await expect(page.getByTestId('pick-em-submit')).toBeDisabled();
    await page.getByTestId('pick-em-tiebreaker-input').fill(String(TIEBREAKER));
    await expect(page.getByTestId('pick-em-submit')).toBeEnabled();
    const picksPath = await gamePicksPath();
    const savedResponse = page.waitForResponse((response) => response.request().method() === 'PUT' && new URL(response.url()).pathname === picksPath);
    const submitted = await submitAndRead<{ status: string }>(page, 'pick-em-submit', 'POST', `${picksPath}/submit`);
    expect(submitted.status).toBe('SUBMITTED');
    expect(await (await savedResponse).json()).toMatchObject({ tiebreakerValue: TIEBREAKER });
  });

  await test.step('submitting returns to the contest page, which lists the entry as the member\'s before the first kickoff', async () => {
    await expect(page.getByTestId(`contest-board-entry-${state.entryId}`)).toHaveAttribute('data-mine', 'true');
    await expect(page.getByTestId(`contest-board-entry-status-${state.entryId}`)).toHaveText('Submitted');
    await expect(page.getByTestId('contest-leaderboard')).toHaveCount(0);
  });

  await test.step('the member logs out', async () => {
    await logOut(page);
  });
});
