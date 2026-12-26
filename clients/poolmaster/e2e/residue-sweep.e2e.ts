import { expect, test, type APIRequestContext } from '@playwright/test';
import type { ContestConfigTemplateListResponse } from '@poolmaster/contract/sdk';
import { adminApiHeaders, expectOk, type AuthHeaders } from './helpers/admin-api';
import { readAdminCredentials } from './helpers/admin-session';
import { loadedEvent, type LoadedEventName } from './helpers/loaded-world';
import { sweepE2eResidue } from './helpers/residue-sweep';
import { e2eEmail, e2eLeagueCode, e2eName, e2eUsername, newRunId } from './helpers/test-marker';
import { generatePassword } from './helpers/user-session';

/**
 * #1401 — the QA residue sweep removes a run that never reached its teardown. This spec makes
 * such a run through the API, the way a cancelled journey leaves one: a commissioner, their league,
 * and a contest in it on a tournament of the loaded world (#3291, `helpers/loaded-world.ts`). The
 * loaded tournament is never swept; the league goes, and its contest with it, then the commissioner.
 * It skips its own teardown and runs the sweep on its run id alone (parallel specs' live runs are
 * never touched), then reads each thing back.
 *
 * Outside the deploy gate, so it runs pre-merge against the local stack only; the nightly workflow runs the
 * sweep itself against QA.
 */

/** A tournament of the loaded PGA TOUR no other spec plays. */
const TOURNAMENT: LoadedEventName = { set: 'golf-2026/pga', eventExternalId: 'pga-tour-2026-bank-of-utah-championship' };

async function postJson<T>(api: APIRequestContext, headers: AuthHeaders, path: string, data: unknown): Promise<T> {
  return (await (await expectOk(api.post(path, { headers, data }), `POST ${path}`)).json()) as T;
}

test('the residue sweep removes a run left behind, its league with the league\'s contest first, its users last, and leaves the loaded tournament it played', async ({ playwright }, testInfo) => {
  const api = await playwright.request.newContext({ baseURL: testInfo.project.use.baseURL });
  try {
    const admin = await adminApiHeaders(api, readAdminCredentials());
    if (!admin) throw new Error('admin login failed');
    const runId = newRunId();
    const leagueCode = e2eLeagueCode('W', runId);
    const commissioner = { username: e2eUsername('wc', runId), email: e2eEmail('wc', runId) };

    // --- The run a cancelled journey leaves behind ---------------------------------------
    const event = await loadedEvent(api, admin, TOURNAMENT);
    const registered = await postJson<{ user: { id: string }; tokens: { accessToken: string } }>(api, {}, '/api/v1/auth/register', {
      ...commissioner,
      password: generatePassword(),
      firstName: 'E2E',
      lastName: `Sweep Commissioner ${runId}`,
    });
    const asCommissioner = { Authorization: `Bearer ${registered.tokens.accessToken}` };
    const { league } = await postJson<{ league: { id: string } }>(api, asCommissioner, '/api/v1/leagues', {
      name: e2eName('Sweep League', runId),
      leagueCode,
    });
    // The tour's default tiered setup, as the create page starts from it.
    const { templates } = (await (await expectOk(api.get('/api/v1/contest-config-templates/?active=true', { headers: admin }), 'list the contest setups')).json()) as ContestConfigTemplateListResponse;
    const template = templates.find((candidate) => candidate.sportLeagueId === event.sportLeagueId && candidate.contestType === 'TIERED' && candidate.isDefault);
    if (!template) throw new Error('the PGA TOUR has no default tiered setup');
    const { contest } = await postJson<{ contest: { id: string } }>(api, asCommissioner, `/api/v1/leagues/${league.id}/contests`, {
      name: e2eName('Sweep Pool', runId),
      sportEventIds: [event.id],
      contestType: template.contestType,
      templateId: template.id,
    });

    // --- The sweep, on this run alone ----------------------------------------------------
    const report = await sweepE2eResidue(api, admin, {
      minAgeMs: 0,
      onlyRunId: runId,
      log: (message) => console.log(`[sweep ${runId}] ${message}`),
    });

    expect(report.failures).toEqual([]);
    expect(report).toMatchObject({
      leagues: [leagueCode],
      users: [commissioner.username],
    });
    expect((await api.get(`/api/v1/leagues/code/${leagueCode}`, { headers: admin })).status()).toBe(404);
    expect((await api.get(`/api/v1/contests/${contest.id}`, { headers: admin })).status()).toBe(404);
    expect((await api.get(`/api/v1/users/${registered.user.id}`, { headers: admin })).status()).toBe(404);
    // The loaded tournament is the world's, not the run's.
    expect((await api.get(`/api/v1/events/${event.id}`, { headers: admin })).status()).toBe(200);
  } finally {
    await api.dispose();
  }
});
