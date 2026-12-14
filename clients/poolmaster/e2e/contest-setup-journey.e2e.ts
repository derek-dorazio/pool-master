import { expect, test, type APIRequestContext } from '@playwright/test';
import { ContestDtoSchema } from '@poolmaster/shared/dto';
import type { ContestConfigTemplateDto } from '@poolmaster/shared/generated/hey-api';
import { adminApiHeaders, attempt, type AuthHeaders, type Log } from './helpers/admin-api';
import { logOut, readAdminCredentials, type AdminCredentials } from './helpers/admin-session';
import { submitAndRead } from './helpers/browser-writes';
import {
  FIELD_SIZE,
  buildGameEvent,
  eventDefinitionOf,
  servedTemplates,
  signedCalls,
  templateFor,
  widestSportLeague,
  type WorldEvent,
} from './helpers/contest-type-world';
import { removeLeague, removePlayers, removeTestSlot, removeUser } from './helpers/journey-teardown';
import { openHealthyScreen } from './helpers/screen-actions';
import { e2eEmail, e2eLeagueCode, e2eName, e2eUsername, newRunId } from './helpers/test-marker';
import { registerFreshUser, type FreshUser } from './helpers/user-session';

/**
 * Move A — every contest type the API serves is set up through the screens a commissioner uses:
 * Create contest (the event, the format, a name; the format's own rules left as the template
 * gives them), then Open. A member then joins by the league's link and finds each contest open,
 * offering the way in the API allows (pick, or join the draw).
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

const CONTEST_TYPES = ContestDtoSchema.shape.contestType.options;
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
const created: { runId?: string; sportLeagueId?: string; slots: Array<{ id: string; label: string }>; users: Array<{ username: string; email: string }> } = {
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
      await attempt(log, `test slot "${slot.label}"`, () => removeTestSlot(api, headers, created.sportLeagueId ?? '', slot.id, slot.label, log));
    }
    await attempt(log, 'teams', () => removePlayers(api, headers, e2eName('Setup', runId), log));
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
    const sportLeagueId = widestSportLeague(templates);
    created.sportLeagueId = sportLeagueId;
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
        created.slots.push({ id: event.seasonSlotId, label });
        eventByDefinition.set(definitionId, event);
      }
      // Named in words: the contest's own screens are checked for enum codes shown as text.
      rows.push({ contestType, template, event, contestName: e2eName(`Setup ${contestType.toLowerCase().replaceAll('_', ' ')}`, runId) });
    }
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
    const created = await submitAndRead<{ league: { id: string } }>(page, 'create-league-submit', 'POST', '/api/v1/leagues');
    state.leagueId = created.league.id;
    await expect(page.getByTestId('league-home')).toBeVisible();
  });

  for (const row of state.rows) {
    await test.step(`${row.contestType}: choose the event and the format, name it, and create it`, async () => {
      await page.goto(`/league/${state.leagueCode}/admin/contests/new`);
      await expect(page.getByTestId('create-contest-page')).toBeVisible();
      // The sport choice shows only when events of two sports are open.
      const sport = page.getByTestId(`contest-sport-${state.sport}`);
      if (await sport.isVisible()) await sport.click();
      const event = page.getByTestId(`contest-event-${row.event.eventId}`);
      await event.click();
      await expect(event).toBeChecked();
      await page.getByTestId(`contest-format-${row.contestType}`).click();
      await expect(page.getByTestId(`contest-format-${row.contestType}`)).toBeChecked();
      for (const testId of FIELD_COUNT_INPUTS) {
        const input = page.getByTestId(testId);
        if ((await input.count()) > 0 && Number(await input.inputValue()) > FIELD_SIZE) await input.fill(String(FIELD_SIZE));
      }
      await page.getByTestId('contest-name').fill(row.contestName);
      await expect(page.getByTestId('contest-rules-error'), `${row.contestType} takes its rules sized to the field`).toHaveCount(0);
      const created = await submitAndRead<{ contest: { id: string; contestType: string; status: string } }>(
        page,
        'create-contest-submit',
        'POST',
        `/api/v1/leagues/${state.leagueId}/contests`,
      );
      expect(created.contest.contestType).toBe(row.contestType);
      expect(created.contest.status).toBe('DRAFT');
      row.contestId = created.contest.id;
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
    const created = await submitAndRead<{ invitation: { inviteCode: string } }>(page, 'league-create-join-url', 'POST', `/api/v1/leagues/${state.leagueId}/invite-link`);
    const joinUrl = page.getByTestId('league-join-url');
    await expect(joinUrl).toHaveValue(new RegExp(`/invite/${created.invitation.inviteCode}$`));
    state.joinUrl = await joinUrl.inputValue();
    await logOut(page);
  });
});

test('act 3: a new member joins by the link and finds every contest open, each offering the way in the API allows', async ({ page }) => {
  test.setTimeout(180_000);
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
    await test.step(`${row.contestType}: the contest page is healthy and offers the entry action the API allows`, async () => {
      const contestPath = `/league/${state.leagueCode}/contests/${row.contestId}`;
      await openHealthyScreen(page, contestPath, ['contest-page-header', 'contest-leaderboard-header']);
      // The member's own read, signed by the page's session, says what the screen may offer.
      const answer = await page.request.get(`/api/v1/contests/${row.contestId}`);
      expect(answer.ok(), `GET the ${row.contestType} contest as the member answered ${answer.status()}`).toBe(true);
      const { contest } = (await answer.json()) as { contest: { status: string; canEnter: boolean; membersPick: boolean } };
      expect(contest.status).toBe('OPEN');
      expect(contest.canEnter, `${row.contestType} takes the member's entry`).toBe(true);
      await expect(page.locator(`[data-action="${contest.membersPick ? 'make-picks' : 'join-draw'}"]`).first()).toBeVisible();
    });
  }
});
