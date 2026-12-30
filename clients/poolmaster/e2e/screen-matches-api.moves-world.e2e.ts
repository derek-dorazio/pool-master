import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { ContestStatus, ContestType } from '@poolmaster/contract';
import type { ContestConfigTemplateDto, ContestListResponse, ContestManagementResponse, ContestOfferingListResponse, ContestResponse, GamePicksResponse, MyContestEntryListResponse, SaveGamePicksRequest, SelectionStateResponse, SquaresBoardResponse, UserDto } from '@poolmaster/contract/sdk';
import { adminApiHeaders, attempt, type AuthHeaders, type Log } from './helpers/admin-api';
import { adminSignIn, readAdminCredentials, type AdminCredentials } from './helpers/admin-session';
import {
  bearerHeaders,
  createContestOn,
  offeringsByType,
  playEvent,
  servedTemplates,
  signedCalls,
  startEvent,
  unplayedEvent,
  type Call,
  type Offering,
  type WorldEvent,
} from './helpers/contest-type-world';
import { expectClosedTime, expectClosingTime, type ClockOf } from './helpers/closing-time';
import { removeLeague, removeUser } from './helpers/journey-teardown';
import { allowedActions, offeredActions, openHealthyScreen, type Surface, type ViewerReads } from './helpers/screen-actions';
import { e2eEmail, e2eLeagueCode, e2eName, e2eUsername, newRunId } from './helpers/test-marker';
import { loadedEvent, type LoadedEventName } from './helpers/loaded-world';
import { generatePassword } from './helpers/user-session';

/**
 * #2819 — the screens show what the API decides. For every contest type the API serves, in every
 * status it reaches (Set up, Open, Live, Final), a commissioner and a member open League Home, the
 * contest page and (the commissioner) the contest's manage page, and each screen must:
 * - show no error card, raw display key or enum code, and make no API call that answers 4xx or 5xx;
 * - offer exactly the actions the API's answers allow that viewer now, no more and none missing
 *   (`helpers/screen-actions.ts` holds each action's rule);
 * - while the contest is open, print the closing time the contest read answers (`locksAt`), and on
 *   its live page the same time as when entries closed (#3440, `helpers/closing-time.ts`).
 *
 * Lower layers test the API's answer and each component alone; only a browser sees a screen call
 * the wrong route or offer an action the API refuses (`rules/testing-rules.md` §6 *Browser E2E
 * Tests*). The rows come from the contract, not a hand list: the contest types and statuses
 * `ContestDetailDto` declares. A contest type the API serves no template for on this stack is skipped
 * and says so; the Clutch Card is served, its league given a roster by the loader (#3225).
 *
 * The world is the stack's loaded test data (#3587): the CI job loads synced leagues' test data
 * files through the admin API before the suite. Each served type's contest is made through the API,
 * never the UI (this spec does not test setup), on the event its league's offerings read names,
 * with its template's own rules: a league per contest type, each with one contest, its
 * commissioner and one member. One test walks the statuses in order, each a step that moves every
 * contest on together; its checks are soft, so a screen wrong in one status still lets the later
 * statuses be checked. Its Live and Final steps start and play the loaded events, so it is a
 * world-moving spec (the `.moves-world.e2e.ts` suffix): it runs after every other spec, and a second
 * run needs the test data loaded again, which it says when it finds an event already played
 * (`rules/testing-rules.md` §6 *Two phases over the loaded world*). The member's bracket is filled
 * and submitted too, and once Live and once Final its page is opened from the leaderboard row (#4105),
 * this being the one spec that plays a bracket contest to its end. It writes
 * data, so it runs before merge only, never in the deploy gate.
 */

const CONTEST_TYPES = Object.values(ContestType);

/**
 * The loaded events the rows' contests are made on and the spec plays, by the ids their sets give
 * them: the NFL playoffs, which offer every contest type but pick'em (Clutch Card included: their
 * teams are rostered), and a Premier League matchweek, which offers pick'em. No other spec plays
 * either; specs that only add rows may have contests of their own on them.
 */
const WORLD_EVENTS: readonly LoadedEventName[] = [
  { set: 'american-football-2026-nfl-playoffs/nfl', eventExternalId: 'nfl-playoffs-2025-season' },
  { set: 'soccer-2026-premier-league-weeks/epl', eventExternalId: 'premier-league-2025-26-matchweek-20' },
];
/** The statuses in the order a contest reaches them: Set up, Open, Live, Final. */
const STATUSES = [ContestStatus.DRAFT, ContestStatus.OPEN, ContestStatus.ACTIVE, ContestStatus.COMPLETED] as const;

type Row = {
  contestType: string;
  template: ContestConfigTemplateDto;
  offering: Offering;
  leagueId: string;
  leagueCode: string;
  contestId: string;
  event: WorldEvent;
};

type Viewer = {
  role: 'commissioner' | 'member';
  identifier: string;
  password: string;
  /** The zone and locale the API answers for them, which their screens write a time in. */
  clock: ClockOf;
  call: Call;
  page: Page;
};

type World = {
  runId: string;
  rows: Row[];
  skipped: Map<string, string>;
  events: WorldEvent[];
  admin: AdminCredentials;
  baseURL: string;
  viewers: Viewer[];
};

test.use({ actionTimeout: 20_000 });

let admin: AdminCredentials | undefined;
let world: World | undefined;
const created: { runId?: string; leagueCodes: string[]; users: Array<{ username: string; email: string }> } = {
  leagueCodes: [],
  users: [],
};

test.afterAll(async ({ playwright }, testInfo) => {
  for (const viewer of world?.viewers ?? []) {
    await viewer.page.context().close().catch(() => undefined);
  }
  if (!admin || !created.runId) return;
  const log: Log = (message) => console.log(`[teardown ${created.runId}] ${message}`);
  const api = await playwright.request.newContext({ baseURL: testInfo.project.use.baseURL });
  try {
    const headers = await adminApiHeaders(api, admin);
    if (!headers) {
      log('admin login failed; the run\'s leagues and users remain');
      return;
    }
    // A league goes first: its contest holds the event, and its members' squads hold the users.
    for (const code of created.leagueCodes) await attempt(log, `league ${code}`, () => removeLeague(api, headers, code, log));
    for (const user of created.users) await attempt(log, `user ${user.username}`, () => removeUser(api, headers, user, log));
  } finally {
    await api.dispose();
  }
});

/** Registers an account through the API and answers calls signed as it. */
async function registerViewer(api: APIRequestContext, runId: string, role: Viewer['role']): Promise<Omit<Viewer, 'page'>> {
  const tag = role === 'commissioner' ? 'xc' : 'xm';
  const user = { username: e2eUsername(tag, runId), email: e2eEmail(tag, runId), password: generatePassword(), firstName: 'E2E', lastName: `Screens ${role} ${runId}` };
  created.users.push(user);
  const { user: clock } = await signedCalls(api, {})<{ user: UserDto }>('post', '/api/v1/auth/register', user);
  return { role, identifier: user.username, password: user.password, clock, call: signedCalls(api, await bearerHeaders(api, user.username, user.password)) };
}

/** A browser of the viewer's own, signed in through the sign-in form. */
async function signedInPage(browser: Browser, baseURL: string | undefined, viewer: Omit<Viewer, 'page'>): Promise<Page> {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await adminSignIn(page, { identifier: viewer.identifier, password: viewer.password });
  return page;
}

/**
 * Builds the world through the API: a contest of every served contest type, each in its own
 * league with its commissioner and one member, on the loaded event its offerings name.
 */
async function buildWorld(api: APIRequestContext, browser: Browser, baseURL: string | undefined): Promise<World> {
  if (baseURL === undefined) throw new Error('the browser project names no base URL');
  admin = readAdminCredentials();
  const runId = newRunId();
  created.runId = runId;
  const adminHeaders: AuthHeaders | null = await adminApiHeaders(api, admin);
  if (!adminHeaders) throw new Error('the root admin could not sign in to the API');
  const adminCall = signedCalls(api, adminHeaders);

  const templates = new Map((await servedTemplates(adminCall)).map((template) => [template.id, template]));
  const servedTypes = CONTEST_TYPES.filter((contestType) => [...templates.values()].some((template) => template.contestType === contestType));
  const skipped = new Map(CONTEST_TYPES.filter((contestType) => !servedTypes.includes(contestType))
    .map((contestType) => [contestType, `the API serves no ${contestType} template on this stack`]));

  const commissioner = await registerViewer(api, runId, 'commissioner');
  const member = await registerViewer(api, runId, 'member');
  const leagueOf = async (index: number, contestType: string) => {
    const leagueCode = e2eLeagueCode(String.fromCharCode(65 + index), runId);
    created.leagueCodes.push(leagueCode);
    // Named in words: an enum code shown as text is what the screens are checked for.
    const name = e2eName(`Screens ${contestType.toLowerCase().replaceAll('_', ' ')}`, runId);
    const { league } = await commissioner.call<{ league: { id: string } }>('post', '/api/v1/leagues/', { name, leagueCode });
    const { invitation } = await commissioner.call<{ invitation: { inviteCode: string } }>('post', `/api/v1/leagues/${league.id}/invite-link`, {});
    await member.call('post', '/api/v1/invitations/accept', { inviteCode: invitation.inviteCode });
    return { leagueId: league.id, leagueCode, name };
  };

  // Every row's league reads the same offerings: the first league's read chooses each row's.
  const leagues = await Promise.all(servedTypes.map((contestType, index) => leagueOf(index, contestType)));
  const events = new Map<string, WorldEvent>();
  for (const name of WORLD_EVENTS) {
    const loaded = await loadedEvent(api, adminHeaders, name);
    events.set(loaded.id, await unplayedEvent(adminCall, name, loaded.id));
  }
  // Offerings are one event's (#3960): the first league's on each of the world's events.
  const firstLeagueId = leagues.at(0)?.leagueId ?? '';
  const offerings = (await Promise.all([...events.keys()].map(async (sportEventId) => (await commissioner.call<ContestOfferingListResponse>('get', `/api/v1/leagues/${firstLeagueId}/contest-management/offerings?sportEventId=${sportEventId}`)).offerings))).flat();
  const offering = offeringsByType(servedTypes, offerings.filter((candidate) => templates.has(candidate.templateId) && events.has(candidate.sportEventId)));
  const rows: Row[] = [];
  for (const [index, contestType] of servedTypes.entries()) {
    const chosen = offering.get(contestType);
    const template = chosen && templates.get(chosen.templateId);
    const event = chosen && events.get(chosen.sportEventId);
    const league = leagues.at(index);
    if (!chosen || !template || !event || !league) throw new Error(`${contestType} has no offering, template or league`);
    const contestId = await createContestOn(commissioner.call, { leagueId: league.leagueId, template, offering: chosen, event, name: league.name });
    rows.push({ contestType, template, offering: chosen, leagueId: league.leagueId, leagueCode: league.leagueCode, contestId, event });
  }
  console.log(`[screens ${runId}] rows ${rows.map((row) => `${row.contestType} (${row.template.templateKey})`).join(', ')}; skipped ${[...skipped.keys()].join(', ') || 'none'}`);

  world = {
    runId,
    rows,
    skipped,
    events: [...events.values()],
    admin,
    baseURL,
    viewers: [
      { ...commissioner, page: await signedInPage(browser, baseURL, commissioner) },
      { ...member, page: await signedInPage(browser, baseURL, member) },
    ],
  };
  return world;
}

/** What the API answers the viewer about the row's contest now. */
async function readAsViewer(viewer: Viewer, row: Row): Promise<ViewerReads> {
  const contest = await viewer.call<ContestResponse>('get', `/api/v1/contests/${row.contestId}`).then(
    (read) => read.contest,
    (error: unknown) => {
      // Only a member may be refused the read, before the contest opens; any other failure fails the row.
      if (viewer.role === 'member' && error instanceof Error && error.message.includes(' failed: 404 ')) return null;
      throw error;
    },
  );
  const managed = viewer.role === 'commissioner'
    ? (await viewer.call<ContestManagementResponse>('get', `/api/v1/leagues/${row.leagueId}/contest-management/contests/${row.contestId}`)).contest
    : null;
  const squares = contest?.contestType === 'SQUARES' && contest.status !== 'DRAFT'
    ? await viewer.call<SquaresBoardResponse>('get', `/api/v1/selections/${row.contestId}/squares`)
    : null;
  const room = contest?.contestType === 'RANDOM_DRAW' && contest.status !== 'DRAFT'
    ? await viewer.call<SelectionStateResponse>('get', `/api/v1/selections/${row.contestId}`)
    : null;
  // What a list of contests shows comes from the league's two list reads, never the contest's own (#3980).
  const { contests } = await viewer.call<ContestListResponse>('get', `/api/v1/leagues/${row.leagueId}/contests/`);
  const { entries } = await viewer.call<MyContestEntryListResponse>('get', `/api/v1/leagues/${row.leagueId}/contests/my-entries`);
  const listed = contests.find((each) => each.id === row.contestId) ?? null;
  const myEntries = entries.filter((entry) => entry.contestId === row.contestId);
  return { isCommissioner: viewer.role === 'commissioner', contest, listed, myEntries, managed, squares, room };
}

/** The API's answers an action rule reads, for a failure message. */
function describeReads({ contest, listed, myEntries, managed, squares, room }: ViewerReads): string {
  return JSON.stringify({
    status: contest?.status ?? managed?.status ?? null,
    canWithdraw: contest?.canWithdraw,
    membersPick: contest?.membersPick,
    isPickingOver: contest?.isPickingOver,
    myEntries: contest?.myEntryIds.length,
    entryRefusal: contest?.entryRefusal ?? null,
    entryReminderBlock: contest?.entryReminder?.block,
    listedEntriesOpen: listed?.entriesOpen ?? null,
    myEntryRows: myEntries.map((entry) => ({ canAddEntry: entry.canAddEntry, openPickSlot: entry.openPickSlot?.contestSeasonSlotId ?? null })),
    drawnAt: contest?.drawnAt ?? null,
    openBlockedBy: managed?.openBlockedBy,
    canChangeCoverage: managed?.canChangeCoverage,
    canChangeBoxLimit: managed?.canChangeBoxLimit,
    drawOpen: squares?.drawOpen,
    roomDrawOpen: room?.drawOpen,
  });
}

/** The screens a viewer opens for a row, with the landmark each one shows once loaded. */
function screensOf(viewer: Viewer, row: Row, reads: ViewerReads): Array<{ surface: Surface; path: string; landmarks: [string, ...string[]] }> {
  const screens: Array<{ surface: Surface; path: string; landmarks: [string, ...string[]] }> = [
    { surface: 'leagueHome', path: `/league/${row.leagueCode}`, landmarks: ['league-home'] },
  ];
  // A member cannot see a contest until it opens, and the API refuses them its read.
  if (reads.contest) {
    screens.push({ surface: 'contestPage', path: `/league/${row.leagueCode}/contests/${row.contestId}`, landmarks: ['contest-page-header', 'contest-leaderboard-header'] });
  }
  if (viewer.role === 'commissioner') {
    screens.push({ surface: 'manageContest', path: `/league/${row.leagueCode}/admin/contests/${row.contestId}`, landmarks: ['manage-contest-page'] });
  }
  return screens;
}

/** How many times a screen is opened again while the world keeps moving under it. */
const SCREEN_OPENS = 3;

/**
 * The actions a screen offers, and what the API answered that viewer once the screen had settled.
 * The world's own jobs still move it after a status is reached (#3813: the auto-draw sweep draws a
 * squares board up to a minute after its lock, which ends its Draw numbers), so the API is read again
 * after the screen; a read that changed while the screen was open means the screen is opened again,
 * and the screen is checked against what the API says now, never against a read from before it.
 */
async function screenAsTheApiStands(viewer: Viewer, row: Row, screen: { path: string; landmarks: [string, ...string[]] }, before: ViewerReads) {
  let expected = describeReads(before);
  for (let open = 1; ; open += 1) {
    await openHealthyScreen(viewer.page, screen.path, screen.landmarks);
    const offered = await offeredActions(viewer.page);
    const settled = await readAsViewer(viewer, row);
    if (describeReads(settled) === expected || open === SCREEN_OPENS) return { offered, settled };
    expected = describeReads(settled);
  }
}

/** The open contests before the member enters them, when their page counts down to the close. */
const NOBODY_ENTERED = 'open, nobody entered';

/** Every row's screens, for every viewer, against what the API answers that viewer. */
async function checkEveryRow(state: World, when: string) {
  for (const row of state.rows) {
    for (const viewer of state.viewers) {
      await test.step(`${row.contestType}, ${when}, as the ${viewer.role}`, async () => {
        const reads = await readAsViewer(viewer, row);
        for (const screen of screensOf(viewer, row, reads)) {
          const { offered, settled } = await screenAsTheApiStands(viewer, row, screen, reads);
          expect.soft(
            offered,
            `${row.contestType} ${screen.surface} as the ${viewer.role} ${when}: the actions offered are the ones the API allows (${describeReads(settled)})`,
          ).toEqual(allowedActions(screen.surface, settled));
          const { contest } = settled;
          const closing = { viewer: viewer.clock, on: `${row.contestType} ${screen.surface} as the ${viewer.role} ${when}` };
          if (contest?.status === ContestStatus.OPEN) await expectClosingTime(viewer.page, { ...closing, surface: screen.surface, contest, nobodyEntered: when === NOBODY_ENTERED });
          if (contest?.status === ContestStatus.ACTIVE && screen.surface === 'contestPage') await expectClosedTime(viewer.page, { ...closing, contest });
        }
      });
    }
  }
}

/** Waits until the API has every row's contest at `status`: a contest moves in a job after its event does. */
async function waitForStatus(state: World, status: string) {
  const commissioner = state.viewers.find((viewer) => viewer.role === 'commissioner');
  if (!commissioner) throw new Error('the world has no commissioner');
  for (const row of state.rows) {
    await expect.poll(async () => (await commissioner.call<ContestResponse>('get', `/api/v1/contests/${row.contestId}`)).contest.status, {
      message: `${row.contestType} reaches ${status}`,
      // Settling waits on the event's own completion, which a job takes a moment to reach.
      timeout: 180_000,
    }).toBe(status);
  }
}

/** The member's bracket entry, filled round by round (each round offers the teams the picks before it send on) and submitted. */
async function submitBracket(member: Viewer, row: Row): Promise<string> {
  const { contest } = await member.call<ContestResponse>('get', `/api/v1/contests/${row.contestId}`);
  const entryId = contest.myEntryIds.at(0);
  const entrySlotId = contest.coveredSlots.at(0)?.entrySlotId;
  if (entryId === undefined || entrySlotId === undefined) throw new Error('the member has no bracket entry to fill');
  const picksPath = `/api/v1/selections/${row.contestId}/entries/${entryId}/slots/${entrySlotId}`;
  let sheet = await member.call<GamePicksResponse>('get', `${picksPath}/game-picks`);
  while (sheet.pickedCount < sheet.gameCount) {
    const picks = sheet.games.filter((game) => game.pick === null).flatMap((game): SaveGamePicksRequest['picks'] => {
      const { sportEventRoundMatchId } = game;
      const sides = game.sides.flatMap((side): SaveGamePicksRequest['picks'] => {
        const team = side.predictedTeam ?? side.team;
        if (team) return [{ sportEventRoundMatchId, sportEventParticipantId: team.sportEventParticipantId }];
        return side.predictedFedSeat ? [{ sportEventRoundMatchId, fedSeasonSeatId: side.predictedFedSeat.seasonSeatId }] : [];
      });
      return sides.length === 2 ? sides.slice(0, 1) : [];
    });
    if (picks.length === 0) throw new Error(`the bracket offers no team to pick with ${sheet.gameCount - sheet.pickedCount} games left`);
    sheet = await member.call<GamePicksResponse>('put', `${picksPath}/game-picks`, { picks });
  }
  if (sheet.tiebreaker) await member.call('put', `${picksPath}/game-picks`, { picks: [], tiebreakerValue: sheet.tiebreaker.min });
  await member.call('post', `${picksPath}/game-picks/submit`, {});
  return entryId;
}

/** Opens the member's bracket from its leaderboard row, onto the entry's own page, then the same address as a pasted link (#4105). */
async function openBracketFromItsRow(member: Viewer, row: Row, entryId: string) {
  const entryPath = `/league/${row.leagueCode}/contests/${row.contestId}/entries/${entryId}`;
  const { page } = member;
  await page.goto(`/league/${row.leagueCode}/contests/${row.contestId}`);
  await page.getByTestId(`bracket-leaderboard-open-${entryId}`).click();
  await expect(page).toHaveURL(new RegExp(`${entryPath}$`));
  await expect(page.getByTestId('entry-result-place')).toHaveText(/^T?\d/);
  await openHealthyScreen(page, entryPath, ['entry-result-page']);
  await expect(page.getByTestId('bracket-board')).toBeVisible();
}

/** How each step moves every contest to its status, in the order a contest reaches them. */
const MOVE_TO: Record<(typeof STATUSES)[number], (state: World) => Promise<void>> = {
  DRAFT: () => Promise.resolve(),
  OPEN: async (state) => {
    for (const row of state.rows) {
      const commissioner = state.viewers.find((viewer) => viewer.role === 'commissioner');
      await commissioner?.call('post', `/api/v1/leagues/${row.leagueId}/contest-management/contests/${row.contestId}/open`);
    }
  },
  ACTIVE: async (state) => {
    for (const event of state.events) await startEvent(state.baseURL, state.admin, event);
  },
  COMPLETED: async (state) => {
    for (const event of state.events) await playEvent(state.baseURL, state.admin, event);
  },
};

test('every contest type the API serves, in every status it reaches: each screen shows no error and offers exactly the actions the API allows each viewer', async ({ playwright, browser }, testInfo) => {
  test.setTimeout(900_000);
  const api = await playwright.request.newContext({ baseURL: testInfo.project.use.baseURL });
  try {
    const state = await test.step('build the world through the API', () => buildWorld(api, browser, testInfo.project.use.baseURL));
    for (const [contestType, reason] of state.skipped) {
      test.info().annotations.push({ type: 'skipped row', description: `${contestType}: ${reason}` });
    }
    let bracketEntryId: string | null = null;
    const bracket = state.rows.find((row) => row.contestType === ContestType.BRACKET);
    const member = state.viewers.find((viewer) => viewer.role === 'member');
    // Each status is a step, not a test, so a screen that fails in one still lets the next run.
    for (const status of STATUSES) {
      await test.step(`${status}: every row's screens`, async () => {
        await MOVE_TO[status](state);
        await waitForStatus(state, status);
        await checkEveryRow(state, status === 'OPEN' ? NOBODY_ENTERED : status.toLowerCase());
        if (status === 'OPEN') {
          // A team at its entry limit is offered no new entry, which only the API knows (#2633).
          for (const row of state.rows) await member?.call('post', `/api/v1/contests/${row.contestId}/entries/me`, {});
          await checkEveryRow(state, 'open, the member entered');
          if (member && bracket) bracketEntryId = await submitBracket(member, bracket);
        }
        if (member && bracket && bracketEntryId !== null && (status === 'ACTIVE' || status === 'COMPLETED')) {
          await openBracketFromItsRow(member, bracket, bracketEntryId);
        }
      });
    }
  } finally {
    await api.dispose();
  }
});
