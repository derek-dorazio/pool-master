import { expect, test, type Locator, type Page } from '@playwright/test';
import { ContestType } from '@poolmaster/contract';
import type { ContestConfigTemplateDto, ContestEventListResponse, CreateContestSetUpResponse } from '@poolmaster/contract/sdk';
import { adminApiHeaders, attempt, type Log } from './helpers/admin-api';
import { logOut, readAdminCredentials, type AdminCredentials } from './helpers/admin-session';
import { openLineupTiers } from './helpers/entry-slots';
import { isCall, shownJoinUrl, submitAndRead, WRITE_TIMEOUT_MS } from './helpers/browser-writes';
import { offeringsOf, servedTemplates, signedCalls, type Offering } from './helpers/contest-type-world';
import { removeLeague, removeUser } from './helpers/journey-teardown';
import { openHealthyScreen } from './helpers/screen-actions';
import { e2eEmail, e2eLeagueCode, e2eName, e2eUsername, newRunId } from './helpers/test-marker';
import { chooseTeamIcon } from './helpers/team-icon';
import { registerFreshUser, type FreshUser } from './helpers/user-session';

/**
 * Move A (item 4 of the approved notes on #2744) — every contest type the API serves is set up through the screens a commissioner uses:
 * Create contest (the event, the format, a name; the format's own rules left as the template
 * gives them), then Open. A member then joins by the league's link and enters each one through
 * its own screen: picks and submits, joins the draw, or claims a box.
 *
 * The rows come from the contract, not a hand list: the contest types `ContestDetailDto` declares, and
 * the API must serve every one of them on this stack. The Clutch Card is offered only by a league
 * with a player-stats provider (#2030): the loader gives a league whose test data file has a test
 * data roster its roster and box scores through the test data provider (#3225), so its contest is
 * created, opened and entered like the rest. A type the API does not serve fails the run.
 *
 * The events are the stack's loaded test data (#3224): the CI job loads synced leagues' test data
 * files through the admin API before the suite (`rules/architecture-rules.md` §6 *Manual-testing
 * seed data goes through the admin API*), so each contest runs on a real league's field with its
 * template's own counts. Which event each type plays on is the league's own reads, the ones
 * Create contest reads (each sport league's event list, then what Set up offers on each ready event):
 * each type on the sport league offering the most served types, and on the next one only for a type the first does not offer. A served type no loaded event
 * offers fails the run. Serial acts share module state; every name carries the run id, assertions
 * are about this run's rows only, and `afterAll` removes the league and users the run made. It writes
 * data, so it runs before merge only, never in the deploy gate.
 */

const CONTEST_TYPES = Object.values(ContestType);

type Row = { contestType: string; offering: Offering; contestName: string; contestId?: string };

type SetupWorld = {
  runId: string;
  /** Each served template, so an offering of one that is not is left alone. */
  templateIds: Set<string>;
  /** Each sport league's id, whose event list Create contest reads. */
  sportLeagueIds: string[];
  servedTypes: string[];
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
const created: { runId?: string; users: Array<{ username: string; email: string }> } = { users: [] };

test.afterAll(async ({ playwright }, testInfo) => {
  if (!admin || !created.runId) return;
  const runId = created.runId;
  const log: Log = (message) => console.log(`[teardown ${runId}] ${message}`);
  const api = await playwright.request.newContext({ baseURL: testInfo.project.use.baseURL });
  try {
    const headers = await adminApiHeaders(api, admin);
    if (!headers) {
      log('admin login failed; the run\'s league and users remain');
      return;
    }
    // The league goes first: its contests hold the events, and its squads hold the users.
    if (world) await attempt(log, `league ${world.leagueCode}`, () => removeLeague(api, headers, world?.leagueCode ?? '', log));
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

/**
 * The rows from the league's offerings, in the API's order: each served type on the sport league
 * offering the most served types, or failing that on the next, an offering no contest of the
 * league already holds. A served type no loaded event offers fails the run.
 */
function rowsFromOfferings(state: SetupWorld, offerings: readonly Offering[]): Row[] {
  const open = offerings.filter((offering) => offering.existingContestId == null && offering.sameFormatRunning.length === 0 && state.templateIds.has(offering.templateId));
  const typesBySportLeague = new Map<string, Set<string>>();
  for (const offering of open) {
    const types = typesBySportLeague.get(offering.sportLeagueId) ?? new Set<string>();
    types.add(offering.contestType);
    typesBySportLeague.set(offering.sportLeagueId, types);
  }
  // The widest first; a stable sort keeps the API's order between leagues offering as many.
  const sportLeagues = [...typesBySportLeague.keys()].sort((a, b) => (typesBySportLeague.get(b)?.size ?? 0) - (typesBySportLeague.get(a)?.size ?? 0));
  return state.servedTypes.map((contestType) => {
    const sportLeagueId = sportLeagues.find((candidate) => typesBySportLeague.get(candidate)?.has(contestType));
    const offering = open.find((candidate) => candidate.sportLeagueId === sportLeagueId && candidate.contestType === contestType);
    if (!offering) throw new Error(`${contestType} is served, but no loaded test event offers it: load a test data file whose events do in the e2e job`);
    return {
      contestType,
      offering,
      // Named in words: the contest's own screens are checked for enum codes shown as text.
      contestName: e2eName(`Setup ${contestType.toLowerCase().replaceAll('_', ' ')}`, state.runId),
    };
  });
}

test('act 1: the root admin\'s API serves every contest type and lists the sport leagues', async ({ playwright }, testInfo) => {
  test.setTimeout(60_000);
  admin = readAdminCredentials();
  const runId = newRunId();
  created.runId = runId;
  const api = await playwright.request.newContext({ baseURL: testInfo.project.use.baseURL });
  try {
    const headers = await adminApiHeaders(api, admin);
    if (!headers) throw new Error('the root admin could not sign in to the API');
    const call = signedCalls(api, headers);

    const templates: ContestConfigTemplateDto[] = await servedTemplates(call);
    // Every contest type is served on the stack's loaded test data, the Clutch Card too: its league
    // gets its roster and box scores through the test data provider (#3225).
    const unserved = CONTEST_TYPES.filter((contestType) => !templates.some((template) => template.contestType === contestType));
    expect(unserved, 'contest types the API serves no template for on this stack: load the test data files the CI job loads').toEqual([]);
    const servedTypes = CONTEST_TYPES;
    const { sportLeagues } = await call<{ sportLeagues: Array<{ id: string; isActive: boolean }> }>('get', '/api/v1/sport-leagues');

    world = {
      runId,
      templateIds: new Set(templates.map(({ id }) => id)),
      sportLeagueIds: sportLeagues.filter((sportLeague) => sportLeague.isActive).map((sportLeague) => sportLeague.id),
      servedTypes,
      rows: [],
      commissioner: freshUser('sc', 'Commissioner', runId),
      member: freshUser('sm', 'Member', runId),
      leagueCode: e2eLeagueCode('S', runId),
      leagueName: e2eName('Setup League', runId),
    };
    console.log(`[contest setup ${runId}] served ${servedTypes.join(', ')}`);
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
    await page.getByTestId('welcome-create-league').click();
    await page.getByTestId('create-league-code').fill(state.leagueCode);
    await page.getByTestId('create-league-name').fill(state.leagueName);
    const createdLeague = await submitAndRead<{ league: { id: string } }>(page, 'create-league-submit', 'POST', '/api/v1/leagues');
    state.leagueId = createdLeague.league.id;
    await expect(page.getByTestId('league-home')).toBeVisible();
  });

  await test.step('the league\'s offerings name an event for each served type', async () => {
    // The commissioner's own reads, signed by the page's session: the ones Create contest reads.
    // Each sport league's event list, then what Set up offers on each event ready for contests (#3960).
    const management = `/api/v1/leagues/${state.leagueId ?? ''}/contest-management`;
    const offerings: Offering[] = [];
    for (const sportLeagueId of state.sportLeagueIds) {
      const list = await page.request.get(`${management}/sport-leagues/${sportLeagueId}/events`);
      expect(list.ok(), `GET ${sportLeagueId} events answered ${list.status()}`).toBe(true);
      const ready = ((await list.json()) as ContestEventListResponse).groups.find((group) => group.group === 'READY')?.events ?? [];
      for (const event of ready) {
        const answer = await page.request.get(`${management}/set-up?sportEventId=${event.sportEventId}`);
        expect(answer.ok(), `GET ${event.sportEventId} set up answered ${answer.status()}`).toBe(true);
        offerings.push(...offeringsOf((await answer.json()) as CreateContestSetUpResponse, sportLeagueId));
      }
    }
    state.rows = rowsFromOfferings(state, offerings);
    console.log(`[contest setup ${state.runId}] rows ${state.rows.map((row) => `${row.contestType} on ${row.offering.label}`).join('; ')}`);
  });

  for (const row of state.rows) {
    await test.step(`${row.contestType}: choose the event's contest type on the list, its template, name it, and create it`, async () => {
      const { offering } = row;
      // The event list for the offering's sport league, as a contest types link opens it; the
      // event's contest type picture opens its Set up page on that format.
      await page.goto(`/league/${state.leagueCode}/admin/contests/new?sportLeague=${offering.sportLeagueId}`);
      await expect(page.getByTestId('create-contest-list-page')).toBeVisible();
      await page.getByTestId(`create-contest-event-${offering.sportEventId}-${row.contestType}`).click();
      await expect(page.getByTestId('create-contest-page')).toBeVisible();
      await expect(page.getByTestId(`contest-format-${row.contestType}`)).toHaveAttribute('aria-current', 'true');
      const template = page.getByTestId(`contest-template-${offering.templateId}`);
      await template.click();
      await expect(template).toHaveAttribute('aria-current', 'true');
      // A template that can start at more than one slot asks which; the offering names it.
      const covers = page.getByTestId(`contest-covers-${offering.startingSlotId}`);
      if ((await covers.count()) > 0) await covers.click();
      // The rules show once the event's presets have landed, filled from the template; they are
      // left as the template gives them.
      await expect(page.getByTestId('create-contest-rules-loading')).toHaveCount(0);
      await page.getByTestId('create-contest-name').fill(row.contestName);
      const createdContest = await submitAndRead<{ contest: { id: string; contestType: string; status: string } }>(
        page,
        'create-contest-save',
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
        'contest-open-to-league-confirm',
        'POST',
        `/api/v1/leagues/${state.leagueId}/contest-management/contests/${row.contestId}/open`,
      );
      expect(opened.contest.status).toBe('OPEN');
    });
  }

  await test.step('generate the join URL and log out', async () => {
    await page.goto(`/league/${state.leagueCode}/admin/invites`);
    const createdLink = await submitAndRead<{ invitation: { inviteCode: string } }>(page, 'league-create-join-url', 'POST', `/api/v1/leagues/${state.leagueId}/invite-link`);
    state.joinUrl = await shownJoinUrl(page, createdLink.invitation.inviteCode);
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
    await expect(page.getByTestId('join-league-team-form')).toBeVisible();
    await page.getByTestId('join-league-team-teamName').fill(e2eName('Setup Squad', state.runId));
    await chooseTeamIcon(page, 'CAPTAIN_SMILE_OCEAN', 'join-league-team-teamIconKey');
    await page.getByTestId('join-league-team-save').click();
    await expect(page.getByTestId('league-home')).toBeVisible();
  });

  for (const row of state.rows) {
    const contestId = row.contestId ?? '';
    let entryId = '';

    await test.step(`${row.contestType}: the contest page is healthy and its entry action makes the member's entry`, async () => {
      await openHealthyScreen(page, `/league/${state.leagueCode}/contests/${contestId}`, ['contest-board-header', 'contest-leaderboard-header']);
      // The member's own read, signed by the page's session, says what the screen may offer.
      const contest = await memberRead(page, contestId);
      expect(contest.status).toBe('OPEN');
      expect(contest.entryRefusal, `${row.contestType} takes the member's entry`).toBeNull();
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
async function memberRead(page: Page, contestId: string): Promise<{ status: string; entryRefusal: string | null; membersPick: boolean; myEntryIds?: string[] }> {
  const answer = await page.request.get(`/api/v1/contests/${contestId}`);
  expect(answer.ok(), `GET contest ${contestId} as the member answered ${answer.status()}`).toBe(true);
  return ((await answer.json()) as { contest: { status: string; entryRefusal: string | null; membersPick: boolean; myEntryIds?: string[] } }).contest;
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

/** What a lineup's steps read of the entry's room: each field member's price by its choice's test id (none in a contest with no prices), and the lowest tiebreaker guess it takes. */
async function roomFacts(page: Page, contestId: string, entryId: string): Promise<{ priceOf: ReadonlyMap<string, number>; lowestTiebreaker: number | null }> {
  const answer = await page.request.get(`/api/v1/selections/${contestId}?entryId=${entryId}`);
  expect(answer.ok(), `GET the picks room of contest ${contestId} answered ${answer.status()}`).toBe(true);
  const { selectionGroups, tiebreaker } = (await answer.json()) as { tiebreaker: { min: number } | null; selectionGroups: { participants: { sportEventParticipantId: string; price?: number | null }[] }[] | null };
  const priceOf = new Map((selectionGroups ?? []).flatMap((group) => group.participants)
    .flatMap(({ sportEventParticipantId, price }) => (typeof price === 'number' ? [[`contest-entry-participant-${sportEventParticipantId}`, price] as const] : [])));
  return { priceOf, lowestTiebreaker: tiebreaker?.min ?? null };
}

/**
 * Completes a new entry on the screen it lands on, read from the screen itself rather than the
 * contest type, so a type that shares a screen shares its steps: a lineup takes field members
 * until it can be submitted; a game-pick screen (pick'em, survivor, bracket) takes a team in
 * each game it asks for, until it can be submitted, and its tiebreaker; a draw entry is in once made; a squares entry claims a box.
 */
async function completeEntry(page: Page, contestId: string, entryId: string): Promise<void> {
  const selections = `/api/v1/selections/${contestId}`;
  // Each screen is known by a control only its loaded content shows, never a frame that renders
  // before its data: a lineup by its first list or folded tier, a squares board by its first box.
  const lineup = page.locator('[data-testid^="contest-entry-group-"]').first();
  const gamePicks = page.getByTestId('pick-em-finish-save').or(page.getByTestId('bracket-finish-save'));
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
    // Each game's first team; a bracket shows a later game's side once an earlier pick decides it,
    // so the games are read again after each pick. A bracket game's open side (a bye seed's
    // opponent still to come) carries the game's test id as a prefix, so games match it exactly.
    // A picked team: a bracket's pressed button, or a pick'em or survivor game's checked choice.
    const PICKED = '[aria-pressed="true"], [aria-checked="true"]';
    const gameTestIds = async () => (await page.locator('[data-testid^="pick-em-game-"], [data-testid^="bracket-game-"]')
      .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-testid') ?? '')))
      .filter((testId) => /^pick-em-game-.+-kickoff$|^bracket-game-\d+-\d+$/.test(testId))
      .map((testId) => testId.replace(/-kickoff$/, ''));
    // Until the entry can be submitted, the next game to pick is the first one with a team offered
    // and none picked yet: a bracket that reseeds after a round offers a later game's teams only
    // once that round is picked, and a survivor slot takes one pick, so its entry is ready sooner.
    const submit = page.getByTestId('pick-em-finish-save').or(page.getByTestId('bracket-finish-save'));
    const nextTeam = async (): Promise<Locator | undefined> => {
      for (const gameTestId of await gameTestIds()) {
        const teams = page.locator(`[data-testid^="${gameTestId}-team-"]`);
        if ((await teams.count()) > 0 && (await page.locator(`[data-testid^="${gameTestId}-team-"]:is(${PICKED})`).count()) === 0) return teams.first();
      }
      return undefined;
    };
    for (let team = await nextTeam(); team && !(await submit.isEnabled()); team = await nextTeam()) {
      await clickAndWrite(page, team, 'PUT', selections);
      await expect(team.and(page.locator(PICKED))).toBeVisible();
    }
    // Only a box that can be typed in: a guess the API holds is shown as words, not a box (#4704).
    const tiebreaker = page.locator('input[data-testid="pick-em-finish-tiebreakerValue"], input[data-testid="bracket-finish-tiebreakerValue"]');
    if ((await tiebreaker.count()) > 0) await tiebreaker.fill('40');
    await expect(submit).toBeEnabled();
    expect(await clickAndWrite(page, submit, 'POST', `${selections}/entries/${entryId}/`)).toMatch(/\/submit$/);
    return;
  }

  // A lineup: its tiers are opened first, so the next field member to take is the first offered one not
  // taken yet, until the entry can be submitted. The
  // template's own counts decide how many; the loop ends when the field offers none untaken. Under
  // a salary cap the cheapest offered goes first: the dearest together never fit it (#4428).
  const { priceOf, lowestTiebreaker } = await roomFacts(page, contestId, entryId);
  const submit = page.getByTestId('contest-entry-finish-save');
  const taken = new Set<string>();
  while (!(await submit.isEnabled())) {
    await openLineupTiers(page);
    const offered = page.locator('[data-testid^="contest-entry-participant-"]');
    await expect(offered.first()).toBeVisible();
    const testIds = await offered.evaluateAll((elements) => elements.map((element) => element.getAttribute('data-testid') ?? ''));
    // A row's facts carry its test id as a prefix, so a choice is an id the room priced or, with no prices, one with no fact suffix.
    const next = testIds.filter((testId) => !/-fact-\d+$/.test(testId) && !taken.has(testId))
      .sort((left, right) => (priceOf.get(left) ?? 0) - (priceOf.get(right) ?? 0)).at(0);
    if (next === undefined) throw new Error(`the lineup offers no field member it has not taken, with ${String(taken.size)} taken`);
    await clickAndWrite(page, page.getByTestId(next), 'PUT', `${selections}/entries/${entryId}/picks/`);
    taken.add(next);
    await expect(page.getByTestId(next)).toHaveAttribute('aria-pressed', 'true');
  }
  const tiebreaker = page.getByTestId('contest-entry-finish-tiebreakerValue');
  if ((await tiebreaker.count()) > 0) await tiebreaker.fill(String(lowestTiebreaker));
  await expect(submit).toBeEnabled();
  expect(await clickAndWrite(page, submit, 'POST', `${selections}/entries/${entryId}/`)).toMatch(/\/submit$/);
}
