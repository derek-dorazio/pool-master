import { expect, test, type APIRequestContext } from '@playwright/test';
import {
  adminSignIn,
  logOut,
  readAdminCredentials,
  type AdminCredentials,
} from './helpers/admin-session';
import { expectOk } from './helpers/admin-api';
import { submitAndRead } from './helpers/browser-writes';
import { entrySlotRoute } from './helpers/entry-slots';
import { removeJourneyRun, type JourneyRun } from './helpers/journey-teardown';
import { loadedEvent, loadedFieldOf, playLoadedSet, refusedRows, scoresDueOf, setOf, type LoadedEventName } from './helpers/loaded-world';
import { registerFreshUser } from './helpers/user-session';
import { newRunId, e2eName, e2eEmail, e2eUsername, e2eLeagueCode } from './helpers/test-marker';

/**
 * #623, #2075, #3291 — the racing journey, on Formula 1: the root admin finds the loaded season's
 * first race released for contests, its field tiered and priced (act 1); a new commissioner creates
 * a tiered racing contest on it with an edited points table (act 2); a new member joins by link and
 * submits an entry of one driver a tier, with no tiebreaker to choose (act 3); and the feed reports
 * the race, its official finishing order, which completes it and settles the contest on that points
 * table (act 4).
 *
 * The golden journey's shape and its safety rules, for the same reasons (its header has them in
 * full): a serial file sharing module state between acts, run-unique names, assertions only about
 * what this run created, and teardown of every attempt in `afterAll`. Act 4 plays the loaded race
 * (#3291, `helpers/loaded-world.ts`), so the file is a world-moving spec, run in the second phase.
 * It runs before merge only, never in the deploy gate.
 */

/** The F1 season's first race, as the committed set loads it. */
const RACE: LoadedEventName = { set: 'auto-racing-2026/f1', eventExternalId: 'barcelona-catalunya-grand-prix' };

/**
 * The commissioner types this table in over whatever the series' setup starts from, so the
 * settled total can only come out right if the typed table reached the contest.
 */
const POINTS_TABLE: readonly number[] = [10, 6, 4, 2];

/**
 * What the entry scores on the edited table: each pick's place in the set's official race, by
 * driver name as the set's field names them, scored on `POINTS_TABLE`, and nothing for a place past
 * it or a race not finished.
 */
function expectedEntryPoints(pickedNames: readonly string[]): number {
  const field = loadedFieldOf(RACE);
  const nameOf = new Map(field.participants.map((participant) => [participant.externalId, participant.name]));
  const official = setOf(RACE).documents.flatMap(({ document }) => (
    document.kind === 'SCORES' && document.scores.category === 'RACE' && document.eventReadId === RACE.eventExternalId
      ? document.scores.sessions.filter((session) => session.isOfficial)
      : []
  )).at(-1);
  if (official === undefined) throw new Error('the set reports no official race for the event');
  return pickedNames.reduce((total, name) => {
    const runner = official.runners.find((candidate) => nameOf.get(candidate.participantExternalId) === name);
    if (runner === undefined) throw new Error(`${name} is not in the set's official race`);
    const position = runner.status === 'FINISHED' ? runner.position ?? null : null;
    return total + (position === null ? 0 : POINTS_TABLE[position - 1] ?? 0);
  }, 0);
}

type RacingJourneyState = {
  run: JourneyRun;
  raceId?: string;
  raceName?: string;
  /** The entry's picks: one driver of each tier, in tier order, by field row and name. */
  picks?: Array<{ fieldEntryId: string; name: string }>;
  leagueId?: string;
  contestId?: string;
  joinUrl?: string;
  entryId?: string;
};

test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 20_000 });

let admin: AdminCredentials | undefined;
let journey: RacingJourneyState | undefined;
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

function requireJourney(): Required<RacingJourneyState> {
  if (!journey) {
    throw new Error('act 1 did not record this attempt; the later acts have nothing to consume');
  }
  return journey as Required<RacingJourneyState>;
}

test('act 1: the root admin finds the loaded race released for contests, its field tiered and priced', async ({ page }) => {
  test.setTimeout(180_000);
  const credentials = readAdminCredentials();
  admin = credentials;

  const runId = newRunId();
  const run: JourneyRun = {
    runId,
    commissioner: {
      username: e2eUsername('rc', runId),
      email: e2eEmail('rc', runId),
      firstName: 'E2E',
      lastName: `Racing Commissioner ${runId}`,
    },
    member: {
      username: e2eUsername('rm', runId),
      email: e2eEmail('rm', runId),
      firstName: 'E2E',
      lastName: `Racing Member ${runId}`,
    },
    leagueName: e2eName('Racing League', runId),
    leagueCode: e2eLeagueCode('R', runId),
    contestName: e2eName('Grid Picks', runId),
    squadName: e2eName('Garage', runId),
  };
  runs.push(run);
  journey = { run };
  console.log(`[racing journey ${runId}] league=${run.leagueCode}`);

  await test.step('root admin signs in, opens Manage and goes to Sports', async () => {
    await adminSignIn(page, credentials);
    await page.goto('/manage');
    await page.getByTestId('root-admin-manage-menu-sports').click();
    await expect(page.getByTestId('root-admin-sports-table')).toBeVisible();
  });

  const race = await test.step('find the loaded race, released, and its series on the Sports page', async () => {
    const event = await loadedEvent(page.request, {}, RACE);
    // Released as it loaded: a released race that has not started is scheduled.
    expect(event.status).toBe('SCHEDULED');
    await expect(page.getByTestId(`root-admin-sports-row-${event.sportLeagueId}`)).toBeVisible();
    return event;
  });
  if (race.name === null) throw new Error('the loaded race has no name');
  journey.raceId = race.id;
  journey.raceName = race.name;

  journey.picks = await test.step('read the field: one driver from each tier, best ranked first', async () => {
    const { participants } = (await (await expectOk(page.request.get(`/api/v1/events/${race.id}/participants`), 'read the field')).json()) as {
      participants: Array<{ id: string; status: string; participant: { name: string }; valuation: { sportEventTierId: string | null; tierOrderIndex: number | null; price: number | null } | null }>;
    };
    const valued = participants.flatMap((row) => (
      row.status === 'ACTIVE' && row.valuation?.sportEventTierId && row.valuation.tierOrderIndex !== null && row.valuation.price !== null
        ? [{ fieldEntryId: row.id, name: row.participant.name, tierId: row.valuation.sportEventTierId, order: row.valuation.tierOrderIndex }]
        : []
    )).sort((left, right) => left.order - right.order);
    const heads = [...new Map(valued.map((row) => [row.tierId, row] as const)).values()].sort((left, right) => left.order - right.order);
    expect(heads.length).toBeGreaterThan(1);
    return heads.map(({ fieldEntryId, name }) => ({ fieldEntryId, name }));
  });

  await test.step('root admin logs out', async () => {
    await logOut(page);
  });
});

test('act 2: a new commissioner creates a tiered racing contest on the race with an edited points table, opens it, and hands out a join link', async ({ page }) => {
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

  await test.step('choose auto racing and the race', async () => {
    await page.goto(`/league/${run.leagueCode}/admin/contests/new`);
    await expect(page.getByTestId('create-contest-page')).toBeVisible();
    await page.getByTestId('contest-sport-AUTO_RACING').click();
    const raceChoice = page.getByTestId(`contest-event-${state.raceId}`);
    await expect(raceChoice).toContainText(state.raceName);
    await raceChoice.click();
    await expect(raceChoice).toBeChecked();
  });

  await test.step(`choose tiers, one driver a tier, all of them count, nothing for not finishing, the points table ${POINTS_TABLE.join(', ')}, name the contest, and create it`, async () => {
    // The series' first contest setup is a budget one; this contest is tiered.
    await page.getByTestId('contest-format-TIERED').click();
    await page.getByTestId('contest-tiered-picks-per-tier').fill('1');
    await page.getByTestId('contest-tiered-counted-scores').fill(String(state.picks.length));
    await page.getByTestId('contest-scoring-did-not-finish-points').fill('0');
    await page.getByTestId('contest-scoring-place-points').fill(POINTS_TABLE.join(', '));
    await page.getByTestId('contest-name').fill(run.contestName);
    const created = await submitAndRead<{ contest: { id: string; sport?: string | null } }>(
      page,
      'create-contest-submit',
      'POST',
      `/api/v1/leagues/${state.leagueId}/contests`,
    );
    expect(created.contest.sport).toBe('AUTO_RACING');
    state.contestId = created.contest.id;
    await expect(page.getByTestId('manage-contest-page')).toBeVisible();
    await expect(page.getByTestId('manage-contest-rules')).toContainText('driver');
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

test('act 3: a new member joins by the link and submits one driver from each tier, with no tiebreaker to choose', async ({ page }) => {
  test.setTimeout(120_000);
  const state = requireJourney();
  const { run } = state;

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

  await test.step('create an entry on the contest', async () => {
    await page.goto(`/league/${run.leagueCode}/contests/${state.contestId}`);
    const created = await submitAndRead<{ entry: { id: string } }>(
      page,
      'contest-board-create-entry',
      'POST',
      `/api/v1/contests/${state.contestId}/entries/me`,
    );
    state.entryId = created.entry.id;
    await expect(page.getByTestId('contest-entry-builder-heading')).toBeVisible();
  });

  await test.step('pick one driver from each tier and submit', async () => {
    for (const { fieldEntryId } of state.picks) {
      await expect(page.getByTestId(`contest-entry-participant-${fieldEntryId}`)).toBeVisible();
      await submitAndRead(page, `contest-entry-participant-${fieldEntryId}`, 'PUT', `/api/v1/selections/${state.contestId}/entries/${state.entryId}/picks/${fieldEntryId}`);
      await expect(page.getByTestId(`contest-entry-selected-${fieldEntryId}`)).toBeVisible();
    }
    await expect(page.getByTestId('contest-entry-tiebreaker-select')).toHaveCount(0);
    await submitAndRead(
      page,
      'contest-entry-submit',
      'POST',
      `${await entrySlotRoute(page.request, state.contestId, state.entryId, state.raceId)}/submit`,
    );
    await expect(page.getByTestId(`contest-board-entry-${state.entryId}`)).toBeVisible();
  });

  await test.step('the member logs out', async () => {
    await logOut(page);
  });
});

test('act 4: the feed reports the race, its official finishing order, which completes it and settles the contest on the edited points table', async ({ page }) => {
  test.setTimeout(300_000);
  const state = requireJourney();
  const { run } = state;
  const expected = expectedEntryPoints(state.picks.map((pick) => pick.name));

  await test.step('root admin signs in', async () => {
    await adminSignIn(page, readAdminCredentials());
  });

  await test.step('the race\'s old results link opens its Rounds and matches tab, which offers no result entry', async () => {
    await page.goto(`/manage/sports/auto-racing/events/${state.raceId}/results`);
    await expect(page.getByTestId('root-admin-event-tab-rounds')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('root-admin-event-rounds-tab')).toBeVisible();
    // A race's result comes from its feed (#2008): no admin panel enters one.
    await expect(page.getByTestId('root-admin-race-results-panel')).toHaveCount(0);
  });

  await test.step('the feed reports the race: its official finishing order loads, and the race completes', async () => {
    const through = scoresDueOf(RACE).at(-1);
    if (through === undefined) throw new Error('the set reports no result for the race');
    const { baseURL } = test.info().project.use;
    if (baseURL === undefined) throw new Error('the suite has no base URL');
    const rows = await playLoadedSet(baseURL, readAdminCredentials(), RACE, through);
    const refused = refusedRows(rows);
    expect(refused, 'the race\'s documents load').toEqual([]);
    await expect.poll(async () => {
      const { event } = (await (await expectOk(page.request.get(`/api/v1/events/${state.raceId}`), 'read the race')).json()) as { event: { status: string } };
      return event.status;
    }, { message: 'the race completes once its official result is reported', timeout: 60_000 }).toBe('COMPLETED');
  });

  await test.step('the settled entry scores what the set\'s finishing order gives on the edited table, and the leaderboard says it is final', async () => {
    // The contest settles in a background job a short while after the event completes (#1448).
    await expect.poll(async () => {
      const managed = await page.request.get(
        `/api/v1/leagues/${state.leagueId}/contest-management/contests/${state.contestId}`,
      );
      expect(managed.ok(), `GET the managed contest answered ${managed.status()}`).toBe(true);
      const { contest } = (await managed.json()) as { contest: { status: string } };
      return contest.status;
    }, { message: 'the contest settles once the event completes', timeout: 150_000 }).toBe('COMPLETED');

    const leaderboard = await page.request.get(`/api/v1/contests/${state.contestId}/leaderboard`);
    expect(leaderboard.ok(), `GET the leaderboard answered ${leaderboard.status()}`).toBe(true);
    const body = (await leaderboard.json()) as {
      entries: Array<{ entryId: string; position: number | null; totalScoreText: string | null }>;
    };
    const entry = body.entries.find((candidate) => candidate.entryId === state.entryId);
    // A points total is shown as its number ("25").
    expect(entry?.totalScoreText).toBe(String(expected));
    expect(entry?.position).toBe(1);

    await page.goto(`/league/${run.leagueCode}/contests/${state.contestId}`);
    await expect(page.getByTestId('contest-leaderboard-settled-note')).toBeVisible();
    await expect(page.getByTestId(`contest-leaderboard-total-${state.entryId}`)).toContainText(String(expected));
  });

  await test.step('root admin logs out', async () => {
    await logOut(page);
  });
});
