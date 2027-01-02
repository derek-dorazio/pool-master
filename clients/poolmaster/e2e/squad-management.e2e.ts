import { randomBytes } from 'node:crypto';
import { expect, test, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';
import { adminSignIn, readAdminCredentials, type AdminCredentials } from './helpers/admin-session';
import { submitAndRead } from './helpers/browser-writes';
import { removeSquadManagementRun, type SquadManagementRun } from './helpers/squad-management-teardown';
import { GENERATED_PASSWORD_PREFIX } from './helpers/constants';
import { chooseTeamIcon } from './helpers/team-icon';
import { registerFreshUser } from './helpers/user-session';
import { newRunId, e2eName, e2eEmail, e2eUsername, e2eLeagueCode } from './helpers/test-marker';

/**
 * #363 — squad management against the real API: the owner
 * renames their squad, changes its icon and brings in a co-owner by invite code; the
 * commissioner inactivates it; the root admin deletes it.
 *
 * Its own file, not a seventh act of the golden journey: deleting a squad deletes its contest
 * entries, which the journey's later acts score and settle, and none of this needs a golf
 * catalog. Outside the deploy gate, so it runs pre-merge against the local stack only and never writes to QA.
 *
 * Each role keeps its own browser context for the whole test. A user registered here never
 * learns their password (`registerFreshUser` discards it), so a role signs in once and stays
 * signed in rather than signing out and back in.
 *
 * The journey's rules for a shared database hold here too: every name carries a per-attempt run
 * id, the test asserts only the presence of what it created, and teardown removes each attempt's
 * league and users through the API in `afterAll`, whatever the outcome.
 *
 * Where each action lives, as found by running it:
 * - rename and icon: the viewer's own menu entry (their squad's name) › Edit (`/league/:code/team/edit`), saved together;
 * - co-owner invitation: the Owners section of the viewer's own page;
 * - invitations: Commissioner tools › Invites (`/league/:code/admin/invites`);
 * - inactivate: Commissioner tools › Members › Manage (`/league/:code/admin/teams/:id`).
 *   Only a commissioner or root admin may inactivate (#219);
 * - delete: root admin only, and only once the squad is inactive. The server answers a
 *   commissioner with 403, so the root admin deletes it from Commissioner tools › Members › Manage.
 */

const RENAMED_ICON_KEY = 'HELMET_BOLT_MIDNIGHT';

test.use({ actionTimeout: 20_000 });

let admin: AdminCredentials | undefined;
// Every attempt this worker made, recorded before its first write: each one is torn down,
// success or not, by this worker's `afterAll`.
const runs: SquadManagementRun[] = [];

test.afterAll(async ({ playwright }, testInfo) => {
  if (!admin || runs.length === 0) {
    return;
  }

  let api: APIRequestContext | undefined;
  try {
    api = await playwright.request.newContext({ baseURL: testInfo.project.use.baseURL });
    for (const run of runs) {
      try {
        await removeSquadManagementRun(api, admin, run);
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

test('an owner renames their squad, changes its icon and adds a co-owner by invite code; the commissioner inactivates it and the root admin deletes it', async ({ browser, page }) => {
  test.setTimeout(180_000);
  const credentials = readAdminCredentials();
  admin = credentials;

  const runId = newRunId();
  const user = (role: string, label: string) => ({
    username: e2eUsername(role, runId),
    // RFC 2606 reserves .invalid, so nothing sent to these can reach a real mailbox.
    email: e2eEmail(role, runId),
    firstName: 'E2E',
    lastName: `${label} ${runId}`,
  });
  const run: SquadManagementRun = {
    runId,
    commissioner: user('sc', 'Commissioner'),
    // Neither label contains the other, so a name check on one can never pass on the other.
    member: user('sm', 'Founder'),
    // Brand new on purpose: an invitation to an address that already has an account is accepted
    // at once, with no invite code to follow.
    coOwner: user('so', 'CoOwner'),
    leagueName: e2eName('Squads League', runId),
    leagueCode: e2eLeagueCode('S', runId),
    squadName: e2eName('Squad', runId),
    renamedSquadName: e2eName('Renamed', runId),
  };
  // Recorded before anything is created, so a failure on the first write is still torn down.
  runs.push(run);
  console.log(
    `[squads ${runId}] league=${run.leagueCode} `
    + `users=${run.commissioner.username},${run.member.username},${run.coOwner.username}`,
  );

  const contexts: BrowserContext[] = [];
  const newRolePage = async (): Promise<Page> => {
    const context = await browser.newContext();
    contexts.push(context);
    return context.newPage();
  };

  try {
    const commissioner = page;
    let leagueId = '';
    let joinUrl = '';
    let squadId = '';
    let inviteCode = '';

    await test.step('a fresh commissioner registers, creates a league and generates a join URL', async () => {
      await commissioner.goto('/');
      await commissioner.getByTestId('auth-mode-register').click();
      await registerFreshUser(commissioner, run.commissioner);
      await expect(commissioner.getByTestId('authenticated-landing')).toBeVisible();

      await commissioner.getByTestId('welcome-choice-start').click();

      await commissioner.getByTestId('welcome-create-league').click();
      // Code before name, as in the journey: a typed code is never replaced by the suggestion
      // the name field makes when it loses focus.
      await commissioner.getByTestId('create-league-code').fill(run.leagueCode);
      await commissioner.getByTestId('create-league-name').fill(run.leagueName);
      const created = await submitAndRead<{ league: { id: string } }>(
        commissioner,
        'create-league-submit',
        'POST',
        '/api/v1/leagues',
      );
      leagueId = created.league.id;
      await expect(commissioner.getByTestId('league-home')).toBeVisible();

      // Inviting members lives in Commissioner tools › Invites.
      await commissioner.goto(`/league/${run.leagueCode}/admin/invites`);
      const invitation = await submitAndRead<{ invitation: { inviteCode: string } }>(
        commissioner,
        'league-create-join-url',
        'POST',
        `/api/v1/leagues/${leagueId}/invite-link`,
      );
      const joinUrlField = commissioner.getByTestId('league-join-url');
      await expect(joinUrlField).toHaveValue(new RegExp(`/invite/${invitation.invitation.inviteCode}$`));
      joinUrl = await joinUrlField.inputValue();
    });

    const owner = await newRolePage();

    await test.step('a fresh member joins by the link and names their squad', async () => {
      await owner.goto(joinUrl);
      await owner.getByTestId('invite-create-account').click();
      const memberId = await registerFreshUser(owner, run.member);
      await expect(owner.getByTestId('join-league-team-form')).toBeVisible();
      await owner.getByTestId('join-league-team-teamName').fill(run.squadName);
      await chooseTeamIcon(owner, 'CAPTAIN_SMILE_OCEAN', 'join-league-team-teamIconKey');
      await owner.getByTestId('join-league-team-save').click();
      await expect(owner.getByTestId('league-home')).toBeVisible();

      const squads = await owner.request.get(`/api/v1/leagues/${leagueId}/squads/`);
      expect(squads.ok(), `GET the league's squads answered ${squads.status()}`).toBe(true);
      const { squads: list } = (await squads.json()) as {
        squads: { id: string; name: string; members?: { userId: string }[] }[];
      };
      const mine = list.find((squad) => squad.members?.some((member) => member.userId === memberId));
      expect(mine?.name).toBe(run.squadName);
      squadId = mine?.id ?? '';
    });

    await test.step('the owner renames the squad and changes its icon in one save, and the new name shows on their own page and in the Members directory', async () => {
      await owner.goto(`/league/${run.leagueCode}/team`);
      await expect(owner.getByTestId('my-team-identity')).toContainText(run.squadName);
      await owner.getByTestId('my-team-edit').click();
      await owner.getByTestId('edit-team-name').fill(run.renamedSquadName);
      await chooseTeamIcon(owner, RENAMED_ICON_KEY, 'edit-team-iconKey');
      const updated = await submitAndRead<{ squad: { name: string; iconKey: string } }>(
        owner,
        'edit-team-save',
        'PATCH',
        `/api/v1/leagues/${leagueId}/squads/${squadId}`,
      );
      expect(updated.squad.name).toBe(run.renamedSquadName);
      expect(updated.squad.iconKey).toBe(RENAMED_ICON_KEY);
      await expect(owner.getByTestId('my-team-identity')).toContainText(run.renamedSquadName);

      await owner.goto(`/league/${run.leagueCode}/teams`);
      await expect(owner.getByTestId(`teams-row-${squadId}`).getByRole('link')).toHaveText(run.renamedSquadName);
      // #1842 — the directory's sort is kept in its link: opening one sorted by name, Z to A,
      // shows it sorted that way.
      await owner.goto(`/league/${run.leagueCode}/teams?grid=${encodeURIComponent(JSON.stringify({ s: '-team' }))}`);
      await expect(owner.getByTestId(`teams-row-${squadId}`).getByRole('link')).toHaveText(run.renamedSquadName);
      await expect(owner.getByTestId('data-grid-sort-team')).toHaveAttribute('data-sorted', 'desc');
      await owner.goto(`/league/${run.leagueCode}/team`);
    });

    await test.step('the owner invites a co-owner by an address with no account, and gets a pending invite code', async () => {
      await owner.getByTestId('my-team-owner-email').fill(run.coOwner.email);
      // The code is read from the response, never from an email: the same rule as the league
      // join link, since there is no inbox the suite can read.
      const created = await submitAndRead<{ invitation: { status: string; inviteCode: string } }>(
        owner,
        'my-team-owner-invite',
        'POST',
        `/api/v1/leagues/${leagueId}/squads/${squadId}/owner-invitations`,
      );
      expect(created.invitation.status).toBe('PENDING');
      expect(created.invitation.inviteCode).not.toBe('');
      inviteCode = created.invitation.inviteCode;
    });

    await test.step('the co-owner registers through the invite code and lands on the squad as their own', async () => {
      const coOwner = await newRolePage();
      await coOwner.goto(`/team-invite/${inviteCode}`);
      await expect(coOwner.getByTestId('sign-up-form')).toBeVisible();
      // No email field: the account takes the address the invitation was sent to.
      await coOwner.getByTestId('sign-up-first-name').fill(run.coOwner.firstName);
      await coOwner.getByTestId('sign-up-last-name').fill(run.coOwner.lastName);
      await coOwner.getByTestId('sign-up-username').fill(run.coOwner.username);
      const coOwnerPassword = `${GENERATED_PASSWORD_PREFIX}${randomBytes(12).toString('hex')}`;
      await coOwner.getByTestId('sign-up-password').fill(coOwnerPassword);
      await coOwner.getByTestId('sign-up-confirm-password').fill(coOwnerPassword);
      const registered = await submitAndRead<{ user: { id: string; email: string } }>(
        coOwner,
        'sign-up-submit',
        'POST',
        '/api/v1/team-invitations/register',
      );
      expect(registered.user.email).toBe(run.coOwner.email);

      await expect(coOwner).toHaveURL(new RegExp(`/league/${run.leagueCode}/team$`));
      await expect(coOwner.getByTestId('my-team-identity')).toContainText(run.renamedSquadName);
      const owners = coOwner.getByTestId('my-team-owners');
      await expect(owners).toContainText(run.coOwner.lastName);
      await expect(owners).toContainText(run.member.lastName);
    });

    await test.step('the commissioner inactivates the squad from Commissioner tools', async () => {
      await commissioner.goto(`/league/${run.leagueCode}/admin/teams`);
      await commissioner.getByTestId(`admin-teams-row-${squadId}`).click();
      await commissioner.getByTestId('manage-team-inactivate').click();
      await submitAndRead(
        commissioner,
        'my-team-confirm-inactivate',
        'POST',
        `/api/v1/leagues/${leagueId}/squads/${squadId}/inactivate`,
      );
      await expect(commissioner.getByTestId('manage-team-inactive')).toBeVisible();

      await commissioner.goto(`/league/${run.leagueCode}/teams`);
      await expect(commissioner.getByTestId(`teams-row-${squadId}`)).toContainText('Inactive');
    });

    await test.step('the root admin deletes the inactive squad, and it is gone from the league', async () => {
      const rootAdmin = await newRolePage();
      await adminSignIn(rootAdmin, credentials);
      await rootAdmin.goto(`/league/${run.leagueCode}/admin/teams/${squadId}`);
      await expect(rootAdmin.getByTestId('manage-team-inactive')).toBeVisible();
      await rootAdmin.getByTestId('manage-team-delete').click();
      await submitAndRead(
        rootAdmin,
        'my-team-confirm-delete',
        'DELETE',
        `/api/v1/leagues/${leagueId}/squads/${squadId}`,
      );

      // Deleting returns the root admin to the team list, and the directory no longer shows it.
      // The squad is this run's own, so its absence is a fact about it and nothing else.
      await expect(rootAdmin.getByTestId('admin-teams')).toBeVisible();
      await rootAdmin.goto(`/league/${run.leagueCode}/teams`);
      // A positive anchor first, so the absence is never read off a list that has not loaded:
      // the directory has settled once its table shows.
      await expect(rootAdmin.getByTestId('teams-table')).toBeVisible();
      await expect(rootAdmin.getByTestId(`teams-row-${squadId}`).getByRole('link')).toHaveCount(0);

      const reread = await rootAdmin.request.get(`/api/v1/leagues/${leagueId}/squads/${squadId}`);
      expect(reread.status(), 'the deleted squad re-read').toBe(404);
      const squads = await rootAdmin.request.get(`/api/v1/leagues/${leagueId}/squads/`);
      expect(squads.ok(), `GET the league's squads answered ${squads.status()}`).toBe(true);
      const { squads: list } = (await squads.json()) as { squads: { id: string }[] };
      expect(list.map((squad) => squad.id)).not.toContain(squadId);
    });
  } finally {
    for (const context of contexts) {
      await context.close();
    }
  }
});
