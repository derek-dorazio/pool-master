import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { ContestType } from '@poolmaster/contract';
import type { ContestConfigTemplateDto } from '@poolmaster/contract/sdk';
import { adminApiHeaders, attempt, type AuthHeaders, type Log } from './helpers/admin-api';
import { logOut, readAdminCredentials, type AdminCredentials } from './helpers/admin-session';
import { isCall, submitAndRead, WRITE_TIMEOUT_MS } from './helpers/browser-writes';
import {
  FIELD_SIZE,
  buildGameEvent,
  eventDefinitionOf,
  servedTemplates,
  signedCalls,
  templateFor,
  NotOneGameError,
  widestSportLeagues,
  type Call,
  type WorldEvent,
} from './helpers/contest-type-world';
import { removeLeague, removeTestSlot, removeUser } from './helpers/journey-teardown';
import { openHealthyScreen } from './helpers/screen-actions';
import { e2eEmail, e2eLeagueCode, e2eName, e2eUsername, newRunId } from './helpers/test-marker';
import { registerFreshUser, type FreshUser } from './helpers/user-session';

/**
 * Move A (item 4 of the approved notes on #2744) — every contest type the API serves is set up through the screens a commissioner uses:
 * Create contest (the event, the format, a name; the format's own rules left as the template
 * gives them), then Open. A member then joins by the league's link and enters each one through
 * its own screen: picks and submits, joins the draw, or claims a box.
 *
 * The rows come from the contract, not a hand list: the contest types `ContestDto` declares, each
 * set up on the sport league offering the most of them, as the screens-match-API spec chooses.
 * A type the API serves no template for on this stack (the Clutch Card, offered only by a league
 * with a player-stats feed, #2030) is named in the run's annotations, never passed silently.
 *
 * The events are the setting, not the thing under test, so the root admin releases them through
 * the API: one game between two test teams per slot the rows' templates play
 * (`rules/testing-rules.md` §6 *Browser E2E Tests*, data strategy). Serial acts share module state;
 * every name carries the run id, assertions are about this run's rows only, and `afterAll` removes
 * whatever the run made. Not tagged `@smoke`: it writes data only the local stack should see.
 */

const CONTEST_TYPES = Object.values(ContestType);
const KICKOFF = '2099-02-20T01:00:00.000Z';

/**
 * The rules fields that count members of the field per entry. A template's counts suit a full
 * field, and this world's games have two teams, so a commissioner sizes each down to the field, as
 * `createContestOn` does through the API; the screen refuses a count larger than the field. A new
 * count field is added here, or its row fails at a disabled Create contest.
 */
const FIELD_COUNT_INPUTS = [
  'contest-tiered-counted-scores',
  'contest-budget-roster-size',
  'contest-budget-counted-scores',
  'contest-draw-picks-per-entry',
  'contest-draw-counted-scores',
] as const;

type Row = { contestType: string; template: ContestConfigTemplateDto; event: WorldEvent; contestName: string; contestId?: string };

type SetupWorld = {
  runId: string;
  sport: string;
  rows: Row[];
  commissioner: FreshUser;
  member: FreshUser;
  leagueCode: string;
  leagueName: string;
  leagueId?: string;
  joinUrl?: string;
};

test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 20_000 });

let admin: AdminCredentials | undefined;
let world: SetupWorld | undefined;
const created: { runId?: string; sportLeagueId?: string; slots: Array<{ id: string; label: string; sportLeagueId: string }>; users: Array<{ username: string; email: string }> } = {
  slots: [],
  users: [],
};

test.afterAll(async ({ playwright }, testInfo) => {
  if (!admin || !created.runId) return;
  const runId = created.runId;
  const log: Log = (message) => console.log(`[teardown ${runId}] ${message}`);
  const api = await playwright.request.newContext({ baseURL: testInfo.project.use.baseURL });
  try {
    const headers = await adminApiHeaders(api, admin);
    if (!headers) {
      log('admin login failed; the run\'s league, test slots, teams and users remain');
      return;
    }
    // The league goes first: its contests hold the events, and its squads hold the users.
    if (world) await attempt(log, `league ${world.leagueCode}`, () => removeLeague(api, headers, world?.leagueCode ?? '', log));
    for (const slot of created.slots) {
      await attempt(log, `test slot "${slot.label}"`, () => removeTestSlot(api, headers, slot.sportLeagueId, slot.id, slot.label, log));
    }
    // Each test slot's removal takes its test teams with it.
    for (const user of created.users) await attempt(log, `user ${user.username}`, () => removeUser(api, headers, user, log));
  } finally {
    await api.dispose();
  }
});

function requireWorld(): SetupWorld {
  if (!world) throw new Error('act 1 did not record this attempt; the later acts have nothing to consume');
  return world;
}

function freshUser(tag: string, role: string, runId: string): FreshUser {
  const user = { username: e2eUsername(tag, runId), email: e2eEmail(tag, runId), firstName: 'E2E', lastName: `Setup ${role} ${runId}` };
  created.users.push(user);
  return user;
}

/** The sport of a sport league, as the root admin's list reads it: the Create contest page groups events by it. */
async function sportOf(api: APIRequestContext, headers: AuthHeaders, sportLeagueId: string): Promise<string> {
  const { sportLeagues } = await signedCalls(api, headers)<{ sportLeagues: Array<{ id: string; sport: string }> }>('get', '/api/v1/sport-leagues');
  const found = sportLeagues.find((sportLeague) => sportLeague.id === sportLeagueId);
  if (!found) throw new Error(`sport league ${sportLeagueId} is not in the root admin's list`);
  return found.sport;
}

/**
 * The rows on one sport league: each served type's template there, each on a released game of its
 * template's slot (one event per slot definition). A type served only elsewhere fails the run; a
 * type served nowhere is annotated. Throws `NotOneGameError` when a slot releases other than one game.
 */
async function buildRows(
  call: Call,
  api: APIRequestContext,
  headers: AuthHeaders,
  templates: readonly ContestConfigTemplateDto[],
  sportLeagueId: string,
  runId: string,
): Promise<Row[]> {
  const chosen: Array<[string, ContestConfigTemplateDto]> = [];
  for (const contestType of CONTEST_TYPES) {
    const template = templateFor(templates, sportLeagueId, contestType);
    if (template) {
      chosen.push([contestType, template]);
    } else if (templates.some((candidate) => candidate.contestType === contestType)) {
      throw new Error(`${contestType} is served, but not by the sport league offering the most types: give the spec a second league`);
    } else {
      test.info().annotations.push({ type: 'not served', description: `${contestType}: the API serves no ${contestType} template on this stack` });
    }
  }

  const eventByDefinition = new Map<string, WorldEvent>();
  const rows: Row[] = [];
  for (const [contestType, template] of chosen) {
    const definitionId = eventDefinitionOf(template);
    let event = eventByDefinition.get(definitionId);
    if (!event) {
      const label = e2eName(`Setup Game ${eventByDefinition.size + 1}`, runId);
      event = await buildGameEvent(call, api, headers, {
        sportLeagueId,
        slotDefinitionId: definitionId,
        label,
        teamNamePrefix: e2eName(`Setup ${eventByDefinition.size + 1}`, runId),
        startsAt: KICKOFF,
      });
      created.slots.push({ id: event.seasonSlotId, label, sportLeagueId });
      eventByDefinition.set(definitionId, event);
    }
    // Named in words: the contest's own screens are checked for enum codes shown as text.
    rows.push({ contestType, template, event, contestName: e2eName(`Setup ${contestType.toLowerCase().replaceAll('_', ' ')}`, runId) });
  }
  return rows;
}

test('act 1: the root admin releases one game between two test teams for each slot the served contest types play', async ({ playwright }, testInfo) => {
  test.setTimeout(180_000);
  admin = readAdminCredentials();
  const runId = newRunId();
  created.runId = runId;
  const api = await playwright.request.newContext({ baseURL: testInfo.project.use.baseURL });
  try {
    const headers = await adminApiHeaders(api, admin);
    if (!headers) throw new Error('the root admin could not sign in to the API');
    const call = signedCalls(api, headers);

    const templates = await servedTemplates(call);
    // The first of the widest leagues whose rows' slots each release one game, in the API's
    // league order (#3140), as the screens spec chooses; never a name.
    let built: { sportLeagueId: string; rows: Row[] } | undefined;
    for (const candidate of widestSportLeagues(templates)) {
      try {
        built = { sportLeagueId: candidate, rows: await buildRows(call, api, headers, templates, candidate, runId) };
        break;
      } catch (error) {
        if (!(error instanceof NotOneGameError)) throw error;
        created.slots.push({ id: error.seasonSlotId, label: `not one game (${candidate})`, sportLeagueId: candidate });
        console.log(`[contest setup ${runId}] sport league ${candidate} skipped: ${error.message}`);
      }
    }
    if (!built) throw new Error('no sport league offering the most contest types releases one game on each row\'s slot');
    const { sportLeagueId, rows } = built;
    created.sportLeagueId = sportLeagueId;
    expect(rows.length, 'the API serves at least one contest type').toBeGreaterThan(0);

    world = {
      runId,
      sport: await sportOf(api, headers, sportLeagueId),
      rows,
      commissioner: freshUser('sc', 'Commissioner', runId),
      member: freshUser('sm', 'Member', runId),
      leagueCode: e2eLeagueCode('S', runId),
      leagueName: e2eName('Setup League', runId),
    };
    console.log(`[contest setup ${runId}] sport league ${sportLeagueId}; rows ${rows.map((row) => row.contestType).join(', ')}`);
  } finally {
    await api.dispose();
  }
});

test('act 2: a new commissioner creates a contest of every served type through Create contest, with the format\'s own rules, and opens each', async ({ page }) => {
  test.setTimeout(300_000);
  const state = requireWorld();

  await test.step('a fresh commissioner registers and creates a league', async () => {
    await page.goto('/');
    await page.getByTestId('auth-mode-register').click();
    await registerFreshUser(page, state.commissioner);
    await page.getByTestId('welcome-choice-start').click();
    await page.getByTestId('welcome-create-league').click();
    await page.getByTestId('create-league-code').fill(state.leagueCode);
    await page.getByTestId('create-league-name').fill(state.leagueName);
    const createdLeague = await submitAndRead<{ league: { id: string } }>(page, 'create-league-submit', 'POST', '/api/v1/leagues');
    state.leagueId = createdLeague.league.id;
    await expect(page.getByTestId('league-home')).toBeVisible();
  });

  for (const row of state.rows) {
    await test.step(`${row.contestType}: choose the event and the format, name it, and create it`, async () => {
      await page.goto(`/league/${state.leagueCode}/admin/contests/new`);
      await expect(page.getByTestId('create-contest-page')).toBeVisible();
      // The sport choice shows only when events of two sports are open; once the events have
      // loaded, either it or this event's choice is on the page.
      const sport = page.getByTestId(`contest-sport-${state.sport}`);
      const event = page.getByTestId(`contest-event-${row.event.eventId}`);
      await expect(sport.or(event).first()).toBeVisible();
      if (await sport.isVisible()) await sport.click();
      await event.click();
      await expect(event).toBeChecked();
      await page.getByTestId(`contest-format-${row.contestType}`).click();
      await expect(page.getByTestId(`contest-format-${row.contestType}`)).toBeChecked();
      // The rules show once the event's presets have landed, filled from the format's default.
      await expect(page.getByTestId('create-contest-rules-loading')).toHaveCount(0);
      for (const testId of FIELD_COUNT_INPUTS) {
        const input = page.getByTestId(testId);
        if ((await input.count()) > 0 && Number(await input.inputValue()) > FIELD_SIZE) await input.fill(String(FIELD_SIZE));
      }
      await page.getByTestId('contest-name').fill(row.contestName);
      await expect(page.getByTestId('contest-rules-error'), `${row.contestType} takes its rules sized to the field`).toHaveCount(0);
      const createdContest = await submitAndRead<{ contest: { id: string; contestType: string; status: string } }>(
        page,
        'create-contest-submit',
        'POST',
        `/api/v1/leagues/${state.leagueId}/contests`,
      );
      expect(createdContest.contest.contestType).toBe(row.contestType);
      expect(createdContest.contest.status).toBe('DRAFT');
      row.contestId = createdContest.contest.id;
      await expect(page.getByTestId('manage-contest-page')).toBeVisible();
    });

    await test.step(`${row.contestType}: open it to the league`, async () => {
      await page.getByTestId('contest-open-to-league').click();
      const opened = await submitAndRead<{ contest: { status: string } }>(
        page,
        'contest-open-confirm',
        'POST',
        `/api/v1/leagues/${state.leagueId}/contest-management/contests/${row.contestId}/open`,
      );
      expect(opened.contest.status).toBe('OPEN');
    });
  }

  await test.step('generate the join URL and log out', async () => {
    await page.goto(`/league/${state.leagueCode}/admin/invites`);
    const createdLink = await submitAndRead<{ invitation: { inviteCode: string } }>(page, 'league-create-join-url', 'POST', `/api/v1/leagues/${state.leagueId}/invite-link`);
    const joinUrl = page.getByTestId('league-join-url');
    await expect(joinUrl).toHaveValue(new RegExp(`/invite/${createdLink.invitation.inviteCode}$`));
    state.joinUrl = await joinUrl.inputValue();
    await logOut(page);
  });
});

test('act 3: a new member joins by the link and enters every contest through its own screen: picks and submits, joins the draw, or claims a box', async ({ page }) => {
  test.setTimeout(240_000);
  const state = requireWorld();
  if (!state.joinUrl) throw new Error('act 2 made no join link');

  await test.step('register through the join link and accept', async () => {
    await page.goto(state.joinUrl ?? '');
    await page.getByTestId('invite-create-account').click();
    await registerFreshUser(page, state.member);
    await expect(page.getByTestId('join-league-page')).toBeVisible();
    await page.getByTestId('join-league-team-name').fill(e2eName('Setup Squad', state.runId));
    await page.getByTestId('join-league-team-icon-CAPTAIN_SMILE_OCEAN').click();
    await page.getByTestId('invite-accept').click();
    await expect(page.getByTestId('league-home')).toBeVisible();
  });

  for (const row of state.rows) {
    const contestId = row.contestId ?? '';
    let entryId = '';

    await test.step(`${row.contestType}: the contest page is healthy and its entry action makes the member's entry`, async () => {
      await openHealthyScreen(page, `/league/${state.leagueCode}/contests/${contestId}`, ['contest-page-header', 'contest-leaderboard-header']);
      // The member's own read, signed by the page's session, says what the screen may offer.
      const contest = await memberRead(page, contestId);
      expect(contest.status).toBe('OPEN');
      expect(contest.canEnter, `${row.contestType} takes the member's entry`).toBe(true);
      const action = page.locator(`[data-action="${contest.membersPick ? 'make-picks' : 'join-draw'}"]`).first();
      const entered = page.waitForResponse((response) => isCall(response, 'POST', `/api/v1/contests/${contestId}/entries/me`), { timeout: WRITE_TIMEOUT_MS });
      await action.click();
      const response = await entered;
      expect(response.ok(), `entering the ${row.contestType} contest answered ${response.status()}`).toBe(true);
      entryId = ((await response.json()) as { entry: { id: string } }).entry.id;
    });

    await test.step(`${row.contestType}: complete the entry on the screen the entry lands on`, async () => {
      await completeEntry(page, contestId, entryId);
    });

    await test.step(`${row.contestType}: the API answers the entry as the member's, and the contest page lists it`, async () => {
      expect((await memberRead(page, contestId)).myEntryIds).toContain(entryId);
      await page.goto(`/league/${state.leagueCode}/contests/${contestId}`);
      // A squares contest's page is its grid, which lists each entry on a line of its own.
      await expect(page.getByTestId(`contest-board-entry-${entryId}`).or(page.getByTestId(`squares-entry-line-${entryId}`))).toBeVisible();
    });
  }
});

/** The member's read of a contest, as the API answers it. */
async function memberRead(page: Page, contestId: string): Promise<{ status: string; canEnter: boolean; membersPick: boolean; myEntryIds?: string[] }> {
  const answer = await page.request.get(`/api/v1/contests/${contestId}`);
  expect(answer.ok(), `GET contest ${contestId} as the member answered ${answer.status()}`).toBe(true);
  return ((await answer.json()) as { contest: { status: string; canEnter: boolean; membersPick: boolean; myEntryIds?: string[] } }).contest;
}

/** Clicks a control and answers the first API write it makes, failing unless the write succeeds. */
async function clickAndWrite(page: Page, control: Locator, method: string, pathPrefix: string): Promise<string> {
  const written = page.waitForResponse(
    (response) => response.request().method() === method && new URL(response.url()).pathname.startsWith(pathPrefix),
    { timeout: WRITE_TIMEOUT_MS },
  );
  await control.click();
  const response = await written;
  expect(response.ok(), `${method} ${new URL(response.url()).pathname} answered ${response.status()}`).toBe(true);
  return new URL(response.url()).pathname;
}

/**
 * Completes a new entry on the screen it lands on, read from the screen itself rather than the
 * contest type, so a type that shares a screen shares its steps: a lineup takes field members
 * until it can be submitted; a game-pick screen (pick'em, survivor, bracket) takes a team in
 * every game and its tiebreaker; a draw entry is in once made; a squares entry claims a box.
 */
async function completeEntry(page: Page, contestId: string, entryId: string): Promise<void> {
  const selections = `/api/v1/selections/${contestId}`;
  // Each screen is known by a control only its loaded content shows, never a frame that renders
  // before its data: a lineup by its submit, a squares board by its first box.
  const lineup = page.getByTestId('contest-entry-submit');
  const gamePicks = page.getByTestId('pick-em-submit').or(page.getByTestId('bracket-submit'));
  const draw = page.getByTestId('contest-entry-draw-pending');
  const squares = page.getByTestId('squares-box-0-0');
  // A screen can blank for a moment while it re-reads after the entry's write, so the screen is
  // read again until one shows, and each branch waits for its own controls.
  let screen = 'none' as 'draw' | 'squares' | 'game picks' | 'lineup' | 'none';
  await expect.poll(async () => {
    screen = (await draw.isVisible()) ? 'draw'
      : (await squares.isVisible()) ? 'squares'
        : (await gamePicks.first().isVisible()) ? 'game picks'
          : (await lineup.isVisible()) ? 'lineup' : 'none';
    return screen;
  }, { message: 'the entry lands on a screen that takes it' }).not.toBe('none');

  if (screen === 'draw') return;

  if (screen === 'squares') {
    // The board can show before the member's read names their new entry; a box is a button to
    // claim only once it does.
    await expect(page.getByTestId('squares-box-0-0')).toHaveRole('button');
    await clickAndWrite(page, page.getByTestId('squares-box-0-0'), 'PUT', `${selections}/squares/`);
    await expect(page.getByTestId('squares-box-0-0')).toHaveAttribute('data-mine', 'true');
    return;
  }

  if (screen === 'game picks') {
    // Each game's first team; a bracket shows a later game once its sides come from earlier picks.
    const games = page.locator('[data-testid^="pick-em-game-"][data-testid$="-kickoff"], [data-testid^="bracket-game-"]:not([data-testid*="-team-"])');
    for (let index = 0; index < await games.count(); index += 1) {
      const gameTestId = (await games.nth(index).getAttribute('data-testid'))?.replace(/-kickoff$/, '') ?? '';
      const team = page.locator(`[data-testid^="${gameTestId}-team-"]`).first();
      await clickAndWrite(page, team, 'PUT', selections);
      await expect(team).toHaveAttribute('aria-pressed', 'true');
    }
    const tiebreaker = page.getByTestId('pick-em-tiebreaker-input').or(page.getByTestId('bracket-tiebreaker-input'));
    if ((await tiebreaker.count()) > 0) await tiebreaker.fill('40');
    const submit = page.getByTestId('pick-em-submit').or(page.getByTestId('bracket-submit'));
    await expect(submit).toBeEnabled();
    expect(await clickAndWrite(page, submit, 'POST', `${selections}/entries/${entryId}/`)).toMatch(/\/submit$/);
    return;
  }

  // A lineup: the builder opens the next tier with room after each saved pick, so the next field
  // member to take is the first offered one not taken yet, until the entry can be submitted.
  const submit = page.getByTestId('contest-entry-submit');
  const taken = new Set<string>();
  for (let picks = 0; picks < FIELD_SIZE && !(await submit.isEnabled()); picks += 1) {
    const offered = page.locator('[data-testid^="contest-entry-participant-"]');
    await expect(offered.first()).toBeVisible();
    const testIds = await offered.evaluateAll((elements) => elements.map((element) => element.getAttribute('data-testid') ?? ''));
    const next = testIds.find((testId) => !taken.has(testId));
    if (next === undefined) throw new Error(`the lineup offers no field member it has not taken, with ${String(taken.size)} taken`);
    await clickAndWrite(page, page.getByTestId(next), 'PUT', `${selections}/entries/${entryId}/picks/`);
    taken.add(next);
    await expect(page.getByTestId(next.replace('-participant-', '-selected-'))).toBeVisible();
  }
  const tiebreaker = page.getByTestId('contest-entry-tiebreaker-select');
  if ((await tiebreaker.count()) > 0) await tiebreaker.selectOption({ index: 1 });
  await expect(submit).toBeEnabled();
  expect(await clickAndWrite(page, submit, 'POST', `${selections}/entries/${entryId}/`)).toMatch(/\/submit$/);
}
