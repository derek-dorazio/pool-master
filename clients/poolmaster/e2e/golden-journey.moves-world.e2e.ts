import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import {
  adminSignIn,
  logOut,
  readAdminCredentials,
  type AdminCredentials,
} from './helpers/admin-session';
import { expectOk } from './helpers/admin-api';
import { closeFieldParticipant, openFieldParticipant } from './helpers/event-field';
import { readCsrfToken, shownJoinUrl, submitAndRead } from './helpers/browser-writes';
import { entrySlotRoute, lowestTiebreaker, openLineupTiers } from './helpers/entry-slots';
import { readOpenedLineup } from './helpers/opened-lineup';
import { removeJourneyRun, type JourneyRun } from './helpers/journey-teardown';
import { goldenEventName, loadedEvent, playLoadedSet, refusedRows, scoresDueOf, setOf } from './helpers/loaded-world';
import { chooseTeamIcon } from './helpers/team-icon';
import { generatePassword, registerFreshUser } from './helpers/user-session';
import { newRunId, e2eName, e2eEmail, e2eUsername, e2eLeagueCode } from './helpers/test-marker';

/**
 * #84, #280 — the golden journey (plans/130 §"Phase 2 — the journey suite", deleted:
 * `git show 392c725:plans/130-e2e-browser-suite-evaluation.md`): the root admin
 * builds a golf catalog (act 1), a brand-new commissioner runs a league and a contest on it
 * (act 2), a brand-new member joins by invite link and enters (act 3), the root admin scores the
 * event and reads every role's writes back (act 4), further rounds of scores move the contest
 * leaderboard (act 5, #326), and completing the event settles the contest (act 6). Acts 4-6 also
 * keep the leaderboard page open across each change and assert it follows without a reload
 * (#362).
 *
 * Shape: one `test()` per act in a serial file. Serial mode keeps every act in one worker, in
 * order, so act 1's ids reach the later acts through module state rather than by re-creating the
 * catalog, and a failure skips the acts after it. The HTML report names the failing act in the test
 * title and the failing stage in its steps. Acts 1-3 share a describe only to group them in the
 * report.
 *
 * It runs before merge on the local stack only, never against a deployed site: it moves the loaded
 * world, which the deploy gate never does (`rules/testing-rules.md` §6, #3951). Still:
 *
 * - every name it creates carries a per-attempt run id, so two runs never touch each other's
 *   rows and anything left behind is identifiable;
 * - it asserts only the presence of what this run created, never a count or an absence of
 *   anything else;
 * - teardown removes every attempt's data in `afterAll`, whatever the attempt's outcome.
 *
 * The member joins by invite link, not by email: `POST /leagues/:id/invite-link` returns the code
 * in its body, and QA's SES has no inbox the suite can read.
 */

/** The loaded tournament the journey plays, named by its one setting (`helpers/loaded-world.ts`). */
const GOLDEN_EVENT = goldenEventName();

/** What each act hands the next. Filled in as the acts run; a later act asserts what it reads. */
type JourneyState = {
  run: JourneyRun;
  tourId?: string;
  eventId?: string;
  eventName?: string;
  /** Whole dollars: the cap of every budget contest on the tournament, which its pricing states. */
  salaryCap?: number;
  /** #93 — the budget roster act 3 builds over the cap, and the one swap that brings it under. */
  budgetPlan?: BudgetPlan;
  /** The tournament's year: its contest's season, so the year of the tour's cup (#841). */
  /** The championship year of the Season the tournament went in: the year its cup is in. */
  championshipYear?: number;
  /** One golfer of each tier, in tier order: the tiered entry's picks. */
  fieldEntryIds?: string[];
  commissionerId?: string;
  leagueId?: string;
  contestId?: string;
  joinUrl?: string;
  memberId?: string;
  entryId?: string;
  /** #93 — the budget contest act 2 opens beside the tiered one, and the member's entry in it. */
  budgetContestId?: string;
  budgetEntryId?: string;
};

/** How many golfers the budget contest picks: its prices are this size's own (#4428). */
const BUDGET_ROSTER_SIZE = 4;

/**
 * #93 — a budget roster over the cap and a swap that brings it under, read from the contest's own
 * prices: the two dearest golfers and the cheapest to fill the roster, then the dearest swapped for
 * the next cheapest. Throws when the prices do not allow it.
 */
type BudgetPlan = { over: string[]; swapOut: string; swapIn: string };

function budgetPlanOf(field: ReadonlyArray<{ id: string; price: number }>, salaryCap: number): BudgetPlan {
  const [dearest, second, ...rest] = [...field].sort((left, right) => right.price - left.price);
  const [swapIn, ...cheapest] = rest.slice(-(BUDGET_ROSTER_SIZE - 1));
  const over = [dearest, second, ...cheapest];
  const total = over.reduce((sum, golfer) => sum + golfer.price, 0);
  if (total <= salaryCap || total - dearest.price + swapIn.price > salaryCap) {
    throw new Error(`the two dearest golfers and the cheapest cost ${dollars(total)}, which one swap does not bring under the ${dollars(salaryCap)} cap`);
  }
  return { over: over.map((golfer) => golfer.id), swapOut: dearest.id, swapIn: swapIn.id };
}

// Serial: one worker runs the acts in order and shares this module's state between them. A retry
// re-runs the whole file in a fresh worker, which re-imports the module and so starts clean.
test.describe.configure({ mode: 'serial' });
// An action on a control that never becomes actionable (a missing option, a disabled save)
// fails its own step instead of waiting out the act's timeout.
test.use({ actionTimeout: 20_000 });

let admin: AdminCredentials | undefined;
let journey: JourneyState | undefined;
// Every attempt this worker made, recorded before its first write: each one is torn down,
// success or not, by this worker's `afterAll`.
const runs: JourneyRun[] = [];

test.afterAll(async ({ playwright }, testInfo) => {
  if (!admin || runs.length === 0) {
    return;
  }

  let api: APIRequestContext | undefined;
  try {
    // Built inside the try, so a failure constructing it still reaches the finally.
    api = await playwright.request.newContext({
      baseURL: testInfo.project.use.baseURL,
    });
    for (const run of runs) {
      try {
        await removeJourneyRun(api, admin, run);
      } catch (error) {
        // Teardown is not the thing under test: report what was left, never fail the test.
        console.error(`[teardown ${run.runId}] aborted, run data may remain:`, error);
      }
    }
  } catch (error) {
    console.error('[teardown] could not start; every attempt of this worker may remain:', error);
  } finally {
    await api?.dispose();
  }
});

function requireJourney(): Required<JourneyState> {
  if (!journey) {
    throw new Error('act 1 did not record this attempt; the later acts have nothing to consume');
  }
  return journey as Required<JourneyState>;
}

test.describe('the member journey, acts 1-3', () => {
  test('act 1: the root admin finds the loaded golf tournament released for contests, its field tiered and priced, and its tiers locked', async ({ page }) => {
    test.setTimeout(180_000);
    const credentials = readAdminCredentials();
    admin = credentials;

    // Inside the test body, not at module load: a retry re-imports this module in a new worker
    // and must get its own id rather than collide with its first attempt.
    const runId = newRunId();
    const run: JourneyRun = {
      runId,
      // RFC 2606 reserves .invalid, so nothing sent to these can reach a real mailbox.
      commissioner: {
        username: e2eUsername('c', runId),
        email: e2eEmail('c', runId),
        firstName: 'E2E',
        lastName: `Commissioner ${runId}`,
      },
      member: {
        username: e2eUsername('m', runId),
        email: e2eEmail('m', runId),
        firstName: 'E2E',
        lastName: `Member ${runId}`,
      },
      leagueName: e2eName('League', runId),
      leagueCode: e2eLeagueCode('', runId),
      contestName: e2eName('Pick Six', runId),
      squadName: e2eName('Squad', runId),
    };
    // Recorded before anything is created, so a failure on the first write is still torn down.
    runs.push(run);
    journey = { run };
    console.log(
      `[journey ${runId}] league=${run.leagueCode} `
      + `users=${run.commissioner.username},${run.member.username}`,
    );

    await test.step('root admin signs in', async () => {
      await adminSignIn(page, credentials);
    });

    await test.step('the manage pages load without an error state', async () => {
      await expect(page.getByTestId('account-menu-trigger')).toBeVisible();
      await page.goto('/manage');
      // Manage opens on Findings (#3308), its Open tab; Starting soon is its second tab.
      await expect(page).toHaveURL(/\/manage\/findings(\?.*)?$/);
      await expect(page.getByTestId('root-admin-manage-menu-findings')).toBeVisible();
      await expect(page.getByTestId('root-admin-sync-findings-table')).toBeVisible();
      await expect(page.getByRole('alert')).toHaveCount(0);
      await page.getByTestId('root-admin-findings-tab-starting-soon').click();
      await expect(page).toHaveURL(/\/manage\/findings\/starting-soon(\?.*)?$/);
      await expect(page.getByTestId('root-admin-starting-soon-table')).toBeVisible();
      await expect(page.getByRole('alert')).toHaveCount(0);
      await page.getByTestId('root-admin-manage-menu-sports').click();
      await expect(page.getByTestId('root-admin-sports-table')).toBeVisible();
      await expectListPageLoaded(page, '/manage/customers/leagues', 'root-admin-customer-leagues', 'root-admin-customer-leagues-table');
      await expectListPageLoaded(page, '/manage/customers/users', 'root-admin-customer-users', 'root-admin-customer-users-table');
      await expectListPageLoaded(page, '/manage/plans', 'root-admin-plans-page', 'root-admin-plans-caps');
    });

    const tournament = await test.step('find the loaded tournament, and its tour on the Sports page', async () => {
      const event = await loadedEvent(page.request, {}, GOLDEN_EVENT);
      // Released as it loaded: a released tournament that has not started is scheduled.
      expect(event.status).toBe('SCHEDULED');
      await page.goto('/manage/sports');
      await expect(page.getByTestId(`root-admin-sports-row-${event.sportLeagueId}`)).toBeVisible();
      return event;
    });
    if (tournament.name === null) throw new Error('the loaded tournament has no name');
    journey.tourId = tournament.sportLeagueId;
    journey.eventId = tournament.id;
    journey.eventName = tournament.name;
    const eventId = tournament.id;

    const read = await test.step('read the field: one golfer from each tier, best ranked first, and the salary cap it is priced under', async () => {
      const { event } = (await (await expectOk(page.request.get(`/api/v1/events/${eventId}`), 'read the tournament')).json()) as {
        event: { championshipYear: number; salaryCap: number | null };
      };
      if (event.salaryCap === null) throw new Error('the loaded tournament is not priced');
      const { participants } = (await (await expectOk(page.request.get(`/api/v1/events/${eventId}/participants`), 'read the field')).json()) as {
        participants: Array<{ id: string; status: string; valuation: { sportEventTierId: string | null; tierOrderIndex: number | null } | null }>;
      };
      const valued = participants.flatMap((row) => (
        row.status === 'ACTIVE' && row.valuation?.sportEventTierId && row.valuation.tierOrderIndex !== null
          ? [{ id: row.id, tierId: row.valuation.sportEventTierId, order: row.valuation.tierOrderIndex }]
          : []
      )).sort((left, right) => left.order - right.order);
      // Tiers in the field's order, each by its best-ranked golfer: the builder opens them in this order.
      const tierHeads = [...new Map(valued.map((row) => [row.tierId, row] as const)).values()].sort((left, right) => left.order - right.order);
      return {
        championshipYear: event.championshipYear,
        salaryCap: event.salaryCap,
        fieldEntryIds: tierHeads.map((row) => row.id),
      };
    });
    Object.assign(journey, read);

    const [firstFieldEntryId] = read.fieldEntryIds;
    await test.step('the tournament is released for contests, and its automatic tiers are locked', async () => {
      await page.goto(`/manage/sports/golf/events/${eventId}`);
      await expect(page.getByTestId('root-admin-event-release-chip')).toHaveCount(0);
      // Released, automatic tiers leave the Field section and a golfer's tier is no longer editable.
      await page.goto(`/manage/sports/golf/events/${eventId}/field`);
      await expect(page.getByTestId(`root-admin-event-field-row-${firstFieldEntryId}`)).toBeVisible();
      await expect(page.getByTestId('root-admin-tier-auto-tiers')).toHaveCount(0);
      await openFieldParticipant(page, firstFieldEntryId);
      await page.getByTestId('root-admin-event-participant-dialog-edit').click();
      await expect(page.getByTestId('root-admin-event-participant-dialog-edit-tier')).toHaveCount(0);
      await page.getByTestId('root-admin-event-participant-dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
      await closeFieldParticipant(page);
    });

    await test.step('root admin logs out', async () => {
      await logOut(page);
    });
  });

  test('act 2: a new commissioner creates a league, a tiered and a budget contest on the catalog, opens them to the league, then hands out a join link', async ({ page }) => {
    test.setTimeout(120_000);
    const state = requireJourney();
    const { run } = state;

    await test.step('a fresh commissioner registers', async () => {
      await page.goto('/');
      await page.getByTestId('auth-mode-register').click();
      state.commissionerId = await registerFreshUser(page, run.commissioner, generatePassword());
      await expect(page.getByTestId('authenticated-landing')).toBeVisible();
    });

    await test.step('create a league from the welcome page', async () => {
      await page.getByTestId('welcome-create-league').click();
      // Code before name: leaving the name field suggests a code from it, and that suggestion
      // lands after a fill that moved focus away. Typing the code first marks it user-edited,
      // so no suggestion ever replaces it.
      await page.getByTestId('create-league-code').fill(run.leagueCode);
      await page.getByTestId('create-league-name').fill(run.leagueName);
      await page.getByTestId('create-league-description').fill(`Golden journey run ${run.runId}`);
      const created = await submitAndRead<{ league: { id: string; leagueCode: string } }>(
        page,
        'create-league-submit',
        'POST',
        '/api/v1/leagues',
      );
      expect(created.league.leagueCode).toBe(run.leagueCode);
      state.leagueId = created.league.id;
      await expect(page.getByTestId('league-home')).toBeVisible();
      await expect(page.getByTestId('league-home-identity-name')).toHaveText(run.leagueName);
    });

    await test.step('create a contest on act 1\'s tournament: one pick per tier, counted 4, one entry per member', async () => {
      // Contest setup lives in Commissioner tools, reached from the league menu.
      await page.getByTestId('league-menu-commissioner-tools').click();
      await page.getByTestId('commissioner-tools-menu-contests').click();
      await expect(page.getByTestId('manage-contests')).toBeVisible();
      await page.getByTestId('manage-contests-create').click();
      await expect(page.getByTestId('create-contest-list-page')).toBeVisible();
      // The list opens on the first sport league in the menu; the run's tour is chosen as a
      // contest types link names it. The list holds every event of the tour ready for contests,
      // QA's whole catalog included, so the run's own tournament is chosen by its id and name.
      await page.goto(`/league/${run.leagueCode}/admin/contests/new?sportLeague=${state.tourId}`);
      const eventChoice = page.getByTestId(`create-contest-event-${state.eventId}`);
      await expect(eventChoice).toContainText(state.eventName);
      // The tournament's Tiered picture opens its Set up page on that format.
      await page.getByTestId(`create-contest-event-${state.eventId}-TIERED`).click();
      await expect(page.getByTestId('create-contest-page')).toBeVisible();
      await expect(page.getByTestId('contest-format-TIERED')).toHaveAttribute('aria-current', 'true');
      // The page names the contest for the event once it is chosen; the run's name replaces that.
      await expect(page.getByTestId('create-contest-name')).not.toHaveValue('');
      await page.getByTestId('create-contest-name').fill(run.contestName);
      await expect(page.getByTestId('create-contest-name')).toHaveValue(run.contestName);
      await page.getByTestId('create-contest-maxEntriesPerSquad').fill('1');
      await page.getByTestId('create-contest-picksPerTier').fill('1');
      await page.getByTestId('create-contest-countedScores').fill('4');
      const created = await submitAndRead<{ contest: { id: string; name: string } }>(
        page,
        'create-contest-save',
        'POST',
        `/api/v1/leagues/${state.leagueId}/contests`,
      );
      expect(created.contest.name).toBe(run.contestName);
      state.contestId = created.contest.id;
    });

    await test.step('the new contest is a draft on its setup page, and its configuration still takes an edit', async () => {
      // #117 — create saves a draft and lands the commissioner on its setup page.
      await expect(page).toHaveURL(new RegExp(`/league/${run.leagueCode}/admin/contests/${state.contestId}$`));
      await expect(page.getByTestId('manage-contest-page')).toBeVisible();
      const managed = await readManagedContest(page, state.leagueId, state.contestId);
      expect(managed.contest.status).toBe('DRAFT');
      // The control for the lock below: the very same request, byte for byte, is accepted here
      // and refused once the contest is open, so the refusal can only be the release's doing.
      const accepted = await putContestConfigurationUnchanged(page, state.leagueId, state.contestId);
      expect(accepted.status, `PUT the contest configuration answered ${accepted.status}`).toBe(200);
    });

    await test.step('open the contest to the league, after which its configuration is locked', async () => {
      await page.getByTestId('contest-open-to-league').click();
      await expect(page.getByTestId('contest-open-to-league-dialog')).toBeVisible();
      const opened = await submitAndRead<{ contest: { status: string } }>(
        page,
        'contest-open-to-league-confirm',
        'POST',
        `/api/v1/leagues/${state.leagueId}/contest-management/contests/${state.contestId}/open`,
      );
      expect(opened.contest.status).toBe('OPEN');
      await expect(page.getByTestId('manage-contest-locked')).toBeVisible();
      await expect(page.getByTestId('contest-open-to-league')).toHaveCount(0);

      const refused = await putContestConfigurationUnchanged(page, state.leagueId, state.contestId);
      expect(refused.status, `PUT the contest configuration answered ${refused.status}`).toBe(409);
      // The documented code, not a generic failure. The sentence that comes with it is
      // deliberately not asserted: the code is the contract, the prose is not.
      expect(refused.errorCode).toBe('CONTEST_CONFIGURATION_LOCKED');
    });

    await test.step('the contest is on the board with no entries, and on League Home', async () => {
      await page.goto(`/league/${run.leagueCode}/contests/${state.contestId}`);
      await expect(page.getByTestId('contest-board')).toBeVisible();
      await expect(page.getByTestId('contest-board-header-name')).toHaveText(run.contestName);
      // The contest is this run's own and seconds old: zero entries is a fact about it, not
      // about anything else in the database. The new league is on its Premium gift, whose cap of
      // 100 entries per contest the board shows beside the count.
      await expect(page.getByTestId('contest-board-header-meta').getByText('0 of 100 entered', { exact: true })).toBeVisible();
      await page.goto(`/league/${run.leagueCode}`);
      await expect(page.getByTestId('league-home')).toBeVisible();
      // Open for entries, it is a hero; were three others ahead of it, a More contests row.
      await expect(
        page.getByTestId(`league-home-hero-${state.contestId}-name`).or(page.getByTestId(`league-home-contest-${state.contestId}`)),
      ).toContainText(run.contestName);
    });

    await test.step('create a budget contest on the same tournament, its roster under the tournament\'s salary cap, and open it', async () => {
      await page.goto(`/league/${run.leagueCode}/admin/contests/new/${state.eventId}`);
      await expect(page.getByTestId('create-contest-page')).toBeVisible();
      await page.getByTestId('contest-format-BUDGET_PICK').click();
      await expect(page.getByTestId('create-contest-part-1')).toContainText(`${dollars(state.salaryCap)} salary cap`);
      await page.getByTestId('create-contest-name').fill(e2eName('Budget', run.runId));
      await page.getByTestId('create-contest-rosterSize').fill(String(BUDGET_ROSTER_SIZE));
      await page.getByTestId('create-contest-countedScores').fill(String(BUDGET_ROSTER_SIZE));
      const created = await submitAndRead<{ contest: { id: string; contestType: string } }>(
        page,
        'create-contest-save',
        'POST',
        `/api/v1/leagues/${state.leagueId}/contests`,
      );
      expect(created.contest.contestType).toBe('BUDGET_PICK');
      state.budgetContestId = created.contest.id;

      await expect(page.getByTestId('manage-contest-page')).toBeVisible();
      await expect(page.getByTestId('manage-contest-rules')).toContainText(`${dollars(state.salaryCap)} salary cap`);
      await page.getByTestId('contest-open-to-league').click();
      const opened = await submitAndRead<{ contest: { status: string } }>(
        page,
        'contest-open-to-league-confirm',
        'POST',
        `/api/v1/leagues/${state.leagueId}/contest-management/contests/${state.budgetContestId}/open`,
      );
      expect(opened.contest.status).toBe('OPEN');

      // The prices this number of picks has, as the pick room shows them.
      const room = (await (await expectOk(page.request.get(`/api/v1/selections/${state.budgetContestId}`), 'read the budget contest\'s prices')).json()) as {
        selectionGroups: Array<{ participants: Array<{ sportEventParticipantId: string; price: number | null }> }>;
      };
      const priced = room.selectionGroups.flatMap((group) => group.participants.flatMap(({ sportEventParticipantId: id, price }) => (price === null ? [] : [{ id, price }])));
      state.budgetPlan = budgetPlanOf(priced, state.salaryCap);
    });

    await test.step('edit the league description', async () => {
      const description = `Edited by the commissioner, run ${run.runId}`;
      // Commissioner tools, reached from the league menu, holds the league's settings.
      await page.goto(`/league/${run.leagueCode}`);
      await page.getByTestId('league-menu-commissioner-tools').click();
      await page.getByTestId('league-settings-general-description').fill(description);
      const saved = await submitAndRead<{ league: { description: string | null } }>(
        page,
        'league-settings-general-save',
        'PUT',
        `/api/v1/leagues/${state.leagueId}/details`,
      );
      expect(saved.league.description).toBe(description);
      await expect(page.getByTestId('league-settings-page')).toBeVisible();
      await page.goto(`/league/${run.leagueCode}`);
      await expect(page.getByTestId('league-home-identity-description')).toHaveText(description);
    });

    await test.step('set the championship points table to Top ten', async () => {
      // The Championship settings page holds the points profile every cup and the championship score on.
      await page.goto(`/league/${run.leagueCode}/admin`);
      await page.getByTestId('commissioner-tools-settings-championships').click();
      await page.getByTestId('edit-championships-points-TOP_TEN').click();
      await expect(page.getByTestId('championship-points-preview-1st')).toContainText('25');
      const settings = await submitAndRead<{ league: { platformPointsProfileId: string } }>(
        page,
        'edit-championships-save',
        'PUT',
        `/api/v1/leagues/${state.leagueId}/championship-settings`,
      );
      expect(settings.league.platformPointsProfileId).toEqual(expect.any(String));
      await page.getByTestId('commissioner-tools-settings-championships').click();
      await expect(page.getByTestId('edit-championships-points-TOP_TEN')).toHaveAttribute('aria-checked', 'true');
    });

    await test.step('generate the join URL in Commissioner tools › Invites, and see it pending', async () => {
      // Inviting members lives in Commissioner tools, beside the invites still pending.
      await page.goto(`/league/${run.leagueCode}/admin/invites`);
      const created = await submitAndRead<{ invitation: { id: string; inviteCode: string } }>(
        page,
        'league-create-join-url',
        'POST',
        `/api/v1/leagues/${state.leagueId}/invite-link`,
      );
      // The hand-off to act 3: the string a commissioner would copy and send.
      state.joinUrl = await shownJoinUrl(page, created.invitation.inviteCode);
      await expect(page.getByTestId(`league-waiting-invites-row-${created.invitation.id}`)).toContainText('Join link');
    });

    await test.step('the commissioner logs out', async () => {
      await logOut(page);
    });
  });

  test('act 3: a new member joins by the link, submits an entry of one golfer per tier, and a budget entry once a swap brings it under the cap', async ({ page }) => {
    test.setTimeout(120_000);
    const state = requireJourney();
    const { run } = state;

    await test.step('open the join URL signed out and register through the invite', async () => {
      await page.goto(state.joinUrl);
      // Signed out, the invite page offers only sign-in or registration; registration carries
      // the invite path through and returns to it.
      await page.getByTestId('invite-create-account').click();
      state.memberId = await registerFreshUser(page, run.member, generatePassword());
      await expect(page.getByTestId('join-league-team-form')).toBeVisible();
    });

    await test.step('name the squad, pick an icon, and accept', async () => {
      await page.getByTestId('join-league-team-teamName').fill(run.squadName);
      await chooseTeamIcon(page, 'CAPTAIN_SMILE_OCEAN', 'join-league-team-teamIconKey');
      await page.getByTestId('join-league-team-save').click();
      await expect(page.getByTestId('league-home')).toBeVisible();
      await expect(page.getByTestId('league-home-identity-name')).toHaveText(run.leagueName);
      // The squad the acceptance created and renamed, read back as the member sees it.
      const squads = await page.request.get(`/api/v1/leagues/${state.leagueId}/squads/`);
      expect(squads.ok(), `GET the league's squads answered ${squads.status()}`).toBe(true);
      const { squads: list } = (await squads.json()) as {
        squads: { name: string; iconKey: string; members?: { userId: string }[] }[];
      };
      const mine = list.find((squad) => squad.members?.some((member) => member.userId === state.memberId));
      expect(mine?.name).toBe(run.squadName);
      expect(mine?.iconKey).toBe('CAPTAIN_SMILE_OCEAN');
    });

    await test.step('open the contest and create an entry', async () => {
      await page.goto(`/league/${run.leagueCode}/contests/${state.contestId}`);
      await expect(page.getByTestId('contest-board')).toBeVisible();
      const created = await submitAndRead<{ entry: { id: string } }>(
        page,
        'contest-board-create-entry',
        'POST',
        `/api/v1/contests/${state.contestId}/entries/me`,
      );
      state.entryId = created.entry.id;
      await expect(page.getByTestId('contest-entry-builder-heading')).toBeVisible();
    });

    await test.step('pick one golfer from each tier, set the tiebreaker, submit', async () => {
      // Each tier starts folded; opened, it is a list of its golfers.
      await openLineupTiers(page);
      for (const fieldEntryId of state.fieldEntryIds) {
        await expect(page.getByTestId(`contest-entry-participant-${fieldEntryId}`)).toBeVisible();
        await submitAndRead(
          page,
          `contest-entry-participant-${fieldEntryId}`,
          'PUT',
          `/api/v1/selections/${state.contestId}/entries/${state.entryId}/picks/${fieldEntryId}`,
        );
        await expect(page.getByTestId(`contest-entry-participant-${fieldEntryId}`)).toHaveAttribute('aria-pressed', 'true');
      }
      // Any value the room takes: the tiebreaker is required, its value is not under test.
      await page.getByTestId('contest-entry-finish-tiebreakerValue').fill(await lowestTiebreaker(page.request, state.contestId, state.entryId));
      // The button submits the entry with the tiebreaker, in one request (#481, #4313); only a submitted entry
      // counts on the leaderboard and at settlement, so wait for the submit itself.
      await submitAndRead(
        page,
        'contest-entry-finish-save',
        'POST',
        `${await entrySlotRoute(page.request, state.contestId, state.entryId, state.eventId)}/submit`,
      );
    });

    await test.step('the entry is on the board as the member\'s own', async () => {
      await expect(page.getByTestId('contest-board')).toBeVisible();
      await expect(page.getByTestId(`contest-board-entry-${state.entryId}`)).toBeVisible();
      await expect(page.getByTestId(`contest-board-entry-${state.entryId}`)).toHaveAttribute('data-mine', 'true');
      await expect(page.getByTestId(`contest-board-entry-status-${state.entryId}`)).toHaveText('Submitted');
    });

    await test.step('the entry page shows its picks', async () => {
      await page.getByTestId(`contest-board-edit-entry-${state.entryId}`).click();
      await expect(page.getByTestId('contest-entry-builder-heading')).toBeVisible();
      await expect(page.locator('[data-testid^="contest-entry-group-"]').first()).toBeVisible();
      await openLineupTiers(page);
      for (const fieldEntryId of state.fieldEntryIds) {
        await expect(page.getByTestId(`contest-entry-participant-${fieldEntryId}`)).toHaveAttribute('aria-pressed', 'true');
      }
    });

    await test.step('rename the submitted entry on its pick screen with Save, then find the new name on the contest page', async () => {
      const name = e2eName('Entry', run.runId);
      await page.getByTestId('contest-entry-finish-entryName').fill(name);
      const renamed = await submitAndRead<{ entry: { name: string } }>(
        page,
        'contest-entry-finish-save',
        'PATCH',
        `/api/v1/contests/${state.contestId}/entries/${state.entryId}`,
      );
      expect(renamed.entry.name).toBe(name);
      await page.goto(`/league/${run.leagueCode}/contests/${state.contestId}`);
      await expect(page.getByTestId('contest-board')).toBeVisible();
      await expect(page.getByTestId(`contest-board-entry-${state.entryId}`)).toContainText(name);
    });

    await test.step('enter the budget contest: three golfers over the cap cannot be submitted, a swap under it can', async () => {
      const budgetContestId = state.budgetContestId;
      const { over, swapOut, swapIn } = state.budgetPlan;
      await page.goto(`/league/${run.leagueCode}/contests/${budgetContestId}`);
      const created = await submitAndRead<{ entry: { id: string } }>(
        page,
        'contest-board-create-entry',
        'POST',
        `/api/v1/contests/${budgetContestId}/entries/me`,
      );
      state.budgetEntryId = created.entry.id;
      const budgetEntryId = created.entry.id;
      await expect(page.getByTestId('contest-entry-spend')).toBeVisible();

      for (const fieldEntryId of over) {
        await submitAndRead(page, `contest-entry-participant-${fieldEntryId}`, 'PUT', `/api/v1/selections/${budgetContestId}/entries/${budgetEntryId}/picks/${fieldEntryId}`);
        await expect(page.getByTestId(`contest-entry-participant-${fieldEntryId}`)).toHaveAttribute('aria-pressed', 'true');
      }
      // Over the cap the page shows the cap and a spend past it, and Submit is held with the reason, whatever the tiebreaker.
      await expect(page.getByTestId('contest-entry-salary-cap')).toHaveText(dollars(state.salaryCap));
      await expect(page.getByTestId('contest-entry-budget-remaining')).toContainText('-$');
      const tiebreaker = await lowestTiebreaker(page.request, budgetContestId, budgetEntryId);
      await page.getByTestId('contest-entry-finish-tiebreakerValue').fill(tiebreaker);
      await expect(page.getByTestId('contest-entry-finish-save')).toBeDisabled();
      await expect(page.getByTestId('contest-entry-finish-save')).toHaveAccessibleDescription('Your picks cost more than the salary cap. Remove one before you submit.');

      // The swap: tap the dearest golfer off, then add the next cheapest.
      await submitAndRead(page, `contest-entry-participant-${swapOut}`, 'DELETE', `/api/v1/selections/${budgetContestId}/entries/${budgetEntryId}/picks/${swapOut}`);
      await submitAndRead(page, `contest-entry-participant-${swapIn}`, 'PUT', `/api/v1/selections/${budgetContestId}/entries/${budgetEntryId}/picks/${swapIn}`);
      await expect(page.getByTestId('contest-entry-budget-remaining')).not.toContainText('-$');
      await page.getByTestId('contest-entry-finish-tiebreakerValue').fill(tiebreaker);
      await submitAndRead(
        page,
        'contest-entry-finish-save',
        'POST',
        `${await entrySlotRoute(page.request, budgetContestId, state.budgetEntryId, state.eventId)}/submit`,
      );
      await expect(page.getByTestId(`contest-board-entry-${state.budgetEntryId}`)).toBeVisible();
    });

    await test.step('change a preference on the account page', async () => {
      await page.goto('/my-account/preferences');
      await expect(page.getByTestId('my-account-preferences-page')).toBeVisible();
      await page.getByTestId('my-account-preferences-edit').click();
      await page.getByTestId('my-account-time-zone').selectOption('America/Chicago');
      await submitAndRead(page, 'my-account-preferences-save', 'PUT', '/api/v1/users/me/preferences');
      await expect(page.getByTestId('my-account-preferences-time-zone')).toHaveText(/Central \(Chicago\)/);
    });

    await test.step('open the league All years page', async () => {
      await page.goto(`/league/${run.leagueCode}/history`);
      await expect(page.getByTestId('all-years-page')).toBeVisible();
      // A failed read draws its error line as an alert.
      await expect(page.getByRole('alert')).toHaveCount(0);
    });

    await test.step('the member logs out', async () => {
      await logOut(page);
    });
  });
});

// Act 4 writes round scores and moves the event to IN_PROGRESS: the least reversible step in the
// journey, and one that activates the contest and mails its members.
test('act 4: the feed reports round 1, which starts the tournament, and the root admin reads every role\'s writes back', async ({ page }) => {
  // The contest page left open across the start waits until the start's jobs have run.
  test.setTimeout(240_000);
  const state = requireJourney();
  const { run } = state;
  const credentials = readAdminCredentials();

  await test.step('root admin signs in', async () => {
    await adminSignIn(page, credentials);
  });

  // #362 — opened before play, as a member watching for the start would have it. The contest is
  // still open, so its page lists the entries (#1739).
  const leaderboardTab = await test.step('open the contest page before the event starts: it lists the entries', async () => {
    const tab = await openLeaderboardTab(page, run.leagueCode, state.contestId);
    await expect(tab.getByTestId(`contest-board-entry-${state.entryId}`)).toBeVisible();
    await expect(tab.getByTestId('contest-leaderboard')).toHaveCount(0);
    await page.bringToFront();
    return tab;
  });

  await test.step('the feed reports round 1: its scores load, and the tournament is in progress', async () => {
    await playRound(1);
    await expect.poll(async () => eventStatusOf(page, state.eventId), { message: 'the tournament goes in progress once round 1 is reported', timeout: LIVE_PAGE_TIMEOUT_MS }).toBe('IN_PROGRESS');
  });

  await test.step('the contest page opened before the start turns into the leaderboard without a reload', async () => {
    // The browser reproduction of #362: before the fix this page kept the contest status it
    // loaded with and never fetched the leaderboard again. The play moves the start here from days
    // off, so the page learns of it as a member returning to the tab does (#4095). A headless tab
    // counts as looked at all along, so the return is told to it, until the start's jobs have run.
    await leaderboardTab.bringToFront();
    await expect(async () => {
      await leaderboardTab.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
      await expect(leaderboardTab.getByTestId(`contest-leaderboard-entry-${state.entryId}`)).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: LIVE_PAGE_TIMEOUT_MS });
    await expect(leaderboardTab.getByTestId('contest-board-entries')).toHaveCount(0);
    await leaderboardTab.close();
  });

  await test.step('the member\'s budget entry is on its contest\'s leaderboard', async () => {
    const tab = await openLeaderboardTab(page, run.leagueCode, state.budgetContestId);
    await expect(tab.getByTestId(`contest-leaderboard-entry-${state.budgetEntryId}`))
      .toBeVisible({ timeout: LIVE_PAGE_TIMEOUT_MS });
    await tab.close();
    await page.bringToFront();
  });

  await test.step('the member\'s picks are revealed on the contest page, now its leaderboard, and each carries a score', async () => {
    // This read checks every golfer has a round-1 score; the page then shows the entry's picks.
    const scored = (await readEventField(page, state.eventId)).filter(
      (participant) =>
        state.fieldEntryIds.includes(participant.id)
        && participant.rounds.some((round) => round.roundNumber === 1 && round.golf != null),
    );
    expect(scored.map((participant) => participant.id).sort()).toEqual([...state.fieldEntryIds].sort());

    await page.goto(`/league/${run.leagueCode}/contests/${state.contestId}`);
    // Every row starts closed; opening it reads the entry's picks.
    await page.getByTestId(`contest-leaderboard-entry-toggle-${state.entryId}`).click();
    const { picks } = await readOpenedLineup(page.request, state.contestId, state.entryId);
    expect(picks).toHaveLength(state.fieldEntryIds.length);
    for (const pick of picks) {
      await expect(page.getByTestId(`contest-leaderboard-pick-${state.entryId}-${pick.pickId}`)).toBeVisible();
    }

    // The opened row links to the entry's own page (#4105), which shows the same picks to anyone in the league, and where it stands.
    await page.getByTestId(`contest-leaderboard-entry-page-${state.entryId}`).click();
    await expect(page).toHaveURL(new RegExp(`/contests/${state.contestId}/entries/${state.entryId}$`));
    await expect(page.getByTestId('entry-result-place')).toHaveText(/^T?\d/);
    for (const pick of picks) {
      await expect(page.getByTestId(`contest-leaderboard-pick-${state.entryId}-${pick.pickId}`)).toBeVisible();
    }
  });

  await test.step('the new league and both new users are visible to the root admin', async () => {
    // Both Customers grids load every row and filter in the browser (#1883).
    await expectListPageLoaded(page, '/manage/customers/leagues', 'root-admin-customer-leagues', 'root-admin-customer-leagues-table');
    await filterGridText(page, 'root-admin-customer-leagues-filter-name', run.leagueName);
    await expect(page.getByTestId(`root-admin-customer-leagues-row-${state.leagueId}`)).toBeVisible();
    await expectListPageLoaded(page, '/manage/customers/users', 'root-admin-customer-users', 'root-admin-customer-users-table');
    // Both new users' last names carry the run id.
    await filterGridText(page, 'root-admin-customer-users-filter-name', run.runId);
    await expect(page.getByTestId(`root-admin-customer-users-row-${state.commissionerId}`)).toBeVisible();
    await expect(page.getByTestId(`root-admin-customer-users-row-${state.memberId}`)).toBeVisible();
  });

  await test.step('root admin logs out', async () => {
    await logOut(page);
  });
});

/** The rounds act 5 has the feed report, one at a time: the tournament's second and third. */
const ACT_5_ROUNDS = [2, 3] as const;

/**
 * The round act 5 corrects one golfer at a time in: the last one before the cut, which every
 * golfer in the field played, so a dropped pick that missed the cut still has it to correct.
 */
const CORRECTED_ROUND = 2;

/**
 * How far a one-golfer correction moves that golfer's round, in strokes. Applied as a penalty to
 * the entry's worst dropped pick (which stays dropped: it was already last) and as a gain to its
 * best counting pick (which stays counting: it was already first), so neither correction can
 * reshuffle the counting set it is meant to hold still.
 */
const CORRECTION_STROKES = 5;

// Act 5 writes round scores and drives event state, as act 4 does.
test('act 5: each round of scores moves the leaderboard, and only a counted pick\'s change moves an entry total', async ({ page }) => {
  test.setTimeout(240_000);
  const state = requireJourney();
  const { run } = state;
  const credentials = readAdminCredentials();

  await test.step('root admin signs in', async () => {
    await adminSignIn(page, credentials);
  });

  // #362 — left open for the whole act, so each round has to reach it by the page's own poll.
  const leaderboardTab = await test.step('open the leaderboard page on the round-1 standings', async () => {
    const tab = await openLeaderboardTab(page, run.leagueCode, state.contestId);
    await expect(tab.getByTestId(`contest-leaderboard-entry-${state.entryId}`)).toBeVisible();
    await page.bringToFront();
    return tab;
  });

  const afterRound1 = await test.step('the round-1 leaderboard act 4 left behind is the baseline', async () => {
    const read = await readContestLeaderboard(page, state);
    // Best-N-of-M has to be live for the asymmetry this act ends on to mean anything: a contest
    // that counted every pick could not drop one. Act 2 created it one pick per tier, counted 4.
    expect(read.countingRuleCount).toBeLessThan(state.fieldEntryIds.length);
    expect(read.entry.scoredPickCount).toBe(state.fieldEntryIds.length);
    expectCountingPicksExplainTheTotal(read);
    return read;
  });

  let previous = afterRound1;
  for (const round of ACT_5_ROUNDS) {
    const before = previous;
    previous = await test.step(`the feed reports round ${round}, and the leaderboard is no longer the one before it`, async () => {
      await playRound(round);
      const read = await readContestLeaderboardOnceRebuilt(page, state, (rebuilt) => {
        expectCountingPicksExplainTheTotal(rebuilt);
        // What a leaderboard that tracks scoring has to change when a round lands, none of it a
        // number this file chose: the entry's total and the order the field is placed in. The
        // field has the round for as many golfers as the set reports it for: after the cut, only
        // those who made it.
        expect(rebuilt.entry.total).not.toBe(before.entry.total);
        expect(rebuilt.placedOrder).not.toEqual(before.placedOrder);
        expect(golfersScoredIn(rebuilt, round)).toBe(golfersReportedFor(round));
      });
      // The entry's own rank has nowhere to move: it is the contest's only entry, so it is
      // first before and after. The ranks that do move are the field's, asserted through
      // `placedOrder` above. A second ranked entry needs a second squad and a second draft.
      expect(read.entry.position).toBe(1);

      // The page that was open before this round landed shows it without a reload. Presence
      // only: the arithmetic is asserted on the read above.
      // A pick that missed the cut has no later round to show.
      const played = read.entry.picks.filter((pick) => golferOn(read, pick.fieldEntryId).rounds.has(round));
      await expectLeaderboardPageShowsRound(leaderboardTab, state.entryId, played.map((pick) => pick.pickId), round);
      return read;
    });
  }
  const afterRound3 = previous;
  await leaderboardTab.close();

  const afterPenalty = await test.step('a penalty on a pick that does not count moves that golfer and not the entry total', async () => {
    const dropped = worstOf(afterRound3, afterRound3.entry.droppedIds);
    const scoreBefore = scoreOn(afterRound3, dropped);
    const delta = await correctOneGolfersRound(page, state.eventId, CORRECTED_ROUND, afterRound3, dropped, CORRECTION_STROKES);

    const read = await readContestLeaderboardOnceRebuilt(page, state, (rebuilt) => {
      // The write landed — the golfer's own event total moved by exactly the round's change …
      expect(scoreOn(rebuilt, dropped)).toBe(scoreBefore + delta);
    });
    expectCountingPicksExplainTheTotal(read);
    // … the pick it belongs to is still dropped, having only got worse …
    expect(read.entry.droppedIds).toContain(dropped);
    // … and the entry's total, and the four picks that make it, did not move at all.
    expect(read.entry.total).toBe(afterRound3.entry.total);
    expect(read.entry.countingIds).toEqual(afterRound3.entry.countingIds);
    expect(read.entry.scoredPickCount).toBe(afterRound3.entry.scoredPickCount);
    return read;
  });

  await test.step('the same correction on a pick that counts moves the entry total by exactly its change', async () => {
    const counting = bestOf(afterPenalty, afterPenalty.entry.countingIds);
    const scoreBefore = scoreOn(afterPenalty, counting);
    const delta = await correctOneGolfersRound(page, state.eventId, CORRECTED_ROUND, afterPenalty, counting, -CORRECTION_STROKES);

    const read = await readContestLeaderboardOnceRebuilt(page, state, (rebuilt) => {
      expect(scoreOn(rebuilt, counting)).toBe(scoreBefore + delta);
    });
    expectCountingPicksExplainTheTotal(read);
    expect(read.entry.countingIds).toContain(counting);
    // The asymmetry this act exists for: the same size of correction, on a pick that counts,
    // moves the entry's total by its own change and nothing else.
    expect(read.entry.total).toBe(expectTotal(afterPenalty) + delta);
  });

  await test.step('root admin logs out', async () => {
    await logOut(page);
  });
});

/**
 * The round that completes the card. Act 4 loaded round 1 and act 5 rounds 2 and 3, so on the
 * four-round tournament act 1 creates this is the one left — which act 6 reads off the event's
 * own schedule rather than trusting, and holds to exactly this round.
 */
const ACT_6_FINAL_ROUND = 4;

// Act 6 drives the event to a terminal status, which settles the contest and freezes its result
// for good.
test('act 6: completing the event settles the contest and freezes its standing at the last live reading', async ({ page }) => {
  test.setTimeout(240_000);
  const state = requireJourney();
  const { run } = state;
  const credentials = readAdminCredentials();

  await test.step('root admin signs in', async () => {
    await adminSignIn(page, credentials);
  });

  // #362 — left open across settlement, so the final result has to reach it by its own poll.
  const leaderboardTab = await test.step('open the leaderboard page while the contest is live', async () => {
    const tab = await openLeaderboardTab(page, run.leagueCode, state.contestId);
    await expect(tab.getByTestId(`contest-leaderboard-entry-${state.entryId}`)).toBeVisible();
    await expect(tab.getByTestId('contest-leaderboard-settled-note')).toHaveCount(0);
    await page.bringToFront();
    return tab;
  });

  await test.step('the Points race works out where the squads would stand if the live contest ended now, once asked', async () => {
    await page.goto(`/league/${run.leagueCode}/championships/${state.championshipYear}/race/${state.tourId}`);
    await expect(page.getByTestId('cup-standings')).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'If it ended now' })).toHaveCount(0);
    await page.getByTestId('cup-projection-show').click();
    await expect(page.getByTestId('cup-projection-as-of')).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'If it ended now' })).toBeVisible();
  });

  await test.step(`the card is short exactly round ${ACT_6_FINAL_ROUND}`, async () => {
    // Which rounds are outstanding comes from the event's own schedule, not from a count this
    // file knows — and is then held to the single round this act has a plan for. If act 5 ever
    // stops leaving exactly one round unscored, this fails here rather than quietly going on to
    // "complete" a card that is still short.
    const scheduled = await readScheduledRoundNumbers(page, state.eventId);
    const read = await readContestLeaderboard(page, state);
    // A round is short while fewer golfers have it than the set reports: after the cut, only
    // those who made it play on.
    const unscored = scheduled.filter((roundNumber) => golfersScoredIn(read, roundNumber) < golfersReportedFor(roundNumber));
    expect(unscored).toEqual([ACT_6_FINAL_ROUND]);
  });

  await test.step(`the feed reports round ${ACT_6_FINAL_ROUND}, and every scheduled round has a score for every golfer the feed reports it for`, async () => {
    await playRound(ACT_6_FINAL_ROUND);

    // A complete card, stated as the event states it: every scheduled round scored for every
    // golfer the set reports it for.
    const scheduled = await readScheduledRoundNumbers(page, state.eventId);
    await readContestLeaderboardOnceRebuilt(page, state, (read) => {
      for (const roundNumber of scheduled) {
        expect(golfersScoredIn(read, roundNumber), `round ${String(roundNumber)} is short`).toBe(golfersReportedFor(roundNumber));
      }
    });
  });

  const finalLive = await test.step('this is the last live leaderboard before completion', async () => {
    const read = await readContestLeaderboard(page, state);
    expectCountingPicksExplainTheTotal(read);
    return read;
  });

  await test.step('the last round complete, the tournament completes and settles its contests', async () => {
    // There is no settle operation to call: settlement is a consequence of the event reaching
    // COMPLETED (EventLifecycleService), which the feed's final round takes it to.
    await expect.poll(async () => eventStatusOf(page, state.eventId), { message: 'the tournament completes once its last round is reported', timeout: LIVE_PAGE_TIMEOUT_MS }).toBe('COMPLETED');
  });

  await test.step('the leaderboard page left open shows the final result without a reload', async () => {
    await leaderboardTab.bringToFront();
    await expect(leaderboardTab.getByTestId('contest-leaderboard-settled-note'))
      .toBeVisible({ timeout: LIVE_PAGE_TIMEOUT_MS });
    await expect(leaderboardTab.getByTestId(`contest-leaderboard-entry-${state.entryId}`)).toBeVisible();
    await leaderboardTab.close();
  });

  const settled = await test.step('the contest is settled, and its frozen standing is that last live reading', async () => {
    const managed = await readManagedContest(page, state.leagueId, state.contestId);
    expect(managed.contest.status).toBe('COMPLETED');

    const read = await readContestLeaderboard(page, state);
    // Settlement ranks with the same calculator over the same scores, so the standing it froze
    // has to be the live one it replaced — every field of it, not the total alone. None of these
    // is a number this file chose: each is the reading taken before the tournament completed.
    //
    // On their own these would also pass if settlement had silently written nothing, because the
    // leaderboard falls back to computing live for an entry with no frozen standing. Two things
    // rule that out: the contest reaching COMPLETED above, which settlement only does after
    // upserting the standings, and the late correction in the last step, which a live entry's
    // total would follow. Those two steps are this one's control.
    expect(read.entry.total).toBe(finalLive.entry.total);
    expect(read.entry.position).toBe(finalLive.entry.position);
    expect(read.entry.displayPosition).toBe(finalLive.entry.displayPosition);
    expect(read.countingRuleCount).toBe(finalLive.countingRuleCount);
    expect(read.entry.scoredPickCount).toBe(finalLive.entry.scoredPickCount);
    // Finalized: the entry carries a position rather than sitting unranked, and the picks still
    // explain the frozen total, because no score has moved since settlement read them.
    expect(read.entry.position).not.toBeNull();
    expect(read.entry.displayPosition).not.toBeNull();
    expectCountingPicksExplainTheTotal(read);
    return read;
  });

  await test.step('a pasted link to the settled entry opens its own page, with its place and its picks', async () => {
    const sharedTab = await page.context().newPage();
    await sharedTab.goto(`/league/${run.leagueCode}/contests/${state.contestId}/entries/${state.entryId}`);
    await expect(sharedTab.getByTestId('entry-result-place')).toHaveText(/^T?\d/);
    await expect(sharedTab.getByTestId('entry-standing-lineup').locator(`[data-testid^="contest-leaderboard-pick-${state.entryId}-"]`).first()).toBeVisible();
    await sharedTab.close();
  });

  await test.step('the settled contest counts in its tour\'s cup: the Points race lists it as final, and the member\'s squad has points', async () => {
    await page.goto(`/league/${run.leagueCode}/championships/${state.championshipYear}/race/${state.tourId}`);
    await expect(page.getByTestId('points-race')).toBeVisible();
    await expect(page.getByTestId(`cup-contest-${state.contestId}`)).toContainText('Final');
    await expect(page.getByTestId('cup-standings')).toBeVisible();
    await expect(page.getByTestId('cup-race-chart')).toBeVisible();
  });

  await test.step('the settled contest counts in its championship year\'s league championship', async () => {
    // Completing the tournament's slot finished its Season and its contest is final, so that year
    // may already be closed and Championships open on the next: read the contest's year itself.
    await page.goto(`/league/${run.leagueCode}/championships/${state.championshipYear}`);
    await expect(page.getByTestId('championship-summary')).toBeVisible();
    await expect(page.getByTestId('championship-progress')).toHaveText(/^[1-9]\d* contests? final$/);
    await expect(page.getByTestId('championship-standings')).toBeVisible();
  });

  await test.step('the member\'s team page opens the team\'s history, whose year lists the settled contest, another team is one pick away, and the address opens the same page on its own', async () => {
    const answer = await page.request.get(`/api/v1/leagues/${state.leagueId}/squads/`);
    expect(answer.ok(), `GET the league's squads answered ${answer.status()}`).toBe(true);
    const { squads } = (await answer.json()) as { squads: { id: string; name: string }[] };
    const teamId = squads.find((squad) => squad.name === run.squadName)?.id;
    const other = squads.find((squad) => squad.name !== run.squadName);
    await page.goto(`/league/${run.leagueCode}/teams/${teamId}`);
    await page.getByTestId('team-history-link').click();
    await expect(page.getByTestId('team-all-time-page')).toBeVisible();
    await expect(page.getByTestId('team-history-name')).toHaveText(run.squadName);
    await expect(page.getByTestId('team-history-trophy-case')).toBeVisible();
    await page.getByTestId(`team-history-year-${state.championshipYear}`).click();
    await expect(page.getByTestId('team-year')).toBeVisible();
    await expect(page.getByTestId(`team-year-contest-${state.contestId}`)).toBeVisible();
    const teamYearUrl = page.url();

    await page.getByTestId('team-history-picker').selectOption(String(other?.id));
    await expect(page).toHaveURL(new RegExp(`/championships/${state.championshipYear}/teams/${other?.id}$`));
    await expect(page.getByTestId('team-history-name')).toHaveText(String(other?.name));

    const sharedTab = await page.context().newPage();
    await sharedTab.goto(teamYearUrl);
    await expect(sharedTab.getByTestId('team-history-name')).toHaveText(run.squadName);
    await expect(sharedTab.getByTestId(`team-year-contest-${state.contestId}`)).toBeVisible();
    await sharedTab.close();
  });

  await test.step('a late score correction moves the golfer and leaves the settled standing alone', async () => {
    const counting = bestOf(settled, settled.entry.countingIds);
    const scoreBefore = scoreOn(settled, counting);
    const delta = await correctOneGolfersRound(
      page,
      state.eventId,
      // A round every golfer played: the best counting pick may still have missed the cut.
      CORRECTED_ROUND,
      settled,
      counting,
      -CORRECTION_STROKES,
    );

    const read = await readContestLeaderboardOnceRebuilt(page, state, (rebuilt) => {
      // Act 5 proved this correction, on a counting pick, moves a live entry's total by its own
      // change. The golfer's event total moves here too, so the write plainly landed …
      expect(scoreOn(rebuilt, counting)).toBe(scoreBefore + delta);
    });
    // … and the settled entry does not move at all. That is the freeze: a provider correction
    // arriving after the result was called cannot rewrite who won.
    expect(read.entry.total).toBe(settled.entry.total);
    expect(read.entry.position).toBe(settled.entry.position);
    expect(read.entry.displayPosition).toBe(settled.entry.displayPosition);
    // `expectCountingPicksExplainTheTotal` is deliberately NOT re-applied here. The per-pick rows
    // stay the live read's, so the live counting picks now sum to something the frozen total no
    // longer matches — that divergence is the freeze working, and asserting the invariant would
    // assert the freeze had failed.
  });

  await test.step('root admin logs out', async () => {
    await logOut(page);
  });
});

/**
 * #362 — how long a leaderboard page left open gets to catch up on its own: one 30-second poll of
 * the leaderboard, to see a new round or that the contest is final (which reads the contest
 * straight away, #4095), with room to spare. Comfortably over one interval rather than
 * a sleep.
 */
const LIVE_PAGE_TIMEOUT_MS = 75_000;

/**
 * Opens the contest's leaderboard page in a second tab of the same signed-in context, so the
 * admin tab can drive the event while this one is left alone. Nothing here reloads it; the
 * caller asserts what the page should show on arrival and brings the admin tab back.
 */
async function openLeaderboardTab(page: Page, leagueCode: string, contestId: string): Promise<Page> {
  const tab = await page.context().newPage();
  await tab.goto(`/league/${leagueCode}/contests/${contestId}`);
  return tab;
}

/** The open leaderboard page has picked up `round`, and shows the entry with that round scored on each pick. */
async function expectLeaderboardPageShowsRound(tab: Page, entryId: string, pickIds: string[], round: number) {
  await tab.bringToFront();
  await expect(tab.getByTestId(`contest-leaderboard-entry-${entryId}`)).toBeVisible();
  // Rows start closed; once opened, a row stays open and reads its own picks again as scores land.
  const toggle = tab.getByTestId(`contest-leaderboard-entry-toggle-${entryId}`);
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
    await toggle.click();
  }
  await expect(tab.getByTestId(`contest-leaderboard-round-header-${round}`))
    .toBeVisible({ timeout: LIVE_PAGE_TIMEOUT_MS });
  for (const pickId of pickIds) {
    await expect(tab.getByTestId(`contest-leaderboard-pick-round-${entryId}-${pickId}-${round}`))
      .not.toHaveText('—', { timeout: LIVE_PAGE_TIMEOUT_MS });
  }
}

/** Opens a DataGrid column's filter by its funnel's test id, types the term and applies it. */
async function filterGridText(page: Page, filterTestId: string, term: string) {
  await page.getByTestId(filterTestId).click();
  await page.getByTestId(`${filterTestId}-term`).fill(term);
  await page.getByTestId(`${filterTestId}-apply`).click();
}

async function expectListPageLoaded(page: Page, path: string, landmark: string, table: string) {
  await page.goto(path);
  await expect(page.getByTestId(landmark)).toBeVisible();
  // The table renders only once the page's query has settled without an error, so the
  // absence check below cannot pass merely because the page is still loading.
  await expect(page.getByTestId(table)).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
}

/** Whole dollars as the screens write them, such as $50,000. */
function dollars(amount: number): string {
  return `$${amount.toLocaleString('en-US')}`;
}


/** A golfer of the event's field with their standing and rounds, as the root admin reads it. */
type FieldGolfer = {
  id: string;
  participant: { name: string };
  standing: { position: number | null; golf: { eventScoreToPar: number } | null } | null;
  rounds: Array<{ roundNumber: number; golf: { strokes: number; scoreToPar: number } | null }>;
};

async function readEventField(page: Page, eventId: string): Promise<FieldGolfer[]> {
  const { participants } = (await (await expectOk(page.request.get(`/api/v1/events/${eventId}/participants`), 'read the field')).json()) as { participants: FieldGolfer[] };
  return participants;
}

/** One read of the leaderboard, reduced to what act 5 compares between reads. */
type LeaderboardRead = {
  /** N, as the contest's counting rule publishes it. */
  countingRuleCount: number;
  /** The entry under test, as the leaderboard ranks it. */
  entry: {
    total: number | null;
    position: number | null;
    displayPosition: string | null;
    /** How many of its picks have a score yet. */
    scoredPickCount: number;
    /** Field-row ids of the picks that count toward the total, best first. */
    countingIds: string[];
    /** Field-row ids of the picks that are scored but dropped, best first. */
    droppedIds: string[];
    /**
     * Every pick: its own id, which the leaderboard page keys its rows by, its field row, and its
     * contest score, which counts a cut golfer's unplayed rounds as the contest says (#478).
     */
    picks: Array<{ pickId: string; fieldEntryId: string; score: number | null }>;
  };
  /** Every row of the event's field, by field-row id. */
  golfers: Map<string, {
    name: string;
    /** The golfer's event total under the contest's scoring definition; null while unscored. */
    score: number | null;
    position: number | null;
    rounds: Map<number, { strokes: number; scoreToPar: number }>;
  }>;
  /** Field-row ids in the order the event places them, best first; an unplaced row is left out. */
  placedOrder: string[];
};

/** Whose standing act 5 reads, and in which event. */
type LeaderboardSubject = { contestId: string; entryId: string; eventId: string };

/**
 * Reads the contest leaderboard until `expectations` hold of it. A write's boards are rebuilt in a
 * background job a moment after the write answers (#1463), so the read straight after a score
 * write can still be the board from before it, as a member's poll would be.
 */
async function readContestLeaderboardOnceRebuilt(
  page: Page,
  journey: LeaderboardSubject,
  expectations: (read: LeaderboardRead) => void,
): Promise<LeaderboardRead> {
  const passed: LeaderboardRead[] = [];
  await expect(async () => {
    const read = await readContestLeaderboard(page, journey);
    expectations(read);
    passed.push(read);
  }).toPass({ timeout: BOARD_REBUILD_TIMEOUT_MS });
  const rebuilt = passed.at(-1);
  if (!rebuilt) throw new Error('the leaderboard was never read');
  return rebuilt;
}

/** How long a read waits for the rebuild a write queued, well past the job runner's 10 s poll. */
const BOARD_REBUILD_TIMEOUT_MS = 30_000;

/**
 * Reads one entry's opened row off the contest leaderboard, and the event's whole field, which
 * the leaderboard does not answer.
 *
 * `page.request`, not a `waitForResponse` handle: a handle does not survive the navigation each
 * upload step makes, and `.json()` on one that did not then fails with "Protocol error
 * (Network.getResponseBody)" — act 1's tiers step carries the full account. A GET shares the
 * browser context's cookies and needs no CSRF header.
 */
async function readContestLeaderboard(page: Page, { contestId, entryId, eventId }: LeaderboardSubject): Promise<LeaderboardRead> {
  const response = await page.request.get(`/api/v1/contests/${contestId}/leaderboard`);
  expect(response.ok(), `GET the leaderboard answered ${response.status()}`).toBe(true);
  const body = (await response.json()) as { countingRule: { count: number } };
  const standing = await readOpenedLineup(page.request, contestId, entryId);
  const field = await readEventField(page, eventId);
  const golfers: LeaderboardRead['golfers'] = new Map(
    field.map((row) => [row.id, {
      name: row.participant.name,
      score: row.standing?.golf?.eventScoreToPar ?? null,
      position: row.standing?.position ?? null,
      rounds: new Map(
        row.rounds.flatMap((round) => (round.golf
          ? [[round.roundNumber, { strokes: round.golf.strokes, scoreToPar: round.golf.scoreToPar }] as const]
          : [])),
      ),
    }]),
  );

  return {
    countingRuleCount: body.countingRule.count,
    entry: {
      total: toParOfText(standing.totalText),
      position: standing.position,
      displayPosition: standing.displayPosition,
      scoredPickCount: standing.picks.filter((pick) => pick.totalText !== null).length,
      // The endpoint returns picks counting first and best first within that, so both lists
      // come back in merit order without this file re-deriving one.
      countingIds: standing.picks.filter((pick) => !pick.isDropped).map((pick) => pick.sportEventParticipantId),
      droppedIds: standing.picks.filter((pick) => pick.isDropped).map((pick) => pick.sportEventParticipantId),
      picks: standing.picks.map((pick) => ({ pickId: pick.pickId, fieldEntryId: pick.sportEventParticipantId, score: toParOfText(pick.totalText) })),
    },
    golfers,
    placedOrder: field
      .filter((row) => row.standing?.position != null)
      .sort((left, right) => (left.standing?.position ?? 0) - (right.standing?.position ?? 0))
      .map((row) => row.id),
  };
}

/** A to-par total as the leaderboard shows it ("E", "+3", "-2"), read back as a number to add up. */
function toParOfText(text: string | null): number | null {
  if (text === null) return null;
  return text === 'E' ? 0 : Number(text);
}

/**
 * The leaderboard's own arithmetic, checked against itself on every read: the entry's total is
 * the sum of exactly the picks it says are counting, there are N of them, and every one of them
 * scores better than every pick it dropped.
 *
 * The last of those also pins which way "better" runs for GOLF_RELATIVE_TO_PAR_TOTAL — a lower
 * total — from the endpoint's own answer. Act 5's corrections are built as a penalty and a gain
 * in those terms, so this is the assertion that keeps that reading honest rather than assumed.
 */
function expectCountingPicksExplainTheTotal(read: LeaderboardRead): void {
  const counting = read.entry.countingIds.map((fieldEntryId) => contestScoreOn(read, fieldEntryId));
  const dropped = read.entry.droppedIds.map((fieldEntryId) => contestScoreOn(read, fieldEntryId));
  expect(counting).toHaveLength(read.countingRuleCount);
  expect(dropped.length).toBeGreaterThan(0);
  expect(counting.reduce((sum, score) => sum + score, 0)).toBe(read.entry.total);
  expect(Math.max(...counting)).toBeLessThan(Math.min(...dropped));
}

/** The entry's total, which every act-5 step reads only after proving it is scored. */
function expectTotal(read: LeaderboardRead): number {
  const { total } = read.entry;
  if (total === null) {
    throw new Error('the entry has no total on the leaderboard');
  }
  return total;
}

function golferOn(read: LeaderboardRead, fieldEntryId: string) {
  const golfer = read.golfers.get(fieldEntryId);
  if (!golfer) {
    throw new Error(`the leaderboard published no field row ${fieldEntryId}`);
  }
  return golfer;
}

/**
 * A pick's contest score. It is the golfer's event total until the golfer misses the cut, and
 * then also counts the unplayed rounds as the contest's setting says.
 */
function contestScoreOn(read: LeaderboardRead, fieldEntryId: string): number {
  const pick = read.entry.picks.find((each) => each.fieldEntryId === fieldEntryId);
  if (pick?.score == null) throw new Error(`the entry has no scored pick on field row ${fieldEntryId}`);
  return pick.score;
}

function scoreOn(read: LeaderboardRead, fieldEntryId: string): number {
  const golfer = golferOn(read, fieldEntryId);
  if (golfer.score === null) {
    throw new Error(`${golfer.name} has no event total on the leaderboard`);
  }
  return golfer.score;
}

function roundOn(read: LeaderboardRead, fieldEntryId: string, roundNumber: number) {
  const golfer = golferOn(read, fieldEntryId);
  const round = golfer.rounds.get(roundNumber);
  if (!round) {
    throw new Error(`${golfer.name} has no scored round ${roundNumber} on the leaderboard`);
  }
  return round;
}

/** Of these field rows, the one scoring worst — the highest total, per the direction above. */
function worstOf(read: LeaderboardRead, fieldEntryIds: readonly string[]): string {
  return [...fieldEntryIds].sort((left, right) => contestScoreOn(read, right) - contestScoreOn(read, left))[0];
}

/** How many golfers on this read have a score in `round`. */
function golfersScoredIn(read: LeaderboardRead, round: number): number {
  return [...read.golfers.values()].filter((golfer) => golfer.rounds.has(round)).length;
}

/** How many golfers the set's report of `round` gives strokes for in that round. */
function golfersReportedFor(round: number): number {
  const report = setOf(GOLDEN_EVENT).documents.flatMap(({ document }) => (
    document.kind === 'SCORES' && document.scores.category === 'GOLF' && document.eventReadId === GOLDEN_EVENT.eventExternalId ? [document.scores.rounds] : []
  )).at(round - 1);
  if (report === undefined) throw new Error(`the set has no report of round ${String(round)}`);
  return report.filter((each) => each.round === round && each.strokes !== null).length;
}

/** Of these field rows, the one scoring best — the lowest total, per the direction above. */
function bestOf(read: LeaderboardRead, fieldEntryIds: readonly string[]): string {
  return [...fieldEntryIds].sort((left, right) => contestScoreOn(read, left) - contestScoreOn(read, right))[0];
}

/**
 * Has the feed report the tournament through `round`: the set's SCORES document for that round,
 * sent as the feed sent it, with its golfers' tee times restated as just past (`playLoadedSet`).
 * The set's SCORES documents are one per round, in order.
 */
async function playRound(round: number): Promise<void> {
  const due = scoresDueOf(GOLDEN_EVENT);
  const through = due.at(round - 1);
  if (through === undefined) throw new Error(`the set has no SCORES document for round ${round} of the tournament`);
  const { baseURL } = test.info().project.use;
  if (baseURL === undefined) throw new Error('the suite has no base URL');
  const rows = await playLoadedSet(baseURL, readAdminCredentials(), GOLDEN_EVENT, through);
  const refused = refusedRows(rows);
  expect(refused, `round ${round}'s documents load`).toEqual([]);
}

/** The tournament's status, as the API reads it. */
async function eventStatusOf(page: Page, eventId: string): Promise<string> {
  const { event } = (await (await expectOk(page.request.get(`/api/v1/events/${eventId}`), 'read the tournament')).json()) as { event: { status: string } };
  return event.status;
}

/**
 * Moves one golfer's `roundNumber` by `strokes` — through the round's own correction route — and
 * returns what that did to their score to par for the round. Both the values it sends and the
 * change it reports are derived from the leaderboard read passed in, so the caller compares the
 * entry's total against a delta the API supplied.
 */
async function correctOneGolfersRound(
  page: Page,
  eventId: string,
  roundNumber: number,
  read: LeaderboardRead,
  fieldEntryId: string,
  strokes: number,
): Promise<number> {
  const before = roundOn(read, fieldEntryId, roundNumber);
  const after = { strokes: before.strokes + strokes, scoreToPar: before.scoreToPar + strokes };
  // The round is fed, so the correction is an override over the feed, with the note it needs (#3284).
  const path = `/api/v1/events/${eventId}/rounds/${roundNumber}/golf-scores/${fieldEntryId}`;
  await expectOk(page.request.patch(path, {
    headers: { 'x-csrf-token': await readCsrfToken(page) },
    data: { ...after, note: 'E2E golden journey: a one-golfer correction' },
  }), `PATCH ${path}`);
  return after.scoreToPar - before.scoreToPar;
}

/** The event's scheduled round numbers, ascending: what a complete card has to cover. */
async function readScheduledRoundNumbers(page: Page, eventId: string): Promise<number[]> {
  const response = await page.request.get(`/api/v1/events/${eventId}/rounds`);
  expect(response.ok(), `GET the event's rounds answered ${response.status()}`).toBe(true);
  const { rounds } = (await response.json()) as { rounds: { roundNumber: number }[] };
  return rounds.map((round) => round.roundNumber).sort((left, right) => left - right);
}

/** The commissioner-managed view of a contest: its status and the configuration editor's values. */
async function readManagedContest(page: Page, leagueId: string, contestId: string): Promise<ManagedContestRead> {
  const response = await page.request.get(
    `/api/v1/leagues/${leagueId}/contest-management/contests/${contestId}`,
  );
  expect(response.ok(), `GET the managed contest answered ${response.status()}`).toBe(true);
  return (await response.json()) as ManagedContestRead;
}

type ManagedContestRead = {
  contest: {
    status: string;
    /** The stored rules, one shape per contest type (#93), with the configuration's ids. */
    configuration: { id: string; contestId: string } & Record<string, unknown>;
  };
};

/**
 * Writes the contest's configuration back exactly as it already is, and reports how the API
 * answered.
 *
 * Unchanged on purpose. Act 2 sends it twice — while the contest is a draft and after it is
 * opened to the league — and a request that alters nothing makes the second answer attributable
 * to the contest's status alone. The body carries only the three
 * fields the request schema defines, so the configuration's own `id` and `contestId` are
 * dropped rather than sent back as unexpected properties.
 *
 * The write goes through `page.request`, which shares the browser context's cookies, so it
 * needs the CSRF header the cookie session pairs with — a GET does not (see act 1's tiers step).
 */
async function putContestConfigurationUnchanged(
  page: Page,
  leagueId: string,
  contestId: string,
): Promise<{ status: number; errorCode: string | null }> {
  const { contest } = await readManagedContest(page, leagueId, contestId);
  // The rules as they are stored, less the configuration's own ids: the same rules sent back.
  const rules = (({ id: _id, contestId: _contestId, ...rest }: typeof contest.configuration) => rest)(
    contest.configuration,
  );
  const response = await page.request.put(
    `/api/v1/leagues/${leagueId}/contest-management/contests/${contestId}/configuration`,
    {
      headers: { 'x-csrf-token': await readCsrfToken(page) },
      data: rules,
    },
  );
  const body = (await response.json()) as { error?: { code?: string } };
  return { status: response.status(), errorCode: body.error?.code ?? null };
}
