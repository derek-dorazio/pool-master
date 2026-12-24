import type { APIRequestContext } from '@playwright/test';
import { LeagueStatus } from '@poolmaster/contract';
import { adminApiHeaders, attempt, expectOk, type AuthHeaders, type Log } from './admin-api';
import type { AdminCredentials } from './admin-session';

/**
 * #84, #280 — the golden journey's teardown (plans/130 §"Teardown", deleted:
 * `git show 392c725:plans/130-e2e-browser-suite-evaluation.md`). One attempt's whole object
 * graph, removed through the API with the admin token, in dependency order:
 *
 *   league (its contest, entry, squads, memberships and invite link go with it)
 *   → commissioner → member.
 *
 * A run plays on a loaded event (#3291) and leaves it: it is the loaded world's, which every run
 * plays in.
 *
 * Every lookup is by the attempt's run-unique names rather than ids captured during the test, so
 * an attempt that failed between a write and reading its response is still found and removed.
 * Every removal runs inside `attempt()`: a failure is logged as residue and the next one still
 * runs. Nothing here ever throws into the test.
 */

export type JourneyUser = {
  username: string;
  email: string;
  firstName: string;
  lastName: string;
};

/** Every name one attempt of a journey can create, all derived from its run id. */
export type JourneyRun = {
  runId: string;
  commissioner: JourneyUser;
  member: JourneyUser;
  leagueName: string;
  leagueCode: string;
  contestName: string;
  squadName: string;
};

export async function removeJourneyRun(
  api: APIRequestContext,
  credentials: AdminCredentials,
  run: JourneyRun,
): Promise<void> {
  const log: Log = (message) => console.log(`[teardown ${run.runId}] ${message}`);
  const headers = await adminApiHeaders(api, credentials);
  if (!headers) {
    log(`admin login failed; nothing removed: league ${run.leagueCode}, users ${run.commissioner.username} and ${run.member.username}`);
    return;
  }

  // The commissioner owns the league and the member's squad lives in it: the league goes first.
  await attempt(log, `league ${run.leagueCode}`, () => removeLeague(api, headers, run.leagueCode, log));
  await attempt(log, `user ${run.commissioner.username}`, () => removeUser(api, headers, run.commissioner, log));
  await attempt(log, `user ${run.member.username}`, () => removeUser(api, headers, run.member, log));
}

// Lifted from the #278 plumbing probe, which first proved it. Shared with the squad-management
// teardown (#363).
export async function removeLeague(api: APIRequestContext, headers: AuthHeaders, leagueCode: string, log: Log) {
  const leagueByCode = `/api/v1/leagues/code/${leagueCode}`;
  const league = await api.get(leagueByCode, { headers });
  if (league.status() === 404) {
    log(`league ${leagueCode} was never created; nothing to remove`);
    return;
  }
  if (!league.ok()) {
    throw new Error(`resolve failed: ${league.status()}`);
  }
  const { league: { id: leagueId, status } } = (await league.json()) as {
    league: { id: string; status: LeagueStatus };
  };
  // Delete requires an inactive league; a retry of teardown may find it already inactive.
  if (status === LeagueStatus.ACTIVE) {
    await expectOk(api.post(`/api/v1/leagues/${leagueId}/inactivate`, { headers }), 'inactivate league');
  }
  await expectOk(
    api.delete(`/api/v1/leagues/${leagueId}`, { headers, data: { leagueCode } }),
    'delete league',
  );
  const reread = await api.get(leagueByCode, { headers });
  // A delete that answered but left the row is a failure, which attempt() logs as residue.
  if (reread.status() !== 404) throw new Error(`league ${leagueCode} STILL PRESENT after delete (re-read ${reread.status()})`);
  log(`league ${leagueCode} removed with its contest, entries, squads and invite link (re-read 404)`);
}

/**
 * Disables and deletes a user a spec made (from the #278 plumbing probe; shared with the
 * squad-management teardown, #363). The residue sweep, which already holds the user's id from
 * its Customers listing, passes it; anyone else is looked up in one read of every user, since
 * there is no server search of users.
 */
export async function removeUser(
  api: APIRequestContext,
  headers: AuthHeaders,
  created: Pick<JourneyUser, 'username' | 'email'> & { id?: string },
  log: Log,
) {
  const user = created.id === undefined ? await findUserByUsername(api, headers, created.username) : { id: created.id };
  if (!user) {
    log(`user ${created.username} was never created; nothing to remove`);
    return;
  }
  // A root admin sets another account's status; /disable is the account's own (#2415).
  await expectOk(
    api.put(`/api/v1/users/${user.id}/status`, { headers, data: { status: 'INACTIVE' } }),
    'set user inactive',
  );
  await expectOk(
    api.delete(`/api/v1/users/${user.id}`, { headers, data: { email: created.email } }),
    'delete user',
  );
  const reread = await api.get(`/api/v1/users/${user.id}`, { headers });
  if (reread.status() !== 404) throw new Error(`user ${created.username} STILL PRESENT after delete (re-read ${reread.status()})`);
  log(`user ${created.username} removed (re-read 404)`);
}

/** The user holding `username`, from the root admin's Customers list of every user. */
async function findUserByUsername(api: APIRequestContext, headers: AuthHeaders, username: string) {
  const list = await api.get('/api/v1/customers/users', { headers });
  if (!list.ok()) {
    throw new Error(`list users failed: ${list.status()}`);
  }
  const { users } = (await list.json()) as { users: { id: string; username: string }[] };
  return users.find((candidate) => candidate.username === username) ?? null;
}
