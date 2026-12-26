import { expect, test, type APIRequestContext } from '@playwright/test';
import type { SportEventBracketResponse } from '@poolmaster/contract/sdk';
import { adminApiHeaders, expectOk } from './helpers/admin-api';
import { logOut, readAdminCredentials, type AdminCredentials } from './helpers/admin-session';
import { submitAndRead } from './helpers/browser-writes';
import { entrySlotRoute } from './helpers/entry-slots';
import { removeJourneyRun, type JourneyRun } from './helpers/journey-teardown';
import { loadedEvent, type LoadedEventName } from './helpers/loaded-world';
import { registerFreshUser } from './helpers/user-session';
import { newRunId, e2eName, e2eEmail, e2eUsername, e2eLeagueCode } from './helpers/test-marker';

/**
 * #721 — the bracket pool journey: the root admin finds the loaded WNBA playoffs released for
 * contests, their first round's teams known and every later round waiting on it (act 1: it is the
 * setting, not the thing under test); a new commissioner creates a Bracket contest on it with its
 * round points and opens it (act 2); and a new member joins by link, fills in the whole bracket,
 * changes a first-round pick so the later picks that depended on it are cleared, picks them again,
 * saves a tiebreaker and submits (act 3).
 *
 * The golden journey's shape and safety rules, for the same reasons (its header has them in full):
 * a serial file sharing module state between acts, run-unique names, assertions only about what
 * this run created, and teardown of every attempt in `afterAll`. The event is the loaded world's
 * (#3291, `helpers/loaded-world.ts`): this spec only adds its own league and contest to it, so it
 * runs in the first phase. It runs before merge only, never in the deploy gate.
 */

/** The WNBA playoffs as the committed set loads them. */
const WNBA_PLAYOFFS: LoadedEventName = { set: 'basketball-2026-wnba-playoffs/wnba', eventExternalId: 'wnba-playoffs-2026' };
/** A correct pick scores 1 in the first round, doubling each round after: 1, then 2, then 4. */
const SCORING = { pointsPerWin: '1', roundMultiplier: '2' };
const TIEBREAKER = 141;

/** A match of the loaded bracket: where it stands, the teams it starts with, and where its winner goes. */
type BracketMatch = {
  id: string;
  roundNumber: number;
  matchNumber: number;
  advancesTo: { matchId: string; sideNumber: number } | null;
  /** Its teams' field rows by side number; none for a match waiting on earlier rounds. */
  teams: Partial<Record<number, string>>;
};

type BracketJourneyState = {
  run: JourneyRun;
  eventId?: string;
  eventName?: string;
  /** The bracket's matches, first round first. */
  matches?: BracketMatch[];
  leagueId?: string;
  contestId?: string;
  joinUrl?: string;
  entryId?: string;
};

test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 20_000 });

let admin: AdminCredentials | undefined;
let journey: BracketJourneyState | undefined;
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

function requireJourney(): Required<BracketJourneyState> {
  if (!journey) {
    throw new Error('act 1 did not record this attempt; the later acts have nothing to consume');
  }
  return journey as Required<BracketJourneyState>;
}

test('act 1: the root admin finds the loaded WNBA playoffs released for contests, their first round\'s teams known', async ({ playwright }, testInfo) => {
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
      lastName: `Bracket Commissioner ${runId}`,
    },
    member: {
      username: e2eUsername('bm', runId),
      email: e2eEmail('bm', runId),
      firstName: 'E2E',
      lastName: `Bracket Member ${runId}`,
    },
    leagueName: e2eName('Bracket League', runId),
    leagueCode: e2eLeagueCode('B', runId),
    contestName: e2eName('Bracket Pool', runId),
    squadName: e2eName('Bracketeers', runId),
  };
  runs.push(run);
  journey = { run };
  console.log(`[bracket journey ${runId}] league=${run.leagueCode}`);

  const api = await playwright.request.newContext({ baseURL: testInfo.project.use.baseURL });
  try {
    const headers = await adminApiHeaders(api, credentials);
    if (!headers) {
      throw new Error('the root admin could not sign in to the API');
    }

    const event = await loadedEvent(api, headers, WNBA_PLAYOFFS);
    // Released as it loaded: a released event that has not started is scheduled.
    expect(event.status).toBe('SCHEDULED');
    if (event.name === null) throw new Error('the loaded WNBA playoffs have no name');
    journey.eventId = event.id;
    journey.eventName = event.name;
    const { matches } = await (await expectOk(api.get(`/api/v1/events/${event.id}/bracket`, { headers }), 'read the bracket')).json() as SportEventBracketResponse;
    journey.matches = matches
      .map((match) => ({
        id: match.id,
        roundNumber: match.roundNumber,
        matchNumber: match.matchNumber,
        advancesTo: match.advancesTo,
        teams: Object.fromEntries(match.sides.flatMap((side) => (side.sportEventParticipantId === null ? [] : [[side.sideNumber, side.sportEventParticipantId]]))),
      }))
      .sort((left, right) => left.roundNumber - right.roundNumber || left.matchNumber - right.matchNumber);
    // The first round's teams are known; every later round waits on it.
    const firstRound = journey.matches[0].roundNumber;
    expect(journey.matches.filter((match) => match.roundNumber === firstRound).every((match) => Object.keys(match.teams).length === 2)).toBe(true);
    expect(journey.matches.filter((match) => match.roundNumber !== firstRound).every((match) => Object.keys(match.teams).length === 0)).toBe(true);
  } finally {
    await api.dispose();
  }
});

test('act 2: a new commissioner creates a Bracket contest on the tournament with its round points, opens it, and hands out a join link', async ({ page }) => {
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

  await test.step('choose basketball, the tournament and the Bracket format, and give a correct pick 1 then 2 points', async () => {
    await page.goto(`/league/${run.leagueCode}/admin/contests/new`);
    await expect(page.getByTestId('create-contest-page')).toBeVisible();
    await page.getByTestId('contest-sport-BASKETBALL').click();
    const tournament = page.getByTestId(`contest-event-${state.eventId}`);
    await expect(tournament).toContainText(state.eventName);
    await tournament.click();
    await expect(tournament).toBeChecked();
    // The league's default setup fills the form once its setups arrive; the commissioner waits for
    // it, then picks Bracket, which starts from the league's default bracket setup (#2014).
    const startFrom = page.getByRole('radiogroup', { name: 'Start from' });
    await expect(startFrom.locator('[aria-checked="true"]')).toHaveCount(1);
    await page.getByTestId('contest-format-BRACKET').click();
    await expect(page.getByTestId('contest-format-BRACKET')).toBeChecked();
    await expect(page.getByTestId('contest-bracket-rules')).toBeVisible();
    await expect(startFrom.locator('[aria-checked="true"]')).toHaveCount(1);
    await page.getByTestId('contest-scoring-points-per-win').fill(SCORING.pointsPerWin);
    await page.getByTestId('contest-scoring-round-multiplier').fill(SCORING.roundMultiplier);
    await page.getByTestId('contest-name').fill(run.contestName);
  });

  await test.step('create the contest as a prediction contest with the bracket contest type', async () => {
    const created = await submitAndRead<{ contest: { id: string; contestFormat: string; contestType: string } }>(
      page,
      'create-contest-submit',
      'POST',
      `/api/v1/leagues/${state.leagueId}/contests`,
    );
    expect(created.contest.contestFormat).toBe('PREDICTION');
    expect(created.contest.contestType).toBe('BRACKET');
    state.contestId = created.contest.id;
    await expect(page.getByTestId('manage-contest-page')).toBeVisible();
    await expect(page.getByTestId('manage-contest-format')).toContainText('Bracket');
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

test('act 3: a new member joins, fills in the bracket, sees a changed pick clear the later picks that followed it, saves a tiebreaker and submits', async ({ page }) => {
  test.setTimeout(120_000);
  const state = requireJourney();
  const { run, matches } = state;
  const teamButton = (match: BracketMatch, rowId: string) => page.getByTestId(`bracket-game-${match.roundNumber}-${match.matchNumber}-team-${rowId}`);
  const matchById = (matchId: string) => {
    const match = matches.find((candidate) => candidate.id === matchId);
    if (!match) throw new Error(`the bracket has no match ${matchId}`);
    return match;
  };
  /** Each match's pick, filled first round first: side 1's team, whoever reaches it from the match before. */
  const picks = new Map<string, string>();
  const teamOnSide = (match: BracketMatch, sideNumber: number) =>
    match.teams[sideNumber] ?? [...picks].find(([matchId]) => {
      const feeder = matchById(matchId);
      return feeder.advancesTo?.matchId === match.id && feeder.advancesTo.sideNumber === sideNumber;
    })?.[1];
  const [opener] = matches;
  const firstOpen = matches.find((match) => Object.keys(match.teams).length === 0);
  if (!firstOpen) throw new Error('the bracket has no match waiting on an earlier round');
  const gamePicksPath = async () => `${await entrySlotRoute(page.request, state.contestId, state.entryId, state.eventId)}/game-picks`;

  /** Picks one team and waits for the saved bracket, which replaces the page's. */
  async function pick(match: BracketMatch, rowId: string) {
    await submitAndRead(page, `bracket-game-${match.roundNumber}-${match.matchNumber}-team-${rowId}`, 'PUT', await gamePicksPath());
    await expect(teamButton(match, rowId)).toHaveAttribute('aria-pressed', 'true');
    picks.set(match.id, rowId);
  }
  /** The matches the opener's winner goes on to, in order, while the pick there is that winner. */
  function pickedOnFrom(match: BracketMatch, rowId: string): BracketMatch[] {
    const next = match.advancesTo === null ? undefined : matchById(match.advancesTo.matchId);
    return next !== undefined && picks.get(next.id) === rowId ? [next, ...pickedOnFrom(next, rowId)] : [];
  }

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

  await test.step('create an entry and land on its empty bracket', async () => {
    await page.goto(`/league/${run.leagueCode}/contests/${state.contestId}`);
    const created = await submitAndRead<{ entry: { id: string } }>(
      page,
      'contest-board-create-entry',
      'POST',
      `/api/v1/contests/${state.contestId}/entries/me`,
    );
    state.entryId = created.entry.id;
    await expect(page.getByTestId('bracket-board')).toBeVisible();
    await expect(page.getByTestId('bracket-picked-count')).toHaveText(`0 of ${matches.length}`);
    await expect(page.getByTestId(`bracket-game-${firstOpen.roundNumber}-${firstOpen.matchNumber}-open-home`)).toBeVisible();
  });

  await test.step('pick side 1 in every first-round match, then, round by round, the team that reaches side 1 of each later match', async () => {
    for (const match of matches) {
      const [side1, side2] = [teamOnSide(match, 1), teamOnSide(match, 2)];
      if (side1 === undefined || side2 === undefined) throw new Error(`match ${match.roundNumber}-${match.matchNumber} has no two teams to pick from`);
      // A later match offers both teams its picked feeders send it.
      await expect(teamButton(match, side2)).toBeVisible();
      await pick(match, side1);
    }
    await expect(page.getByTestId('bracket-picked-count')).toHaveText(`${matches.length} of ${matches.length}`);
  });

  await test.step('switch the first match to its other team: the match it feeds offers that team, and each later pick of the first team is cleared', async () => {
    const [was, now] = [opener.teams[1], opener.teams[2]];
    if (was === undefined || now === undefined) throw new Error('the first match has no two teams');
    const cleared = pickedOnFrom(opener, was);
    expect(cleared.length).toBeGreaterThan(0);
    await pick(opener, now);
    const [next] = cleared;
    await expect(teamButton(next, was)).toHaveCount(0);
    await expect(teamButton(next, now)).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('bracket-picked-count')).toHaveText(`${matches.length - cleared.length} of ${matches.length}`);
    for (const match of cleared) await pick(match, now);
    await expect(page.getByTestId('bracket-picked-count')).toHaveText(`${matches.length} of ${matches.length}`);
  });

  await test.step(`type a tiebreaker of ${TIEBREAKER} total points and submit the bracket, which saves the tiebreaker first`, async () => {
    await expect(page.getByTestId('bracket-submit')).toBeDisabled();
    await page.getByTestId('bracket-tiebreaker-input').fill(String(TIEBREAKER));
    await expect(page.getByTestId('bracket-submit')).toBeEnabled();
    const picksPath = await gamePicksPath();
    const savedResponse = page.waitForResponse((response) => response.request().method() === 'PUT' && new URL(response.url()).pathname === picksPath);
    const submitted = await submitAndRead<{ status: string }>(page, 'bracket-submit', 'POST', `${picksPath}/submit`);
    expect(submitted.status).toBe('SUBMITTED');
    expect(await (await savedResponse).json()).toMatchObject({ tiebreakerValue: TIEBREAKER });
    // Submitting returns to the contest's page, which lists the entry as the member's, submitted.
    await expect(page.getByTestId(`contest-board-entry-${state.entryId}`)).toHaveAttribute('data-mine', 'true');
    await expect(page.getByTestId(`contest-board-entry-status-${state.entryId}`)).toHaveText('Submitted');
  });

  await test.step('the member logs out', async () => {
    await logOut(page);
  });
});
