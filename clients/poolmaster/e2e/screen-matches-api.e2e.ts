import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { ContestStatus, ContestType } from '@poolmaster/contract';
import type { ContestConfigTemplateDto, ContestManagementResponse, ContestResponse, SelectionStateResponse, SquaresBoardResponse } from '@poolmaster/contract/sdk';
import { adminApiHeaders, attempt, type AuthHeaders, type Log } from './helpers/admin-api';
import { adminSignIn, readAdminCredentials, type AdminCredentials } from './helpers/admin-session';
import {
  bearerHeaders,
  buildGameEvent,
  createContestOn,
  eventDefinitionOf,
  finishGame,
  servedTemplates,
  signedCalls,
  startGame,
  templateFor,
  NotOneGameError,
  rosteredTeams,
  widestSportLeagues,
  type Call,
  type WorldEvent,
} from './helpers/contest-type-world';
import { removeLeague, removeTestSlot, removeUser } from './helpers/journey-teardown';
import { allowedActions, offeredActions, openHealthyScreen, type Surface, type ViewerReads } from './helpers/screen-actions';
import { e2eEmail, e2eLeagueCode, e2eName, e2eUsername, newRunId } from './helpers/test-marker';
import { generatePassword } from './helpers/user-session';

/**
 * #2819 — the screens show what the API decides. For every contest type the API serves, in every
 * status it reaches (Set up, Open, Live, Final), a commissioner and a member open League Home, the
 * contest page and (the commissioner) the contest's manage page, and each screen must:
 * - show no error card, raw display key or enum code, and make no API call that answers 4xx or 5xx;
 * - offer exactly the actions the API's answers allow that viewer now, no more and none missing
 *   (`helpers/screen-actions.ts` holds each action's rule).
 *
 * Lower layers test the API's answer and each component alone; only a browser sees a screen call
 * the wrong route or offer an action the API refuses (`rules/testing-rules.md` §6 *Browser E2E
 * Tests*). The rows come from the contract, not a hand list: the contest types and statuses
 * `ContestDto` declares. A contest type the API serves no template for on this stack is skipped
 * and says so; the Clutch Card is served, its league given a roster by the loader (#3225).
 *
 * The world is built through the API, never the UI (this spec does not test setup): one sport
 * league, the one offering the most contest types; one event of one game per slot the rows'
 * templates play, between two of the league's teams with rostered players (so a row that picks
 * players has a field), or two new test teams in a league with none; and a league per contest type, each with one contest, its
 * commissioner and one member. One test walks the statuses in order, each a step that moves every
 * contest on together; its checks are soft, so a screen wrong in one status still lets the later
 * statuses be checked. Not tagged `@smoke`: it writes data, which only the local stack should see.
 */

const CONTEST_TYPES = Object.values(ContestType);
/** The statuses in the order a contest reaches them: Set up, Open, Live, Final. */
const STATUSES = [ContestStatus.DRAFT, ContestStatus.OPEN, ContestStatus.ACTIVE, ContestStatus.COMPLETED] as const;

/** Far in the future, so nothing depends on the day the suite runs. */
const KICKOFF = '2099-01-20T01:00:00.000Z';

type Row = {
  contestType: string;
  template: ContestConfigTemplateDto;
  leagueId: string;
  leagueCode: string;
  contestId: string;
  event: WorldEvent;
};

type Viewer = {
  role: 'commissioner' | 'member';
  identifier: string;
  password: string;
  call: Call;
  page: Page;
};

type World = {
  runId: string;
  sportLeagueId: string;
  rows: Row[];
  skipped: Map<string, string>;
  events: WorldEvent[];
  admin: Call;
  viewers: Viewer[];
};

test.use({ actionTimeout: 20_000 });

let admin: AdminCredentials | undefined;
let world: World | undefined;
const created: { runId?: string; leagueCodes: string[]; slots: Array<{ id: string; label: string; sportLeagueId: string }>; users: Array<{ username: string; email: string }> } = {
  leagueCodes: [],
  slots: [],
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
      log('admin login failed; the run\'s leagues, test slots, teams and users remain');
      return;
    }
    // A league goes first: its contest holds the event, and its members' squads hold the users.
    for (const code of created.leagueCodes) await attempt(log, `league ${code}`, () => removeLeague(api, headers, code, log));
    for (const slot of created.slots) {
      await attempt(log, `test slot "${slot.label}"`, () => removeTestSlot(api, headers, slot.sportLeagueId, slot.id, slot.label, log));
    }
    // Each test slot's removal takes its test teams with it.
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
  await signedCalls(api, {})('post', '/api/v1/auth/register', user);
  return { role, identifier: user.username, password: user.password, call: signedCalls(api, await bearerHeaders(api, user.username, user.password)) };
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
 * league with its commissioner and one member, on released games.
 */
async function buildWorld(api: APIRequestContext, browser: Browser, baseURL: string | undefined): Promise<World> {
  admin = readAdminCredentials();
  const runId = newRunId();
  created.runId = runId;
  const adminHeaders: AuthHeaders | null = await adminApiHeaders(api, admin);
  if (!adminHeaders) throw new Error('the root admin could not sign in to the API');
  const adminCall = signedCalls(api, adminHeaders);

  const templates = await servedTemplates(adminCall);
  // The first of the widest leagues whose rows' slots each release one game (#3140: the API's
  // league order decides which is tried first, never a name).
  let built: { sportLeagueId: string; chosen: Map<string, ContestConfigTemplateDto>; skipped: Map<string, string>; eventByDefinition: Map<string, WorldEvent> } | undefined;
  for (const candidate of widestSportLeagues(templates)) {
    try {
      built = await buildLeagueEvents(adminCall, api, adminHeaders, templates, candidate, runId);
      break;
    } catch (error) {
      if (!(error instanceof NotOneGameError)) throw error;
      created.slots.push({ id: error.seasonSlotId, label: `not one game (${candidate})`, sportLeagueId: candidate });
      console.log(`[screens ${runId}] sport league ${candidate} skipped: ${error.message}`);
    }
  }
  if (!built) throw new Error('no sport league offering the most contest types releases one game on each row\'s slot');
  const { sportLeagueId, chosen, skipped, eventByDefinition } = built;

  const commissioner = await registerViewer(api, runId, 'commissioner');
  const member = await registerViewer(api, runId, 'member');
  const rows: Row[] = [];
  for (const [index, [contestType, template]] of [...chosen].entries()) {
    const leagueCode = e2eLeagueCode(String.fromCharCode(65 + index), runId);
    created.leagueCodes.push(leagueCode);
    // Named in words: an enum code shown as text is what the screens are checked for.
    const rowName = e2eName(`Screens ${contestType.toLowerCase().replaceAll('_', ' ')}`, runId);
    const { league } = await commissioner.call<{ league: { id: string } }>('post', '/api/v1/leagues/', { name: rowName, leagueCode });
    const { invitation } = await commissioner.call<{ invitation: { inviteCode: string } }>('post', `/api/v1/leagues/${league.id}/invite-link`, {});
    await member.call('post', '/api/v1/invitations/accept', { inviteCode: invitation.inviteCode });
    const event = eventByDefinition.get(eventDefinitionOf(template));
    if (!event) throw new Error(`no event plays ${template.templateKey}'s slot`);
    const contestId = await createContestOn(commissioner.call, api, adminHeaders, { leagueId: league.id, template, event, name: rowName });
    rows.push({ contestType, template, leagueId: league.id, leagueCode, contestId, event });
  }

  world = {
    runId,
    sportLeagueId,
    rows,
    skipped,
    events: [...eventByDefinition.values()],
    admin: adminCall,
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
  return { isCommissioner: viewer.role === 'commissioner', contest, managed, squares, room };
}

/** The API's answers an action rule reads, for a failure message. */
function describeReads({ contest, managed, squares, room }: ViewerReads): string {
  return JSON.stringify({
    status: contest?.status ?? managed?.status ?? null,
    canEnter: contest?.canEnter,
    canWithdraw: contest?.canWithdraw,
    membersPick: contest?.membersPick,
    isPickingOver: contest?.isPickingOver,
    myEntries: contest?.myEntryIds?.length,
    openPickSlotId: contest?.openPickSlotId ?? null,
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

/** Every row's screens, for every viewer, against what the API answers that viewer. */
async function checkEveryRow(state: World, when: string) {
  for (const row of state.rows) {
    for (const viewer of state.viewers) {
      await test.step(`${row.contestType}, ${when}, as the ${viewer.role}`, async () => {
        const reads = await readAsViewer(viewer, row);
        for (const screen of screensOf(viewer, row, reads)) {
          await openHealthyScreen(viewer.page, screen.path, screen.landmarks);
          expect.soft(
            await offeredActions(viewer.page),
            `${row.contestType} ${screen.surface} as the ${viewer.role} ${when}: the actions offered are the ones the API allows (${describeReads(reads)})`,
          ).toEqual(allowedActions(screen.surface, reads));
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
      timeout: 60_000,
    }).toBe(status);
  }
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
    for (const event of state.events) await startGame(state.admin, event);
  },
  COMPLETED: async (state) => {
    for (const event of state.events) await finishGame(state.admin, event);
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
    // Each status is a step, not a test, so a screen that fails in one still lets the next run.
    for (const status of STATUSES) {
      await test.step(`${status}: every row's screens`, async () => {
        await MOVE_TO[status](state);
        await waitForStatus(state, status);
        await checkEveryRow(state, status === 'OPEN' ? 'open, nobody entered' : status.toLowerCase());
        if (status === 'OPEN') {
          // A team at its entry limit is offered no new entry, which only the API knows (#2633).
          const member = state.viewers.find((viewer) => viewer.role === 'member');
          for (const row of state.rows) await member?.call('post', `/api/v1/contests/${row.contestId}/entries/me`, {});
          await checkEveryRow(state, 'open, the member entered');
        }
      });
    }
  } finally {
    await api.dispose();
  }
});

/**
 * One league's rows and events: the template each served contest type starts from in the league,
 * and one released game event per slot those templates play, shared by every row that plays it.
 * Throws `NotOneGameError` when a slot's event releases other than one game.
 */
async function buildLeagueEvents(
  adminCall: Call,
  api: APIRequestContext,
  adminHeaders: AuthHeaders,
  templates: readonly ContestConfigTemplateDto[],
  sportLeagueId: string,
  runId: string,
) {
  const skipped = new Map<string, string>();
  const chosen = new Map<string, ContestConfigTemplateDto>();
  for (const contestType of CONTEST_TYPES) {
    const template = templateFor(templates, sportLeagueId, contestType);
    if (template) {
      chosen.set(contestType, template);
    } else if (templates.some((candidate) => candidate.contestType === contestType)) {
      throw new Error(`${contestType} is served, but not by the sport league offering the most types: give the spec a second league`);
    } else {
      skipped.set(contestType, `the API serves no ${contestType} template on this stack`);
    }
  }
  console.log(`[screens ${runId}] sport league ${sportLeagueId}; rows ${[...chosen.keys()].join(', ')}; skipped ${[...skipped.keys()].join(', ') || 'none'}`);

  // One event per slot the rows' templates play, shared by every row that plays it, between two of
  // the league's teams with players where it has any, so a row that picks players has a field.
  const teamIds = await rosteredTeams(adminCall, sportLeagueId);
  const eventByDefinition = new Map<string, WorldEvent>();
  for (const template of chosen.values()) {
    const definitionId = eventDefinitionOf(template);
    if (eventByDefinition.has(definitionId)) continue;
    const label = e2eName(`Screens Game ${eventByDefinition.size + 1}`, runId);
    const event = await buildGameEvent(adminCall, api, adminHeaders, {
      sportLeagueId,
      slotDefinitionId: definitionId,
      label,
      teamNamePrefix: e2eName(`Screens ${eventByDefinition.size + 1}`, runId),
      startsAt: KICKOFF,
      teamIds,
    });
    created.slots.push({ id: event.seasonSlotId, label, sportLeagueId });
    eventByDefinition.set(definitionId, event);
  }

  return { sportLeagueId, chosen, skipped, eventByDefinition };
}
