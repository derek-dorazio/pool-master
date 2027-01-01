import {
  acceptInvitation,
  autoAssignEventSlotPrices,
  autoAssignEventSlotTiers,
  createContest,
  enterGameStatus,
  enterContest,
  generateInviteLink,
  getContest,
  getEventSchedule,
  getGamePicks,
  getContestEntryStanding,
  listContestEntries,
  getPickEmLeaderboard,
  listEventParticipants,
  openContest,
  getEvent,
  releaseEvent,
  saveGamePicks,
  submitGamePicks,
  updateEvent,
} from '@poolmaster/contract/sdk';
import type { HeadToHeadEvent } from '@poolmaster/test-data-documents';
import {
  LeaderboardKind,
  ContestEntryStatus,
  ContestStatus,
  ContestType,
  Sport,
  SurvivorWeekOutcome,
  GameSidePickRefusal,
} from '@poolmaster/shared/domain';
import {
  GamePicksResponseSchema,
  SportEventScheduleResponseSchema,
  ContestEntryListResponseSchema,
} from '@poolmaster/shared/dto';
import { buildLeagueWithCommissioner, buildRegisteredUser, promoteToRootAdmin, contestTemplateFor, setEventSlotsStatus } from './builders';
import {
  cleanupFunctionalData,
  disconnectFunctionalPrisma,
  expectFunctionalError,
  getFunctionalPrisma,
} from './setup';
import { entrySlotIdOf } from '../support/entry-slots';
import { standingSlotOfEventRow } from '../support/contest-rows';
import { expectDefined } from '../support/expect-defined';
import { openedSurvivorBoard } from '../support/opened-weekly-boards';
import { expectEntryStanding } from '../support/registered-schema';
import { adaptersOver, seedUnit } from '../support/adapters-over';
import { systemJobRequests } from '../support/failed-jobs';
import { activateEventContestsJob } from '../../packages/core-api/src/modules/events/event-contests-job-requests';
import { unlinkContestsFromSportEvents } from '../support/contest-event-links';
import { standardPricingFor } from './standard-pricing';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { sportRowKeys } from '../support/sport-rows';
import { dtoSideTeam } from '../support/match-requests';
import { unmappedSlotFor } from '../support/sync-slots';
import { deleteTestDataLeagues, headToHeadSeason, loadedEventId, testDataCalendar, testDataLeague, weekGameKey, weekOfGames, type TestDataLeague, type TestHeadToHeadSeason } from '../support/test-data-league';
import { tierSetSlotPath } from './tier-set-slot';
import { weekPlaceOf } from './survivor-week-place';

// A two-week survivor season end to end over HTTP (#719). An admin releases two weeks, each four
// unlinked basketball games between the same eight teams. A commissioner runs a survivor contest
// over both weeks, and three teams enter.
//
// Week 1: Alice picks Duke, Bob Vermont, Cara Houston. A save of two picks is refused, and a new
// pick replaces the entry's old one. Duke and Houston win: Bob is out.
//
// Week 2: Alice may not pick Duke again, so she picks Purdue; Bob, out, may not pick at all; Cara
// leaves her week in draft past kickoff, which puts her out. Purdue wins and the contest
// completes with weeks survived as the total: Alice 2, Cara 1, Bob 0.
//
// The weeks are loaded a few days ahead, so the server's real clock never reaches either: the admin
// holds each one's automatic lifecycle and starts and completes it by status.

const RUN = `survivor-season-${Date.now()}`;
const TEAMS = ['Duke', 'Vermont', 'Houston', 'Texas', 'Purdue', 'Akron', 'Baylor', 'Colgate'];

const created = { sportEventIds: new Set<string>() };

async function cleanup(): Promise<void> {
  const db = getFunctionalPrisma();
  const eventIds = [...created.sportEventIds];
  if (eventIds.length) {
    await db.contestEntryRoundMatchPrediction.deleteMany({ where: { sportEventRoundMatch: { sportEventId: { in: eventIds } } } });
    await unlinkContestsFromSportEvents(db, eventIds);
  }
  await deleteTestDataLeagues(db);
}

afterAll(async () => {
  await cleanupFunctionalData();
  await cleanup();
  await disconnectFunctionalPrisma();
});

type Client = Awaited<ReturnType<typeof buildRegisteredUser>>['client'];
type Side = 'home' | 'away';

/**
 * What settlement saved of a survivor contest, read from the tables (#3969): each entry's saved
 * picks as [week, result, points, whether the saved team is the one it named], each week's counted
 * games and tiebreaker actual, each entry's week row as [week, outcome, cause, lives lost, correct
 * picks], and its season row as [weeks survived, the week it went out].
 */
async function savedSurvivorFacts(contestId: string, weekEventIds: readonly string[]) {
  const db = getFunctionalPrisma();
  const weekSlots = await Promise.all(weekEventIds.map((eventId) => standingSlotOfEventRow(db, contestId, eventId)));
  const weekOfSlot = (slotId: string | null) => (slotId === null ? null : weekSlots.indexOf(slotId) + 1);
  const [picks, slots, weeks, seasons] = await Promise.all([
    db.contestEntryRoundMatchPrediction.findMany({
      where: { contestEntry: { contestId } },
      select: { contestEntryId: true, sportEventParticipantId: true, settledResult: true, settledPoints: true, settledSportEventParticipantId: true, sportEventRoundMatch: { select: { sportEventId: true } } },
    }),
    db.contestSeasonSlot.findMany({ where: { contestId }, select: { id: true, tiebreakerActual: true, countedGameCount: true } }),
    db.contestEntrySlotStanding.findMany({ where: { contestId }, select: { contestEntryId: true, contestSeasonSlotId: true, correctPickCount: true, survivorWeek: { select: { outcome: true, cause: true, livesLost: true } } } }),
    db.contestEntryStanding.findMany({ where: { contestId }, select: { contestEntryId: true, correctPickCount: true, survivor: { select: { weeksSurvived: true, outContestSeasonSlotId: true } } } }),
  ]);
  const byEntry = <T,>(rows: readonly (readonly [string, T])[]) => {
    const grouped: Record<string, T[]> = {};
    for (const [entryId, row] of rows) (grouped[entryId] ??= []).push(row);
    for (const list of Object.values(grouped)) list.sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
    return grouped;
  };
  return {
    picks: byEntry(picks.map((pick) => [pick.contestEntryId, [
      weekEventIds.indexOf(pick.sportEventRoundMatch.sportEventId) + 1, pick.settledResult, pick.settledPoints,
      pick.settledResult === null ? null : pick.settledSportEventParticipantId === pick.sportEventParticipantId,
    ]] as const)),
    slots: weekSlots.map((slotId) => {
      const slot = expectDefined(slots.find((row) => row.id === slotId));
      return [slot.tiebreakerActual, slot.countedGameCount];
    }),
    weeks: byEntry(weeks.map((week) => [week.contestEntryId, [
      weekOfSlot(week.contestSeasonSlotId), week.survivorWeek?.outcome ?? null, week.survivorWeek?.cause ?? null, week.survivorWeek?.livesLost ?? null, week.correctPickCount,
    ]] as const)),
    seasons: Object.fromEntries(seasons.map((season) => [season.contestEntryId, [
      season.correctPickCount, season.survivor?.weeksSurvived ?? null, weekOfSlot(season.survivor?.outContestSeasonSlotId ?? null),
    ]])),
  };
}

/**
 * A basketball conference of the run's own with its weeks loaded as their feed states them, a week
 * apart from the first: each four unlinked games an hour apart, game 1 first, Duke-Vermont,
 * Houston-Texas, Purdue-Akron, Baylor-Colgate.
 */
async function loadedWeeks(a: Client, names: readonly string[], run = RUN) {
  const db = getFunctionalPrisma();
  const conference = await testDataLeague(db, { sport: Sport.BASKETBALL, name: `Survivor Conference ${run}` });
  const { key: slotKey } = await unmappedSlotFor(db, { sportLeagueId: conference.sportLeagueId, seasonIds: [conference.seasonId] });
  const calendar = testDataCalendar();
  const weeks = names.map((name, index) => weekOfGames({
    externalId: name, name: `${name} ${run}`, slotKey, teams: TEAMS, kickoffs: [0, 1, 2, 3].map((game) => calendar.at(index * 7, 17 + game)),
  }));
  const season = headToHeadSeason(conference, calendar, { teams: TEAMS.map((team) => ({ externalId: team, name: `${team} ${run}` })), events: weeks });
  await season.load(a);
  return { conference, season, weeks };
}

/** A loaded week released, its automatic lifecycle held, with what the test picks and plays its games by. */
async function releasedWeek(a: Client, conference: TestDataLeague, season: TestHeadToHeadSeason, week: HeadToHeadEvent | undefined) {
  if (week === undefined) throw new Error('The week was not loaded');
  const eventId = await loadedEventId(a, conference, week.externalId);
  created.sportEventIds.add(eventId);
  // The admin holds the week's automatic lifecycle, and starts and completes it by status.
  expect((await updateEvent({ throwOnError: false, client: a, path: { eventId }, body: { autoLifecycleEnabled: false } })).response?.status).toBe(200);
  // Release asks every event for its roster setup too: tiers and prices.
  expect((await autoAssignEventSlotTiers({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: { tierSize: 2 } })).response?.status).toBe(200);
  expect((await autoAssignEventSlotPrices({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: await standardPricingFor(a) })).response?.status).toBe(200);
  const released = await releaseEvent({ throwOnError: false, client: a, path: { eventId } });
  expect([released.error, (await getEvent({ client: a, path: { eventId } })).data.event.status]).toEqual([undefined, 'SCHEDULED']);

  const games = expectMatchesSchema(SportEventScheduleResponseSchema, (await getEventSchedule({ client: a, path: { eventId } })).data).matches;
  const game = (matchNumber: number) => expectDefined(games.find((match) => match.matchNumber === matchNumber), `game ${matchNumber}`);
  /** A pick of game `matchNumber`'s home or away team. */
  const pick = (matchNumber: number, side: Side) => ({
    sportEventRoundMatchId: game(matchNumber).id,
    sportEventParticipantId: expectDefined(dtoSideTeam(game(matchNumber), side === 'home' ? 2 : 1)),
  });
  /** The feed states games final, once each has kicked off: for each `[matchNumber, side]`, `side` wins it. One load states them all. */
  const results = async (...won: ReadonlyArray<readonly [number, Side]>) => {
    await season.play(a, won.map(([matchNumber, side]) => (
      { eventExternalId: week.externalId, gameExternalId: weekGameKey(week.externalId, matchNumber), final: side === 'home' ? { homeScore: 70, awayScore: 60 } : { homeScore: 60, awayScore: 70 } }
    )));
  };
  const result = (matchNumber: number, side: Side) => results([matchNumber, side]);
  /** The admin calls off game `matchNumber`, as for a postponed game. */
  const cancel = async (matchNumber: number) => {
    const gameOne = expectDefined(game(matchNumber).games.find((each) => each.gameNumber === 1), `game ${matchNumber}'s Game 1`);
    const cancelled = await enterGameStatus({ throwOnError: false, client: a, path: { eventId, gameId: gameOne.id }, body: { status: 'CANCELLED', note: 'Called off mid-week' } });
    expect([cancelled.error, cancelled.response?.status]).toEqual([undefined, 200]);
  };
  return { eventId, gameId: (matchNumber: number) => game(matchNumber).id, pick, result, results, cancel };
}

describe('SDK Functional: a survivor season (#719)', () => {
  it('puts an entry out after a loss or a week left in draft, refuses a team picked before and any pick of an entry that is out, and completes the contest on weeks survived', async () => {
    const db = getFunctionalPrisma();
    // The migration's reference row, restored in case an earlier suite cleared the sports table.
    await db.sport.upsert({
      where: { sport: Sport.BASKETBALL },
      create: { sport: Sport.BASKETBALL, ...sportRowKeys(Sport.BASKETBALL) },
      update: {},
    });
    const admin = await buildRegisteredUser({ displayName: 'Survivor Director' });
    await promoteToRootAdmin(admin);
    const a = admin.client;

    // --- Two released weeks of the same four games -----------------------------------------------
    const { conference, season, weeks: [first, second] } = await loadedWeeks(a, ['Survivor Week 1', 'Survivor Week 2']);
    const week1 = await releasedWeek(a, conference, season, first);
    const week2 = await releasedWeek(a, conference, season, second);
    const duke = expectDefined(expectDefined((await listEventParticipants({ client: a, path: { eventId: week1.eventId } })).data).participants.find((row) => row.participant.name === `Duke ${RUN}`), 'Duke');

    // --- A survivor contest over both weeks, entered by three teams ------------------------------
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Survivor Commissioner', leagueName: `Survivor Pool ${RUN}` });
    const join = async (displayName: string) => {
      const member = await buildRegisteredUser({ displayName });
      const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
      await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });
      return member;
    };
    const alice = commissioner;
    const bob = await join('Survivor Bob');
    const cara = await join('Survivor Cara');
    const contest = await createContest({
      throwOnError: false,
      client: alice.client,
      path: { id: league.id },
      body: {
        name: `Survivor ${RUN}`,
        sportEventIds: [week1.eventId, week2.eventId],
        templateId: await contestTemplateFor([week1.eventId, week2.eventId], ContestType.SURVIVOR),
        contestType: ContestType.SURVIVOR,
        configuration: { contestType: ContestType.SURVIVOR, maxEntriesPerSquad: 1 },
      },
    });
    expect([contest.error, contest.response?.status]).toEqual([undefined, 201]);
    const contestId = expectDefined(contest.data).contest.id;
    expect((await openContest({ client: alice.client, path: { id: league.id, contestId } })).data.contest.status).toBe(ContestStatus.OPEN);
    const entryOf = async (client: Client) => expectDefined((await enterContest({ client, path: { contestId } })).data).entry.id;
    const entries = { alice: await entryOf(alice.client), bob: await entryOf(bob.client), cara: await entryOf(cara.client) };
    const path = (week: { eventId: string }, entryId: string) => ({ contestId, entryId, contestSeasonSlotId: entrySlotIdOf(expectDefined(contest.data).contest, week.eventId) });
    const contestStatus = async () => expectDefined((await getContest({ client: bob.client, path: { contestId } })).data).contest.status;

    /** Each entry's place, whether it is in, the week it went out, its weeks survived and each week's outcome, keyed by entry. */
    const board = async () => {
      const read = await openedSurvivorBoard(cara.client, contestId);
      return Object.fromEntries(read.entries.map((entry) => [entry.id, [
        // The week that put it out, by its place among the board's weeks (#2634: keyed by slot).
        entry.displayPosition, entry.alive, weekPlaceOf(read, entry.eliminatedInSlotId), entry.totalText, entry.weeks.map((week) => week.outcome),
      ]]));
    };

    // --- Week 1: one pick each ---------------------------------------------------------------------
    expectFunctionalError(
      await saveGamePicks({ throwOnError: false, client: alice.client, path: path(week1, entries.alice), body: { picks: [week1.pick(1, 'home'), week1.pick(2, 'home')] } }),
      { status: 409, code: 'PREDICTION_ONE_PICK_REQUIRED' },
    );
    // Alice picks Houston, then Duke in its place.
    await saveGamePicks({ client: alice.client, path: path(week1, entries.alice), body: { picks: [week1.pick(2, 'home')] } });
    const aliceWeek1 = expectMatchesSchema(GamePicksResponseSchema, (await saveGamePicks({
      client: alice.client, path: path(week1, entries.alice), body: { picks: [week1.pick(1, 'home')] },
    })).data);
    expect(aliceWeek1).toMatchObject({
      contestType: ContestType.SURVIVOR, mode: null, pickedCount: 1, tiebreakerMatchId: null, submitRefusal: null,
      survivor: { eliminatedInSlotId: null },
    });
    expect(aliceWeek1.games.flatMap((game) => (game.pick ? [game.sportEventRoundMatchId] : []))).toEqual([week1.gameId(1)]);
    for (const [client, entryId, pick] of [
      [alice.client, entries.alice, week1.pick(1, 'home')],
      [bob.client, entries.bob, week1.pick(1, 'away')],
      [cara.client, entries.cara, week1.pick(2, 'home')],
    ] as const) {
      await saveGamePicks({ client, path: path(week1, entryId), body: { picks: [pick] } });
      expect((await submitGamePicks({ body: {}, client, path: path(week1, entryId) })).data.status).toBe(ContestEntryStatus.SUBMITTED);
    }
    // Each team's own row of the entry list names its pick of the week the contest is on, and no other team's.
    const currentPicks = async (client: Client) => Object.fromEntries(
      expectMatchesSchema(ContestEntryListResponseSchema, (await listContestEntries({ client, path: { contestId } })).data).entries.map(({ id, currentPick }) => [id, currentPick && { ...currentPick, team: TEAMS.find((team) => currentPick.team.includes(team)) }]));
    const week1SlotId = path(week1, entries.alice).contestSeasonSlotId;
    expect(await currentPicks(alice.client)).toEqual({ [entries.alice]: { contestSeasonSlotId: week1SlotId, team: 'Duke', teamShortName: null }, [entries.bob]: null, [entries.cara]: null });
    expect(await currentPicks(bob.client)).toEqual({ [entries.alice]: null, [entries.bob]: { contestSeasonSlotId: week1SlotId, team: 'Vermont', teamShortName: null }, [entries.cara]: null });

    // A survivor pool has its own leaderboard: the pick'em one refuses it.
    expectFunctionalError(await getPickEmLeaderboard({ throwOnError: false, client: bob.client, path: { contestId } }), { status: 400, code: 'CONTEST_FORMAT_MISMATCH' });

    // --- Week 1 plays: Duke and Houston win, so Bob's Vermont is out ------------------------------
    // The go-live job an earlier write asked for (opening the contest asks for one) can still be
    // waiting when the week starts: the start joins it rather than queueing another, and still
    // answers only once it has run, so the contest reads live.
    await seedUnit(db, async () => adaptersOver(db).backgroundJobs.enqueueReturning({ ...activateEventContestsJob(systemJobRequests(db), week1.eventId), runAt: new Date(Date.now() + 3_000) }));
    expect((await setEventSlotsStatus(a, week1.eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    expect(await contestStatus()).toBe(ContestStatus.ACTIVE);
    await week1.results([1, 'home'], [2, 'home'], [3, 'home'], [4, 'home']);
    expect(await board()).toEqual({
      [entries.alice]: ['T1', true, null, '1', [SurvivorWeekOutcome.SURVIVED, null]],
      [entries.cara]: ['T1', true, null, '1', [SurvivorWeekOutcome.SURVIVED, null]],
      [entries.bob]: ['3', false, 1, '0', [SurvivorWeekOutcome.ELIMINATED, null]],
    });
    expect((await setEventSlotsStatus(a, week1.eventId, 'COMPLETED')).data.event.status).toBe('COMPLETED');
    expect(await contestStatus()).toBe(ContestStatus.ACTIVE);
    const frozenWeek1 = await db.contestEntrySlotStanding.findMany({ where: { contestId, contestSeasonSlotId: await standingSlotOfEventRow(db, contestId, week1.eventId) } });
    expect(Object.fromEntries(frozenWeek1.map((standing) => [standing.contestEntryId, [standing.totalScore, standing.displayPosition]]))).toEqual({
      [entries.alice]: [1, 'T1'],
      [entries.cara]: [1, 'T1'],
      [entries.bob]: [0, '3'],
    });

    // Week 1's picks now carry their week's outcome: Alice survived, Bob's one life is gone.
    const markOf = async (client: typeof alice.client, entryId: string) => expectMatchesSchema(GamePicksResponseSchema, (await getGamePicks({ client, path: path(week1, entryId) })).data)
      .games.flatMap((game) => (game.pick ? [game.pick.survivorOutcome] : []));
    expect(await markOf(alice.client, entries.alice)).toEqual([SurvivorWeekOutcome.SURVIVED]);
    expect(await markOf(bob.client, entries.bob)).toEqual([SurvivorWeekOutcome.ELIMINATED]);

    // --- Week 2: Duke is used up for Alice, and Bob is out -----------------------------------------
    const aliceWeek2 = expectMatchesSchema(GamePicksResponseSchema, (await getGamePicks({ client: alice.client, path: path(week2, entries.alice) })).data);
    const week1Name = expectDefined(aliceWeek2.survivor?.slotWeeks.find((week) => week.contestSeasonSlotId === aliceWeek1.contestSeasonSlotId)).name;
    expect(aliceWeek2.games.flatMap((game) => game.sides.flatMap((side) => (side.usedInSlot ? [[side.predictedTeam?.participantId, side.pickRefusal, side.usedInSlot]] : []))))
      .toEqual([[duke.participantId, GameSidePickRefusal.TEAM_USED, { contestSeasonSlotId: aliceWeek1.contestSeasonSlotId, name: week1Name }]]);
    expectFunctionalError(
      await saveGamePicks({ throwOnError: false, client: alice.client, path: path(week2, entries.alice), body: { picks: [week2.pick(1, 'home')] } }),
      { status: 409, code: 'PREDICTION_TEAM_ALREADY_USED' },
    );
    await saveGamePicks({ client: alice.client, path: path(week2, entries.alice), body: { picks: [week2.pick(3, 'home')] } });
    expect((await submitGamePicks({ body: {}, client: alice.client, path: path(week2, entries.alice) })).data.status).toBe(ContestEntryStatus.SUBMITTED);
    expectFunctionalError(
      await saveGamePicks({ throwOnError: false, client: bob.client, path: path(week2, entries.bob), body: { picks: [week2.pick(4, 'home')] } }),
      { status: 409, code: 'PREDICTION_ENTRY_ELIMINATED' },
    );
    // Cara picks Baylor and never submits.
    expect((await saveGamePicks({ client: cara.client, path: path(week2, entries.cara), body: { picks: [week2.pick(4, 'home')] } })).data.status)
      .toBe(ContestEntryStatus.DRAFT);

    // --- Week 2 plays: Purdue wins; Cara's week left in draft at kickoff puts her out ----------------
    expect((await setEventSlotsStatus(a, week2.eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    await week2.results([1, 'home'], [2, 'home'], [3, 'home'], [4, 'home']);
    expect((await setEventSlotsStatus(a, week2.eventId, 'COMPLETED')).data.event.status).toBe('COMPLETED');
    expect(await contestStatus()).toBe(ContestStatus.COMPLETED);
    expect(await board()).toEqual({
      [entries.alice]: ['1', true, null, '2', [SurvivorWeekOutcome.SURVIVED, SurvivorWeekOutcome.SURVIVED]],
      [entries.cara]: ['2', false, 2, '1', [SurvivorWeekOutcome.SURVIVED, SurvivorWeekOutcome.ELIMINATED]],
      [entries.bob]: ['3', false, 1, '0', [SurvivorWeekOutcome.ELIMINATED, null]],
    });
    // Bob's row opened on the week that put him out, and on the one he had no part in.
    const openedWeek = async (week: { eventId: string }, entryId: string) => {
      const { contestSeasonSlotId, ...rowPath } = path(week, entryId);
      return expectEntryStanding((await getContestEntryStanding({ client: cara.client, path: rowPath, query: { contestSeasonSlotId } })).data);
    };
    const bobWeek = (week: { eventId: string }) => openedWeek(week, entries.bob);
    const { picks: outWeek, ...bobRow } = await bobWeek(week1);
    expect(bobRow).toMatchObject({ displayPosition: '3', totalText: '0', standing: { kind: LeaderboardKind.SURVIVOR, alive: false } });
    expect(outWeek).toMatchObject({ kind: LeaderboardKind.SURVIVOR, outcome: SurvivorWeekOutcome.ELIMINATED });
    expect(outWeek.kind === LeaderboardKind.SURVIVOR && outWeek.pick?.team).toContain('Vermont');
    expect(outWeek.kind === LeaderboardKind.SURVIVOR && outWeek.pick?.game?.outcome).toBe('LOST');
    expect((await bobWeek(week2)).picks).toEqual({ kind: LeaderboardKind.SURVIVOR, outcome: null, pick: null });
    // Cara missed week 2; Bob, out before it, had nothing to miss there.
    const missed = async (entryId: string) => [(await openedWeek(week1, entryId)).slotMissed, (await openedWeek(week2, entryId)).slotMissed];
    expect(await missed(entries.cara)).toEqual([false, true]);
    expect(await missed(entries.bob)).toEqual([false, false]);
    const frozenSeason = await db.contestEntryStanding.findMany({ where: { contestId }, orderBy: { position: 'asc' } });
    expect(frozenSeason.map((standing) => [standing.contestEntryId, standing.totalScore, standing.displayPosition])).toEqual([
      [entries.alice, 2, '1'],
      [entries.cara, 1, '2'],
      [entries.bob, 0, '3'],
    ]);
  });

  it('lets a submitted pick on a game cancelled mid-week move to a later game that week, which then decides whether the entry survives', async () => {
    const run = `${RUN}-cancelled`;
    const db = getFunctionalPrisma();
    await db.sport.upsert({
      where: { sport: Sport.BASKETBALL },
      create: { sport: Sport.BASKETBALL, ...sportRowKeys(Sport.BASKETBALL) },
      update: {},
    });
    const admin = await buildRegisteredUser({ displayName: 'Survivor Cancel Director' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    const { conference, season, weeks: [only] } = await loadedWeeks(a, ['Survivor Cancel Week'], run);
    const week = await releasedWeek(a, conference, season, only);

    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Survivor Cancel Commissioner', leagueName: `Survivor Cancel Pool ${run}` });
    const contest = await createContest({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: {
        name: `Survivor Cancel ${run}`,
        sportEventIds: [week.eventId],
        templateId: await contestTemplateFor([week.eventId], ContestType.SURVIVOR),
        contestType: ContestType.SURVIVOR,
        configuration: { contestType: ContestType.SURVIVOR, maxEntriesPerSquad: 1 },
      },
    });
    const contestId = expectDefined(contest.data, JSON.stringify(contest.error)).contest.id;
    expect((await openContest({ client: commissioner.client, path: { id: league.id, contestId } })).data.contest.status).toBe(ContestStatus.OPEN);
    const entryId = expectDefined((await enterContest({ client: commissioner.client, path: { contestId } })).data).entry.id;
    const path = { contestId, entryId, contestSeasonSlotId: entrySlotIdOf(expectDefined(contest.data).contest, week.eventId) };

    // The entry picks Purdue (game 3) and submits; the week kicks off with game 1.
    await saveGamePicks({ client: commissioner.client, path, body: { picks: [week.pick(3, 'home')] } });
    expect((await submitGamePicks({ body: {}, client: commissioner.client, path })).data.status).toBe(ContestEntryStatus.SUBMITTED);
    expect((await setEventSlotsStatus(a, week.eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    await week.result(1, 'home');

    // Purdue's game is called off mid-week; the entry moves its pick to Baylor (game 4), still to play.
    // Game 3 never kicked off, so an ordinary swap would be allowed too: what this guards is that a
    // cancelled game (which no longer counts as SCHEDULED) does not lock the pick on it.
    await week.cancel(3);
    const moved = await saveGamePicks({ throwOnError: false, client: commissioner.client, path, body: { picks: [week.pick(4, 'home')] } });
    expect([moved.error, moved.response?.status]).toEqual([undefined, 200]);
    // The games listed leave out the cancelled one, so this shows the new pick, not that the old one
    // was cleared: the leaderboard below proves that.
    const picks = expectMatchesSchema(GamePicksResponseSchema, moved.data);
    expect([picks.status, picks.games.flatMap((game) => (game.pick ? [game.sportEventRoundMatchId] : []))])
      .toEqual([ContestEntryStatus.SUBMITTED, [week.gameId(4)]]);

    // Baylor loses: the moved pick, not the cancelled one (which would survive), decides the week, so
    // the entry is out.
    await week.result(2, 'home');
    await week.result(4, 'away');
    const entry = expectDefined((await openedSurvivorBoard(commissioner.client, contestId)).entries[0]);
    expect([entry.alive, entry.eliminatedInSlotId, entry.weeks.map((w) => w.outcome)]).toEqual([false, entry.weeks.at(0)?.contestSeasonSlotId, [SurvivorWeekOutcome.ELIMINATED]]);
  });
  it('keeps an entry of a two-life contest in after its first loss, shown LIFE_LOST, puts it out at its second, and settles the entries still in by lives left, then weeks survived', async () => {
    const run = `${RUN}-lives`;
    const db = getFunctionalPrisma();
    await db.sport.upsert({
      where: { sport: Sport.BASKETBALL },
      create: { sport: Sport.BASKETBALL, ...sportRowKeys(Sport.BASKETBALL) },
      update: {},
    });
    const admin = await buildRegisteredUser({ displayName: 'Survivor Lives Director' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    const { conference, season, weeks: [first, second] } = await loadedWeeks(a, ['Survivor Lives Week 1', 'Survivor Lives Week 2'], run);
    const week1 = await releasedWeek(a, conference, season, first);
    const week2 = await releasedWeek(a, conference, season, second);

    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Survivor Lives Commissioner', leagueName: `Survivor Lives Pool ${run}` });
    const join = async (displayName: string) => {
      const member = await buildRegisteredUser({ displayName });
      const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
      await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });
      return member;
    };
    const alice = commissioner;
    const bob = await join('Survivor Lives Bob');
    const cara = await join('Survivor Lives Cara');
    const contest = await createContest({
      throwOnError: false,
      client: alice.client,
      path: { id: league.id },
      body: {
        name: `Survivor Lives ${run}`,
        sportEventIds: [week1.eventId, week2.eventId],
        templateId: await contestTemplateFor([week1.eventId, week2.eventId], ContestType.SURVIVOR),
        contestType: ContestType.SURVIVOR,
        configuration: { contestType: ContestType.SURVIVOR, maxEntriesPerSquad: 1, lives: 2 },
      },
    });
    const contestId = expectDefined(contest.data, JSON.stringify(contest.error)).contest.id;
    expect((await openContest({ client: alice.client, path: { id: league.id, contestId } })).data.contest.status).toBe(ContestStatus.OPEN);
    const entryOf = async (client: Client) => expectDefined((await enterContest({ client, path: { contestId } })).data).entry.id;
    const entries = { alice: await entryOf(alice.client), bob: await entryOf(bob.client), cara: await entryOf(cara.client) };
    const path = (week: { eventId: string }, entryId: string) => ({ contestId, entryId, contestSeasonSlotId: entrySlotIdOf(expectDefined(contest.data).contest, week.eventId) });
    /** Each entry's place, whether it is in, its lives left, the week it went out, its weeks survived and each week's outcome. */
    const board = async () => {
      const answer = await openedSurvivorBoard(cara.client, contestId);
      return Object.fromEntries(answer.entries.map((entry) => [entry.id, [
        entry.displayPosition, entry.alive, entry.livesLeft, weekPlaceOf(answer, entry.eliminatedInSlotId), entry.totalText, entry.weeks.map((week) => week.outcome),
      ]]));
    };
    const pickAndSubmit = async (client: Client, week: Awaited<ReturnType<typeof releasedWeek>>, entryId: string, pick: ReturnType<typeof week1.pick>) => {
      await saveGamePicks({ client, path: path(week, entryId), body: { picks: [pick] } });
      expect((await submitGamePicks({ body: {}, client, path: path(week, entryId) })).data.status).toBe(ContestEntryStatus.SUBMITTED);
    };
    const playWeek = async (week: Awaited<ReturnType<typeof releasedWeek>>) => {
      expect((await setEventSlotsStatus(a, week.eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
      // Every home team wins.
      await week.results([1, 'home'], [2, 'home'], [3, 'home'], [4, 'home']);
      expect((await setEventSlotsStatus(a, week.eventId, 'COMPLETED')).data.event.status).toBe('COMPLETED');
    };

    // Week 1: Alice picks a winner; Bob and Cara each pick a loser and lose a life.
    await pickAndSubmit(alice.client, week1, entries.alice, week1.pick(1, 'home'));
    await pickAndSubmit(bob.client, week1, entries.bob, week1.pick(1, 'away'));
    await pickAndSubmit(cara.client, week1, entries.cara, week1.pick(2, 'away'));
    await playWeek(week1);
    // The board carries the contest's own rules, the team reuse the request left out written in:
    // a client words the rules from these and assumes neither.
    expect((await openedSurvivorBoard(cara.client, contestId)).rules)
      .toEqual({ contestType: ContestType.SURVIVOR, lives: 2, reuseTeamsOnceAllUsed: true });
    expect(await board()).toEqual({
      [entries.alice]: ['1', true, 2, null, '1', [SurvivorWeekOutcome.SURVIVED, null]],
      [entries.bob]: ['T2', true, 1, null, '0', [SurvivorWeekOutcome.LIFE_LOST, null]],
      [entries.cara]: ['T2', true, 1, null, '0', [SurvivorWeekOutcome.LIFE_LOST, null]],
    });

    // Week 2: Alice and Bob pick winners; Cara loses again and is out.
    await pickAndSubmit(alice.client, week2, entries.alice, week2.pick(3, 'home'));
    await pickAndSubmit(bob.client, week2, entries.bob, week2.pick(2, 'home'));
    await pickAndSubmit(cara.client, week2, entries.cara, week2.pick(4, 'away'));
    await playWeek(week2);

    expect(expectDefined((await getContest({ client: bob.client, path: { contestId } })).data).contest.status).toBe(ContestStatus.COMPLETED);
    expect(await board()).toEqual({
      [entries.alice]: ['1', true, null, null, '2', [SurvivorWeekOutcome.SURVIVED, SurvivorWeekOutcome.SURVIVED]],
      [entries.bob]: ['2', true, null, null, '1', [SurvivorWeekOutcome.LIFE_LOST, SurvivorWeekOutcome.SURVIVED]],
      [entries.cara]: ['3', false, null, 2, '0', [SurvivorWeekOutcome.LIFE_LOST, SurvivorWeekOutcome.ELIMINATED]],
    });
    const frozen = await db.contestEntryStanding.findMany({ where: { contestId }, orderBy: { position: 'asc' } });
    expect(frozen.map((standing) => [standing.contestEntryId, standing.totalScore, standing.displayPosition])).toEqual([
      [entries.alice, 2, '1'],
      [entries.bob, 1, '2'],
      [entries.cara, 0, '3'],
    ]);
    // What settlement saved: each pick's result and team (no points in survivor), four games
    // counted a week, each week's outcome and the lives lost by its end, and each season's weeks survived.
    expect(await savedSurvivorFacts(contestId, [week1.eventId, week2.eventId])).toEqual({
      picks: {
        [entries.alice]: [[1, 'CORRECT', null, true], [2, 'CORRECT', null, true]],
        [entries.bob]: [[1, 'BUSTED', null, true], [2, 'CORRECT', null, true]],
        [entries.cara]: [[1, 'BUSTED', null, true], [2, 'BUSTED', null, true]],
      },
      slots: [[null, 4], [null, 4]],
      weeks: {
        [entries.alice]: [[1, 'SURVIVED', 'PICK', 0, 1], [2, 'SURVIVED', 'PICK', 0, 1]],
        [entries.bob]: [[1, 'LIFE_LOST', 'PICK', 1, 0], [2, 'SURVIVED', 'PICK', 1, 1]],
        [entries.cara]: [[1, 'LIFE_LOST', 'PICK', 1, 0], [2, 'ELIMINATED', 'PICK', 2, 0]],
      },
      seasons: { [entries.alice]: [2, 2, null], [entries.bob]: [1, 1, null], [entries.cara]: [0, 0, 2] },
    });
  });
});
