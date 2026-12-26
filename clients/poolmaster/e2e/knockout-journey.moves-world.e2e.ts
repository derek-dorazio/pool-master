import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { SportEventBracketResponse } from '@poolmaster/contract/sdk';
import { adminApiHeaders, expectOk } from './helpers/admin-api';
import { adminSignIn, logOut, readAdminCredentials, type AdminCredentials } from './helpers/admin-session';
import { submitAndRead } from './helpers/browser-writes';
import { entrySlotRoute } from './helpers/entry-slots';
import { removeJourneyRun, type JourneyRun } from './helpers/journey-teardown';
import { loadedEvent, loadedFieldOf, playLoadedSet, refusedRows, scoresDueOf, setOf, type LoadedEventName } from './helpers/loaded-world';
import { registerFreshUser } from './helpers/user-session';
import { newRunId, e2eName, e2eEmail, e2eUsername, e2eLeagueCode } from './helpers/test-marker';

/**
 * #749 — the knockout journey, on the loaded NBA playoffs (#3291): the root admin finds them
 * released for contests, their field seeded from the set's seats and tiered by seed (act 1: the
 * setting, not the thing under test); a new commissioner creates a basketball contest on them scored
 * 1, 2, 4 a round with the seed-difference upset bonus (act 2); a new member joins by link and picks
 * one team from each tier, each shown by its seed (act 3); and the feed reports the playoffs, first
 * round first, which moves the knockout leaderboard, then to the end, which completes them and
 * settles the contest (act 4).
 *
 * What the picks score is worked out from the set's own results and seats, never typed here: each
 * series' winner is the team that won more of its games in the set's last scores.
 *
 * The golden journey's shape and its safety rules, for the same reasons (its header has them in
 * full): a serial file sharing module state between acts, run-unique names, assertions only about
 * what this run created, and teardown of every attempt in `afterAll`. Act 4 plays the loaded event,
 * so the file runs in the world-moving phase (`rules/testing-rules.md` §6 *Two phases over the
 * loaded world*). It runs before merge only, never in the deploy gate.
 */

/** The NBA playoffs as the committed set loads them: a league that offers one team a tier. */
const NBA_PLAYOFFS: LoadedEventName = { set: 'basketball-2026-nba-playoffs/nba', eventExternalId: 'nba-playoffs-2026' };

/** The commissioner's scoring: a win is 1 in the first round, doubling each round after (2 in the semifinals, 4 in the final), plus 1 a seed for an upset. */
const SCORING = { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 1 };

/** A field row as the root admin's field read gives it. */
type FieldRow = { id: string; seedNumber: number | null; participant: { name: string }; valuation: { sportEventTierId: string | null } | null };

/** A series as the set played it: which round, and the field rows of the team that won it and the team that lost it. */
type SeriesResult = { roundNumber: number; winner: FieldRow; loser: FieldRow };

type KnockoutJourneyState = {
  run: JourneyRun;
  eventId?: string;
  eventName?: string;
  sportLeagueId?: string;
  /** The field rows, each with its seed. */
  field?: FieldRow[];
  /** The bracket's round number of each slot kind its matches are in. */
  roundOfSlotKind?: Record<string, number>;
  /** The member's picks: one field row from each tier. */
  picks?: FieldRow[];
  leagueId?: string;
  contestId?: string;
  joinUrl?: string;
  entryId?: string;
};

test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 20_000 });

let admin: AdminCredentials | undefined;
let journey: KnockoutJourneyState | undefined;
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

function requireJourney(): Required<KnockoutJourneyState> {
  if (!journey) {
    throw new Error('act 1 did not record this attempt; the later acts have nothing to consume');
  }
  return journey as Required<KnockoutJourneyState>;
}

test('act 1: the root admin finds the loaded NBA playoffs released for contests, their field seeded from the set\'s seats and tiered by seed, on a league that scores by its sport\'s composite', async ({ page, playwright }, testInfo) => {
  test.setTimeout(120_000);
  const credentials = readAdminCredentials();
  admin = credentials;

  const runId = newRunId();
  const run: JourneyRun = {
    runId,
    commissioner: {
      username: e2eUsername('kc', runId),
      email: e2eEmail('kc', runId),
      firstName: 'E2E',
      lastName: `Knockout Commissioner ${runId}`,
    },
    member: {
      username: e2eUsername('km', runId),
      email: e2eEmail('km', runId),
      firstName: 'E2E',
      lastName: `Knockout Member ${runId}`,
    },
    leagueName: e2eName('Knockout League', runId),
    leagueCode: e2eLeagueCode('K', runId),
    contestName: e2eName('Playoff Picks', runId),
    squadName: e2eName('Bench', runId),
  };
  runs.push(run);
  journey = { run };
  console.log(`[knockout journey ${runId}] league=${run.leagueCode}`);

  const api = await playwright.request.newContext({ baseURL: testInfo.project.use.baseURL });
  try {
    const headers = await adminApiHeaders(api, credentials);
    if (!headers) {
      throw new Error('the root admin could not sign in to the API');
    }
    const event = await loadedEvent(api, headers, NBA_PLAYOFFS);
    // Released as it loaded: a released event that has not started is scheduled. One already
    // played means an earlier run moved the world (`rules/testing-rules.md` §6).
    expect(event.status, 'an earlier run played the NBA playoffs: load the test data again (run-local-stack, step 3)').toBe('SCHEDULED');
    if (event.name === null) throw new Error('the loaded NBA playoffs have no name');
    journey.eventId = event.id;
    journey.eventName = event.name;
    journey.sportLeagueId = event.sportLeagueId;

    const { participants } = (await (await expectOk(api.get(`/api/v1/events/${event.id}/participants`, { headers }), 'read the field')).json()) as { participants: FieldRow[] };
    journey.field = participants;
    // Every team carries the seed its seat gives it, and every team is tiered.
    expect(participants.map((row) => row.seedNumber ?? 0).sort((a, b) => a - b)).toEqual(seatsOf().map((seat) => seat.seed ?? 0).sort((a, b) => a - b));
    expect(participants.map((row) => row.seedNumber).filter((seed) => seed === null)).toEqual([]);
    expect(participants.filter((row) => row.valuation?.sportEventTierId == null)).toEqual([]);

    const { matches } = (await (await expectOk(api.get(`/api/v1/events/${event.id}/bracket`, { headers }), 'read the bracket')).json()) as SportEventBracketResponse;
    journey.roundOfSlotKind = Object.fromEntries(matches.map((match) => [match.slot.slotKind, match.roundNumber]));
    journey.picks = picksOf(participants, seriesResults(participants, journey.roundOfSlotKind));
  } finally {
    await api.dispose();
  }

  await test.step('root admin signs in, opens Manage and finds the NBA on the Sports page', async () => {
    await adminSignIn(page, credentials);
    await page.goto('/manage');
    await page.getByTestId('root-admin-manage-menu-sports').click();
    await expect(page.getByTestId(`root-admin-sports-row-${event().sportLeagueId}`)).toBeVisible();
  });

  await test.step('the league scores its players by its sport\'s composite and rates them by the standard profile, and the Profiles page lists the scoring and rating profiles read only', async () => {
    // A migration names a composite for each league that takes players (one with playing positions,
    // #2027, #2030), as every basketball league now does, and a rating profile for each league
    // offering a player-pick template (#2028, #2828), as this league does with its Clutch Cards.
    await page.getByTestId(`root-admin-sports-settings-${event().sportLeagueId}`).click();
    await expect(page.getByTestId('root-admin-sport-league-settings-scoring-profile')).toContainText('Triple Threat');
    await expect(page.getByTestId('root-admin-sport-league-settings-rating-profile')).toContainText('Standard');
    await page.getByTestId('root-admin-sport-league-settings').getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByTestId('root-admin-sports-tab-profiles').click();
    const scoringProfiles = page.getByTestId('root-admin-scoring-profiles');
    await expect(scoringProfiles.getByRole('row', { name: /Triple Threat/ })).toContainText('1 per Points');
    await expect(page.getByTestId('root-admin-rating-profiles').getByRole('row', { name: /STANDARD/ })).toBeVisible();
  });

  await test.step('the playoffs are released for contests and their automatic tiers are locked', async () => {
    const { eventId, field } = requireJourney();
    await page.goto(`/manage/sports/basketball/events/${eventId}`);
    await expect(page.getByTestId('root-admin-event-release-chip')).toHaveCount(0);
    await page.goto(`/manage/sports/basketball/events/${eventId}/field`);
    for (const row of field) await expect(page.getByTestId(`root-admin-event-field-row-${row.id}`)).toBeVisible();
    await expect(page.getByTestId('root-admin-tier-auto-tiers')).toHaveCount(0);
  });

  await test.step('root admin logs out', async () => {
    await logOut(page);
  });
});

test('act 2: a new commissioner creates a basketball contest on the playoffs, one team a tier scored 1, 2, 4 with the upset bonus, opens it, and hands out a join link', async ({ page }) => {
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

  await test.step('choose basketball and the playoffs, then set one team a tier, every tier counting', async () => {
    await page.goto(`/league/${run.leagueCode}/admin/contests/new`);
    await expect(page.getByTestId('create-contest-page')).toBeVisible();
    await page.getByTestId('contest-sport-BASKETBALL').click();
    const eventChoice = page.getByTestId(`contest-event-${state.eventId}`);
    await expect(eventChoice).toContainText(state.eventName);
    await eventChoice.click();
    await expect(eventChoice).toBeChecked();
    // One team a tier is the tiered format; the playoffs offer other formats too.
    await page.getByTestId('contest-format-TIERED').click();
    await expect(page.getByTestId('contest-format-TIERED')).toBeChecked();
    // The league's default setup fills the rules once its presets arrive; the commissioner waits
    // for it, then edits its rules by hand (every contest starts from a setup, #2014).
    await expect(page.getByRole('radiogroup', { name: 'Start from' }).locator('[aria-checked="true"]')).toHaveCount(1);
    await page.getByTestId('contest-tiered-picks-per-tier').fill('1');
    await page.getByTestId('contest-tiered-counted-scores').fill(String(state.picks.length));
  });

  await test.step('score a win 1, doubling each round, add 1 a seed for an upset, name the contest, and create it', async () => {
    await page.getByTestId('contest-scoring-points-per-win').fill(String(SCORING.pointsPerWin));
    await page.getByTestId('contest-scoring-round-multiplier').fill(String(SCORING.roundMultiplier));
    await page.getByTestId('contest-scoring-upset-bonus-per-seed').fill(String(SCORING.upsetBonusPerSeed));
    await expect(page.getByTestId('contest-scoring-upset-bonus-per-seed')).toHaveValue(String(SCORING.upsetBonusPerSeed));
    await page.getByTestId('contest-name').fill(run.contestName);
    const created = await submitAndRead<{ contest: { id: string; sport?: string | null } }>(
      page,
      'create-contest-submit',
      'POST',
      `/api/v1/leagues/${state.leagueId}/contests`,
    );
    expect(created.contest.sport).toBe('BASKETBALL');
    state.contestId = created.contest.id;
    await expect(page.getByTestId('manage-contest-page')).toBeVisible();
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

test('act 3: a new member joins by the link and submits one team from each tier, each offered by its seed, with no tiebreaker to choose', async ({ page }) => {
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

  await test.step(`pick seeds ${state.picks.map((pick) => String(pick.seedNumber)).join(', ')}, one from each tier, and submit`, async () => {
    for (const pick of state.picks) {
      const choice = page.getByTestId(`contest-entry-participant-${pick.id}`);
      await expect(choice).toContainText(`(${String(pick.seedNumber)}) ${pick.participant.name}`);
      await submitAndRead(page, `contest-entry-participant-${pick.id}`, 'PUT', `/api/v1/selections/${state.contestId}/entries/${state.entryId}/picks/${pick.id}`);
      await expect(page.getByTestId(`contest-entry-selected-${pick.id}`)).toBeVisible();
    }
    await expect(page.getByTestId('contest-entry-tiebreaker-select')).toHaveCount(0);
    await submitAndRead(
      page,
      'contest-entry-submit',
      'POST',
      `${await entrySlotRoute(page.request, state.contestId, state.entryId, state.eventId)}/submit`,
    );
    await expect(page.getByTestId(`contest-board-entry-${state.entryId}`)).toBeVisible();
  });

  await test.step('the member logs out', async () => {
    await logOut(page);
  });
});

test('act 4: the feed reports the playoffs; the knockout leaderboard follows the first round, and the end of the final completes them and settles the contest at what the set\'s results score', async ({ page }) => {
  test.setTimeout(300_000);
  const state = requireJourney();
  const { run } = state;
  const results = seriesResults(state.field, state.roundOfSlotKind);
  const firstRound = Math.min(...results.map((result) => result.roundNumber));
  const afterFirstRound = pointsOf(state.picks, results.filter((result) => result.roundNumber === firstRound));
  const afterFinal = pointsOf(state.picks, results);
  const total = (points: ReadonlyMap<string, number>) => [...points.values()].reduce((sum, each) => sum + each, 0);
  const upsets = results.filter((result) => result.roundNumber === firstRound && state.picks.some((pick) => pick.id === result.winner.id) && upsetBonusOf(result) > 0)
    .map((result) => ({ pick: result.winner, bonus: upsetBonusOf(result) }));
  const outInFirstRound = new Set(results.filter((result) => result.roundNumber === firstRound).map((result) => result.loser.id));

  await test.step('root admin signs in', async () => {
    await adminSignIn(page, readAdminCredentials());
  });

  await test.step('the feed reports the first round, every series of it to its end', async () => {
    await play(firstRoundEndOf(state.roundOfSlotKind));
  });

  await test.step(`after the first round the entry has ${String(total(afterFirstRound))}, its upset bonus among it, and a team out in the first round shows as out`, async () => {
    // Picks and the bonus have to meet the set's results: an upset among the picks shows its bonus.
    expect(upsets.length, 'a pick wins a first-round series as the worse seed').toBeGreaterThan(0);
    // The board is rebuilt in a background job a moment after the results load (#1463).
    await expect.poll(async () => (await readKnockoutLeaderboard(page, state.contestId, state.entryId)).total, {
      message: 'the board shows the first round once its rebuild has run',
      timeout: 60_000,
    }).toBe(total(afterFirstRound));
    const read = await readKnockoutLeaderboard(page, state.contestId, state.entryId);
    expect(pointsByRow(read)).toEqual(Object.fromEntries(afterFirstRound));

    await page.goto(`/league/${run.leagueCode}/contests/${state.contestId}`);
    await expect(page.getByTestId(`contest-leaderboard-total-${state.entryId}`)).toHaveText(String(total(afterFirstRound)));
    // The root admin has no entry of their own, so every row starts closed: Show all details opens them.
    await page.getByTestId('contest-leaderboard-toggle-all').click();
    await expect(page.getByTestId(`contest-leaderboard-entry-toggle-${state.entryId}`)).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('contest-leaderboard-upset-bonus-header')).toBeVisible();
    for (const { pick, bonus } of upsets) {
      await expect(page.getByTestId(`contest-leaderboard-pick-upset-bonus-${state.entryId}-${pickOf(read, pick).pickId}`)).toHaveText(`+${String(bonus)}`);
    }
    for (const pick of state.picks) {
      const status = page.getByTestId(`contest-leaderboard-pick-status-${state.entryId}-${pickOf(read, pick).pickId}`);
      await (outInFirstRound.has(pick.id) ? expect(status).toHaveText(/^Out · /) : expect(status).toHaveText('In'));
    }
    await expect(page.getByTestId('contest-leaderboard-settled-note')).toHaveCount(0);
  });

  await test.step('the feed reports the rest of the playoffs, which completes them', async () => {
    const through = scoresDueOf(NBA_PLAYOFFS).at(-1);
    if (through === undefined) throw new Error('the set reports no scores for the playoffs');
    await play(through);
    await expect.poll(async () => {
      const { event } = (await (await expectOk(page.request.get(`/api/v1/events/${state.eventId}`), 'read the playoffs')).json()) as { event: { status: string } };
      return event.status;
    }, { message: 'the playoffs complete once the final is reported', timeout: 120_000 }).toBe('COMPLETED');
  });

  await test.step(`the settled entry scores ${String(total(afterFinal))} with the upset bonus, the champion is shown, and the leaderboard says it is final`, async () => {
    // The contest settles in a background job a short while after the event completes (#1448).
    await expect.poll(async () => {
      const managed = await page.request.get(
        `/api/v1/leagues/${state.leagueId}/contest-management/contests/${state.contestId}`,
      );
      expect(managed.ok(), `GET the managed contest answered ${managed.status()}`).toBe(true);
      const { contest } = (await managed.json()) as { contest: { status: string } };
      return contest.status;
    }, { message: 'the contest settles once the event completes', timeout: 150_000 }).toBe('COMPLETED');

    const read = await readKnockoutLeaderboard(page, state.contestId, state.entryId);
    expect(read.total).toBe(total(afterFinal));
    expect(read.position).toBe(1);
    expect(pointsByRow(read)).toEqual(Object.fromEntries(afterFinal));

    await page.goto(`/league/${run.leagueCode}/contests/${state.contestId}`);
    await expect(page.getByTestId('contest-leaderboard-settled-note')).toBeVisible();
    await expect(page.getByTestId(`contest-leaderboard-total-${state.entryId}`)).toHaveText(String(total(afterFinal)));
    // The root admin has no entry of their own, so every row starts closed: Show all details opens them.
    await page.getByTestId('contest-leaderboard-toggle-all').click();
    await expect(page.getByTestId(`contest-leaderboard-entry-toggle-${state.entryId}`)).toHaveAttribute('aria-expanded', 'true');
    const champion = championOf(results);
    if (!state.picks.some((pick) => pick.id === champion.id)) throw new Error('the picks hold no champion');
    const rounds = new Set(results.map((result) => result.roundNumber)).size;
    await expect(page.getByTestId(`contest-leaderboard-pick-status-${state.entryId}-${pickOf(read, champion).pickId}`)).toHaveText('Champion');
    await expect(page.getByTestId(`contest-leaderboard-pick-wins-${state.entryId}-${pickOf(read, champion).pickId}`)).toHaveText(String(rounds));
    for (const pick of state.picks.filter((each) => each !== champion)) {
      await expect(page.getByTestId(`contest-leaderboard-pick-status-${state.entryId}-${pickOf(read, pick).pickId}`)).toHaveText(/^Out · /);
    }
  });

  await test.step('root admin logs out', async () => {
    await logOut(page);
  });
});

/** The journey's loaded event, once act 1 has found it. */
function event(): { sportLeagueId: string } {
  const { sportLeagueId } = requireJourney();
  return { sportLeagueId };
}

/** The seats the set gives the playoffs: each team's seed, by the id its documents name it by. */
function seatsOf() {
  const seats = setOf(NBA_PLAYOFFS).seats.find((each) => each.eventExternalId === NBA_PLAYOFFS.eventExternalId);
  if (seats === undefined) throw new Error(`the set seats no event "${NBA_PLAYOFFS.eventExternalId}"`);
  return seats.seats;
}

/** Each team's games, as the set's last scores report them, by the id its documents name the game by. */
function finalGamesOf() {
  const scores = setOf(NBA_PLAYOFFS).documents.flatMap(({ document }) => (
    document.kind === 'SCORES' && document.scores.category === 'GAME' && document.eventReadId === NBA_PLAYOFFS.eventExternalId ? [document.scores.games] : []
  )).at(-1);
  if (scores === undefined) throw new Error('the set reports no scores for the playoffs');
  return new Map(scores.map((game) => [game.providerGameId, game]));
}

/**
 * Every series as the set played it: its round (the bracket's round of the slot kind the set places
 * it in), and the team that won more of its games over the one that won fewer, each as its field
 * row: the row of the team the set's field names by that id.
 */
function seriesResults(field: readonly FieldRow[], roundOfSlotKind: Readonly<Record<string, number>>): SeriesResult[] {
  const setField = loadedFieldOf(NBA_PLAYOFFS);
  const rowOf = (teamExternalId: string): FieldRow => {
    const name = setField.participants.find((each) => each.externalId === teamExternalId)?.name;
    const row = field.find((each) => each.participant.name === name);
    if (row === undefined) throw new Error(`the loaded field has no row for the set's team ${teamExternalId}`);
    return row;
  };
  const games = finalGamesOf();
  return (setField.games ?? []).map((match) => {
    const slotKind = slotKindOf(match);
    const roundNumber = roundOfSlotKind[slotKind] as number | undefined;
    if (roundNumber === undefined) throw new Error(`the bracket has no round in the slot kind ${slotKind}`);
    const wins = new Map<string, number>();
    for (const { providerGameId } of match.games) {
      const game = games.get(providerGameId);
      if (game?.state !== 'FINAL' || game.homeScore === null || game.awayScore === null) throw new Error(`the set's last scores leave game ${providerGameId} unfinished`);
      const winner = game.homeScore > game.awayScore ? game.homeTeamExternalId : game.awayTeamExternalId;
      wins.set(winner, (wins.get(winner) ?? 0) + 1);
    }
    if (match.teams === null) throw new Error('the set\'s last field leaves a series\' teams unknown');
    const { homeExternalId, awayExternalId } = match.teams;
    const [winner, loser] = (wins.get(homeExternalId) ?? 0) > (wins.get(awayExternalId) ?? 0) ? [homeExternalId, awayExternalId] : [awayExternalId, homeExternalId];
    return { roundNumber, winner: rowOf(winner), loser: rowOf(loser) };
  });
}

/** A win's upset bonus: the seed difference, a bonus a seed, when the worse seed wins. */
function upsetBonusOf(result: SeriesResult): number {
  return Math.max(0, (result.winner.seedNumber ?? 0) - (result.loser.seedNumber ?? 0)) * SCORING.upsetBonusPerSeed;
}

type FieldMatch = NonNullable<ReturnType<typeof loadedFieldOf>['games']>[number];

/** The slot kind a match of the set's field is placed in: a test data match names its slot by its code. */
function slotKindOf(match: FieldMatch): string {
  if (match.slotPlace?.matchType !== 'PROVIDER_CODE') throw new Error('the set places a match by no slot code');
  return match.slotPlace.code;
}

/** The team that won the last round. */
function championOf(results: readonly SeriesResult[]): FieldRow {
  const lastRound = Math.max(...results.map((result) => result.roundNumber));
  const final = results.find((result) => result.roundNumber === lastRound);
  if (final === undefined) throw new Error('the set plays no final');
  return final.winner;
}

/**
 * The member's picks, one a tier, chosen from the set's results so the board has something to
 * show: the champion in its tier; in another, the team with the biggest first-round upset, so its
 * bonus shows; and otherwise the worst seed.
 */
function picksOf(field: readonly FieldRow[], results: readonly SeriesResult[]): FieldRow[] {
  const champion = championOf(results);
  const firstRound = Math.min(...results.map((result) => result.roundNumber));
  const upsetBonusOfRow = (row: FieldRow) => Math.max(0, ...results.filter((result) => result.roundNumber === firstRound && result.winner.id === row.id).map(upsetBonusOf));
  const tiers = new Map<string, FieldRow[]>();
  for (const row of field) {
    const tierId = row.valuation?.sportEventTierId;
    if (tierId == null) throw new Error(`field row ${row.id} has no tier`);
    tiers.set(tierId, [...(tiers.get(tierId) ?? []), row]);
  }
  return [...tiers.values()].map((rows) => rows.find((row) => row.id === champion.id)
    ?? rows.reduce((best, row) => {
      const [bonus, bestBonus] = [upsetBonusOfRow(row), upsetBonusOfRow(best)];
      return bonus > bestBonus || (bonus === bestBonus && (row.seedNumber ?? 0) > (best.seedNumber ?? 0)) ? row : best;
    }));
}

/** What each pick scores from the series given, by its field row: each win's round points, doubling each round, and the upset bonus. */
function pointsOf(picks: readonly FieldRow[], results: readonly SeriesResult[]): Map<string, number> {
  const firstRound = Math.min(...results.map((result) => result.roundNumber));
  return new Map(picks.map((pick) => [pick.id, results.filter((result) => result.winner.id === pick.id).reduce((sum, result) => (
    sum + SCORING.pointsPerWin * SCORING.roundMultiplier ** (result.roundNumber - firstRound) + upsetBonusOf(result)
  ), 0)]));
}

/** The moment of the set's first scores report that has every game of the first round final. */
function firstRoundEndOf(roundOfSlotKind: Readonly<Record<string, number>>): string {
  const firstRound = Math.min(...Object.values(roundOfSlotKind));
  const firstRoundGames = (loadedFieldOf(NBA_PLAYOFFS).games ?? [])
    .filter((match) => roundOfSlotKind[slotKindOf(match)] === firstRound)
    .flatMap((match) => match.games.map((game) => game.providerGameId));
  const set = setOf(NBA_PLAYOFFS);
  const report = set.documents.find(({ document }) => {
    if (document.kind !== 'SCORES' || document.scores.category !== 'GAME' || document.eventReadId !== NBA_PLAYOFFS.eventExternalId) return false;
    const { games } = document.scores;
    return firstRoundGames.every((gameId) => games.some((game) => game.providerGameId === gameId && game.state === 'FINAL'));
  });
  if (report?.dueAt == null) throw new Error('the set never reports the first round finished');
  return report.dueAt;
}

/** Has the feed report the playoffs through `through`, one of the set's own instants (`playLoadedSet`). */
async function play(through: string): Promise<void> {
  const { baseURL } = test.info().project.use;
  if (baseURL === undefined) throw new Error('the suite has no base URL');
  const rows = await playLoadedSet(baseURL, readAdminCredentials(), NBA_PLAYOFFS, through);
  expect(refusedRows(rows), 'the playoffs\' documents load').toEqual([]);
}

type KnockoutPickRead = {
  pickId: string;
  sportEventParticipantId: string;
  knockout: { points: number; wins: number; upsetBonusPoints: number; isAlive: boolean } | null;
};

type KnockoutLeaderboardRead = {
  total: number | null;
  position: number | null;
  picks: KnockoutPickRead[];
};

/** The entry's row of the contest leaderboard, as the API serves it to the signed-in user. */
async function readKnockoutLeaderboard(page: Page, contestId: string, entryId: string): Promise<KnockoutLeaderboardRead> {
  const response = await page.request.get(`/api/v1/contests/${contestId}/leaderboard`);
  expect(response.ok(), `GET the leaderboard answered ${response.status()}`).toBe(true);
  const body = (await response.json()) as {
    scoringDefinitionId: string;
    entries: Array<{ entryId: string; position: number | null; totalScoreText: string | null; picks: KnockoutPickRead[] }>;
  };
  expect(body.scoringDefinitionId).toBe('KNOCKOUT_ROUND_POINTS');
  const entry = body.entries.find((candidate) => candidate.entryId === entryId);
  if (!entry) {
    throw new Error(`entry ${entryId} is not on the leaderboard`);
  }
  // A points total is shown as its number ("25"), so it reads back as one.
  return { total: entry.totalScoreText === null ? null : Number(entry.totalScoreText), position: entry.position, picks: entry.picks };
}

function pickOf(read: KnockoutLeaderboardRead, row: FieldRow): KnockoutPickRead {
  const pick = read.picks.find((candidate) => candidate.sportEventParticipantId === row.id);
  if (!pick) {
    throw new Error(`the entry has no pick of the ${String(row.seedNumber)} seed`);
  }
  return pick;
}

/** Each pick's knockout points, keyed by its field row. */
function pointsByRow(read: KnockoutLeaderboardRead): Record<string, number | null> {
  return Object.fromEntries(read.picks.map((pick) => [pick.sportEventParticipantId, pick.knockout?.points ?? null]));
}
