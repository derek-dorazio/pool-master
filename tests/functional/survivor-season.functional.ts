import { deleteTestSportLeagues } from '../support/test-slots';
import {
  acceptInvitation,
  addEventParticipants,
  autoAssignEventSlotPrices,
  autoAssignEventSlotTiers,
  createContest,
  enterGameStatus,
  createParticipant,
  enterContest,
  generateInviteLink,
  getContest,
  getEventBracket,
  getGamePicks,
  getPickEmLeaderboard,
  getSurvivorLeaderboard,
  listEventParticipants,
  loadEventBracket,
  openContest,
  recordEventMatchResult,
  getEvent,
  releaseEvent,
  saveGamePicks,
  submitGamePicks,
} from '@poolmaster/contract/sdk';
import {
  ContestEntryStatus,
  ContestStatus,
  ContestType,
  Sport,
  SurvivorWeekOutcome,
} from '@poolmaster/shared/domain';
import {
  GamePicksResponseSchema,
  SportEventBracketResponseSchema,
  SurvivorLeaderboardResponseSchema,
  type SurvivorLeaderboardResponse,
} from '@poolmaster/shared/dto';
import { buildLeagueWithCommissioner, buildRegisteredUser, promoteToRootAdmin, createTestEvent, contestTemplateFor, setEventSlotsStatus } from './builders';
import {
  cleanupFunctionalData,
  disconnectFunctionalPrisma,
  expectFunctionalError,
  getFunctionalPrisma,
} from './setup';
import { entrySlotIdOf } from '../support/entry-slots';
import { standingSlotOfEventRow } from '../support/contest-rows';
import { expectDefined } from '../support/expect-defined';
import { adaptersOver } from '../support/adapters-over';
import { systemJobRequests } from '../support/failed-jobs';
import { activateEventContestsJob } from '../../packages/core-api/src/modules/events/event-contests-job-requests';
import { unlinkContestsFromSportEvents } from '../support/contest-event-links';
import { standardPricingFor } from './standard-pricing';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { sportRowKeys } from '../support/sport-rows';
import { insertTestSportLeague } from '../support/test-sport-league';
import { bracketMatch, dtoSideTeam, resultBody } from '../support/match-requests';
import { setFieldRows } from './field-rows';
import { tierSetSlotPath } from './tier-set-slot';
import { weekPlaceOf } from './survivor-week-place';
import { MatchSide } from '../support/match-sides';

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
// Every date is fixed in 2099, so the server's real clock never reaches either week: the admin
// starts and completes each by status, and a game's recorded result is what kicks it off.

const RUN = `survivor-season-${Date.now()}`;
const TEAMS = ['Duke', 'Vermont', 'Houston', 'Texas', 'Purdue', 'Akron', 'Baylor', 'Colgate'];

const created = {
  sportEventIds: new Set<string>(),
  participantIds: new Set<string>(),
  sportLeagueIds: new Set<string>(),
};

async function cleanup(): Promise<void> {
  const db = getFunctionalPrisma();
  const eventIds = [...created.sportEventIds];
  if (eventIds.length) {
    await db.contestEntryRoundMatchPrediction.deleteMany({ where: { sportEventRoundMatch: { sportEventId: { in: eventIds } } } });
    await unlinkContestsFromSportEvents(db, eventIds);
    await db.sportEventRoundMatch.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventParticipantStanding.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventSlotParticipantValuation.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventParticipant.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventRound.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventSlotTier.deleteMany({ where: { slot: { sportEventId: { in: eventIds } } } });
    await db.sportEvent.deleteMany({ where: { id: { in: eventIds } } });
  }
  if (created.participantIds.size) {
    await db.participant.deleteMany({ where: { id: { in: [...created.participantIds] } } });
  }
  if (created.sportLeagueIds.size) {
    await deleteTestSportLeagues(db, [...created.sportLeagueIds]);
  }
}

afterAll(async () => {
  await cleanupFunctionalData();
  await cleanup();
  await disconnectFunctionalPrisma();
});

type Client = Awaited<ReturnType<typeof buildRegisteredUser>>['client'];
type Side = 'home' | 'away';

/** A released week on `sportLeagueId`: four unlinked games, Duke-Vermont, Houston-Texas, Purdue-Akron, Baylor-Colgate. */
async function releasedWeek(a: Client, sportLeagueId: string, teamIds: readonly string[], name: string, startDate: string, run = RUN) {
  const event = await createTestEvent({
    client: a,
    body: { sportLeagueId: sportLeagueId, championshipYear: 2099, name: `${name} ${run}`, startDate, rounds: 1, autoLifecycleEnabled: false },
  });
  const eventId = expectDefined(event.data, JSON.stringify(event.error)).event.id;
  created.sportEventIds.add(eventId);
  expect((await addEventParticipants({ client: a, path: { eventId }, body: { participantIds: [...teamIds] } })).data.added).toBe(TEAMS.length);
  // Release asks every event for its roster setup too: seeds, tiers and prices.
  expect((await setFieldRows({
    client: a,
    path: { eventId },
    body: { rows: TEAMS.map((team, index) => ({ playerName: `${team} ${run}`, seedNumber: index + 1 })) },
  })).response?.status).toBe(200);
  expect((await autoAssignEventSlotTiers({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: { tierSize: 2 } })).response?.status).toBe(200);
  expect((await autoAssignEventSlotPrices({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: await standardPricingFor(a) })).response?.status).toBe(200);
  const field = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
  const rowOf = (team: string) => expectDefined(field.find((row) => row.participant.name === `${team} ${run}`), team).id;

  const loaded = await loadEventBracket({
    throwOnError: false,
    client: a,
    path: { eventId },
    body: {
      matches: [0, 1, 2, 3].map((index) => bracketMatch({
        matchNumber: index + 1,
        roundNumber: 1,
        homeSportEventParticipantId: rowOf(expectDefined(TEAMS[index * 2])),
        awaySportEventParticipantId: rowOf(expectDefined(TEAMS[index * 2 + 1])),
        isNeutralSite: false,
        // The week's games tip off an hour apart, game 1 first.
        scheduledDate: new Date(new Date(startDate).getTime() + index * 60 * 60_000).toISOString(),
        advancesTo: null,
      })),
    },
  });
  expect([loaded.error, loaded.response?.status]).toEqual([undefined, 200]);
  const released = await releaseEvent({ throwOnError: false, client: a, path: { eventId } });
  expect([released.error, (await getEvent({ client: a, path: { eventId } })).data.event.status]).toEqual([undefined, 'SCHEDULED']);

  const games = expectMatchesSchema(SportEventBracketResponseSchema, (await getEventBracket({ client: a, path: { eventId } })).data).matches;
  const game = (matchNumber: number) => expectDefined(games.find((match) => match.matchNumber === matchNumber), `game ${matchNumber}`);
  /** A pick of game `matchNumber`'s home or away team. */
  const pick = (matchNumber: number, side: Side) => ({
    sportEventRoundMatchId: game(matchNumber).id,
    sportEventParticipantId: expectDefined(dtoSideTeam(game(matchNumber), side === 'home' ? 2 : 1)),
  });
  /** The admin enters game `matchNumber`'s result: `side` wins it. */
  const result = async (matchNumber: number, side: Side) => {
    const recorded = await recordEventMatchResult({
      throwOnError: false,
      client: a,
      path: { eventId, roundNumber: 1, matchNumber },
      body: resultBody(side === 'home' ? { winnerSide: MatchSide.HOME, homeScore: 70, awayScore: 60 } : { winnerSide: MatchSide.AWAY, homeScore: 60, awayScore: 70 }),
    });
    expect([recorded.error, recorded.response?.status]).toEqual([undefined, 200]);
  };
  /** The admin calls off game `matchNumber`, as for a postponed game. */
  const cancel = async (matchNumber: number) => {
    const gameOne = expectDefined(game(matchNumber).games.find((each) => each.gameNumber === 1), `game ${matchNumber}'s Game 1`);
    const cancelled = await enterGameStatus({ throwOnError: false, client: a, path: { eventId, gameId: gameOne.id }, body: { status: 'CANCELLED', note: null } });
    expect([cancelled.error, cancelled.response?.status]).toEqual([undefined, 200]);
  };
  return { eventId, gameId: (matchNumber: number) => game(matchNumber).id, pick, result, cancel };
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
    const conference = await insertTestSportLeague(getFunctionalPrisma(), { sport: Sport.BASKETBALL, name: `Survivor Conference ${RUN}` });
    const sportLeagueId = conference.id;
    created.sportLeagueIds.add(sportLeagueId);
    const teamIds: string[] = [];
    for (const team of TEAMS) {
      const participant = await createParticipant({ client: a, body: { sportLeagueId, participantType: 'TEAM', name: `${team} ${RUN}` } });
      const id = expectDefined(participant.data).participant.id;
      created.participantIds.add(id);
      teamIds.push(id);
    }
    const week1 = await releasedWeek(a, sportLeagueId, teamIds, 'Survivor Week 1', '2099-09-10T17:00:00.000Z');
    const week2 = await releasedWeek(a, sportLeagueId, teamIds, 'Survivor Week 2', '2099-09-17T17:00:00.000Z');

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

    const leaderboard = async (): Promise<SurvivorLeaderboardResponse> => {
      const read = await getSurvivorLeaderboard({ throwOnError: false, client: cara.client, path: { contestId } });
      expect([read.error, read.response?.status]).toEqual([undefined, 200]);
      return expectMatchesSchema(SurvivorLeaderboardResponseSchema, read.data);
    };
    /** Each entry's place, whether it is in, the week it went out, its weeks survived and each week's outcome, keyed by entry. */
    const board = async () => {
      const read = await leaderboard();
      return Object.fromEntries(read.entries.map((entry) => [entry.entryId, [
        // The week that put it out, by its place among the board's weeks (#2634: keyed by slot).
        entry.displayPosition, entry.alive, weekPlaceOf(read, entry.eliminatedInSlotId), entry.weeksSurvived, entry.weeks.map((week) => week.outcome),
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
      contestType: ContestType.SURVIVOR, mode: null, pickedCount: 1, tiebreakerMatchId: null, canSubmit: true,
      survivor: { eliminatedInSlotId: null, usedTeams: [] },
    });
    expect(aliceWeek1.games.flatMap((game) => (game.pick ? [game.sportEventRoundMatchId] : []))).toEqual([week1.gameId(1)]);
    for (const [client, entryId, pick] of [
      [alice.client, entries.alice, week1.pick(1, 'home')],
      [bob.client, entries.bob, week1.pick(1, 'away')],
      [cara.client, entries.cara, week1.pick(2, 'home')],
    ] as const) {
      await saveGamePicks({ client, path: path(week1, entryId), body: { picks: [pick] } });
      expect((await submitGamePicks({ client, path: path(week1, entryId) })).data.status).toBe(ContestEntryStatus.SUBMITTED);
    }
    // A survivor pool has its own leaderboard: the pick'em one refuses it.
    expectFunctionalError(await getPickEmLeaderboard({ throwOnError: false, client: bob.client, path: { contestId } }), { status: 400, code: 'CONTEST_FORMAT_MISMATCH' });

    // --- Week 1 plays: Duke and Houston win, so Bob's Vermont is out ------------------------------
    // The go-live job an earlier write asked for (opening the contest asks for one) can still be
    // waiting when the week starts: the start joins it rather than queueing another, and still
    // answers only once it has run, so the contest reads live.
    await adaptersOver(db).backgroundJobs.enqueueReturning({ ...activateEventContestsJob(systemJobRequests(db), week1.eventId), runAt: new Date(Date.now() + 3_000) });
    expect((await setEventSlotsStatus(a, week1.eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    expect(await contestStatus()).toBe(ContestStatus.ACTIVE);
    await week1.result(1, 'home');
    await week1.result(2, 'home');
    await week1.result(3, 'home');
    await week1.result(4, 'home');
    expect(await board()).toEqual({
      [entries.alice]: ['T1', true, null, 1, [SurvivorWeekOutcome.SURVIVED, null]],
      [entries.cara]: ['T1', true, null, 1, [SurvivorWeekOutcome.SURVIVED, null]],
      [entries.bob]: ['3', false, 1, 0, [SurvivorWeekOutcome.ELIMINATED, null]],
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
    expect(aliceWeek2.survivor?.usedTeams).toEqual([{ participantId: teamIds[0], contestSeasonSlotId: aliceWeek1.contestSeasonSlotId }]);
    expect(aliceWeek2.survivor?.slotWeeks.find((week) => week.contestSeasonSlotId === aliceWeek1.contestSeasonSlotId)?.name).toBeDefined();
    expectFunctionalError(
      await saveGamePicks({ throwOnError: false, client: alice.client, path: path(week2, entries.alice), body: { picks: [week2.pick(1, 'home')] } }),
      { status: 409, code: 'PREDICTION_TEAM_ALREADY_USED' },
    );
    await saveGamePicks({ client: alice.client, path: path(week2, entries.alice), body: { picks: [week2.pick(3, 'home')] } });
    expect((await submitGamePicks({ client: alice.client, path: path(week2, entries.alice) })).data.status).toBe(ContestEntryStatus.SUBMITTED);
    expectFunctionalError(
      await saveGamePicks({ throwOnError: false, client: bob.client, path: path(week2, entries.bob), body: { picks: [week2.pick(4, 'home')] } }),
      { status: 409, code: 'PREDICTION_ENTRY_ELIMINATED' },
    );
    // Cara picks Baylor and never submits.
    expect((await saveGamePicks({ client: cara.client, path: path(week2, entries.cara), body: { picks: [week2.pick(4, 'home')] } })).data.status)
      .toBe(ContestEntryStatus.DRAFT);

    // --- Week 2 plays: Purdue wins; Cara's week left in draft at kickoff puts her out ----------------
    expect((await setEventSlotsStatus(a, week2.eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    await week2.result(1, 'home');
    await week2.result(2, 'home');
    await week2.result(3, 'home');
    await week2.result(4, 'home');
    expect((await setEventSlotsStatus(a, week2.eventId, 'COMPLETED')).data.event.status).toBe('COMPLETED');
    expect(await contestStatus()).toBe(ContestStatus.COMPLETED);
    expect(await board()).toEqual({
      [entries.alice]: ['1', true, null, 2, [SurvivorWeekOutcome.SURVIVED, SurvivorWeekOutcome.SURVIVED]],
      [entries.cara]: ['2', false, 2, 1, [SurvivorWeekOutcome.SURVIVED, SurvivorWeekOutcome.ELIMINATED]],
      [entries.bob]: ['3', false, 1, 0, [SurvivorWeekOutcome.ELIMINATED, null]],
    });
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
    const conference = await insertTestSportLeague(getFunctionalPrisma(), { sport: Sport.BASKETBALL, name: `Survivor Conference ${run}` });
    const sportLeagueId = conference.id;
    created.sportLeagueIds.add(sportLeagueId);
    const teamIds: string[] = [];
    for (const team of TEAMS) {
      const participant = await createParticipant({ client: a, body: { sportLeagueId, participantType: 'TEAM', name: `${team} ${run}` } });
      const id = expectDefined(participant.data).participant.id;
      created.participantIds.add(id);
      teamIds.push(id);
    }
    const week = await releasedWeek(a, sportLeagueId, teamIds, 'Survivor Cancel Week', '2099-10-01T17:00:00.000Z', run);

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
    expect((await submitGamePicks({ client: commissioner.client, path })).data.status).toBe(ContestEntryStatus.SUBMITTED);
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
    const read = await getSurvivorLeaderboard({ client: commissioner.client, path: { contestId } });
    const entry = expectDefined(expectMatchesSchema(SurvivorLeaderboardResponseSchema, read.data).entries[0]);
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
    const conference = await insertTestSportLeague(getFunctionalPrisma(), { sport: Sport.BASKETBALL, name: `Survivor Conference ${run}` });
    created.sportLeagueIds.add(conference.id);
    const teamIds: string[] = [];
    for (const team of TEAMS) {
      const participant = await createParticipant({ client: a, body: { sportLeagueId: conference.id, participantType: 'TEAM', name: `${team} ${run}` } });
      const id = expectDefined(participant.data).participant.id;
      created.participantIds.add(id);
      teamIds.push(id);
    }
    const week1 = await releasedWeek(a, conference.id, teamIds, 'Survivor Lives Week 1', '2099-10-08T17:00:00.000Z', run);
    const week2 = await releasedWeek(a, conference.id, teamIds, 'Survivor Lives Week 2', '2099-10-15T17:00:00.000Z', run);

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
      const read = await getSurvivorLeaderboard({ client: cara.client, path: { contestId } });
      const answer = expectMatchesSchema(SurvivorLeaderboardResponseSchema, read.data);
      return Object.fromEntries(answer.entries.map((entry) => [entry.entryId, [
        entry.displayPosition, entry.alive, entry.livesLeft, weekPlaceOf(answer, entry.eliminatedInSlotId), entry.weeksSurvived, entry.weeks.map((week) => week.outcome),
      ]]));
    };
    const pickAndSubmit = async (client: Client, week: Awaited<ReturnType<typeof releasedWeek>>, entryId: string, pick: ReturnType<typeof week1.pick>) => {
      await saveGamePicks({ client, path: path(week, entryId), body: { picks: [pick] } });
      expect((await submitGamePicks({ client, path: path(week, entryId) })).data.status).toBe(ContestEntryStatus.SUBMITTED);
    };
    const playWeek = async (week: Awaited<ReturnType<typeof releasedWeek>>) => {
      expect((await setEventSlotsStatus(a, week.eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
      // Every home team wins.
      for (const matchNumber of [1, 2, 3, 4]) await week.result(matchNumber, 'home');
      expect((await setEventSlotsStatus(a, week.eventId, 'COMPLETED')).data.event.status).toBe('COMPLETED');
    };

    // Week 1: Alice picks a winner; Bob and Cara each pick a loser and lose a life.
    await pickAndSubmit(alice.client, week1, entries.alice, week1.pick(1, 'home'));
    await pickAndSubmit(bob.client, week1, entries.bob, week1.pick(1, 'away'));
    await pickAndSubmit(cara.client, week1, entries.cara, week1.pick(2, 'away'));
    await playWeek(week1);
    // The board carries the contest's own rules, the team reuse the request left out written in:
    // a client words the rules from these and assumes neither.
    expect(expectMatchesSchema(SurvivorLeaderboardResponseSchema, (await getSurvivorLeaderboard({ client: cara.client, path: { contestId } })).data).rules)
      .toEqual({ contestType: ContestType.SURVIVOR, lives: 2, reuseTeamsOnceAllUsed: true });
    expect(await board()).toEqual({
      [entries.alice]: ['1', true, 2, null, 1, [SurvivorWeekOutcome.SURVIVED, null]],
      [entries.bob]: ['T2', true, 1, null, 0, [SurvivorWeekOutcome.LIFE_LOST, null]],
      [entries.cara]: ['T2', true, 1, null, 0, [SurvivorWeekOutcome.LIFE_LOST, null]],
    });

    // Week 2: Alice and Bob pick winners; Cara loses again and is out.
    await pickAndSubmit(alice.client, week2, entries.alice, week2.pick(3, 'home'));
    await pickAndSubmit(bob.client, week2, entries.bob, week2.pick(2, 'home'));
    await pickAndSubmit(cara.client, week2, entries.cara, week2.pick(4, 'away'));
    await playWeek(week2);

    expect(expectDefined((await getContest({ client: bob.client, path: { contestId } })).data).contest.status).toBe(ContestStatus.COMPLETED);
    expect(await board()).toEqual({
      [entries.alice]: ['1', true, 2, null, 2, [SurvivorWeekOutcome.SURVIVED, SurvivorWeekOutcome.SURVIVED]],
      [entries.bob]: ['2', true, 1, null, 1, [SurvivorWeekOutcome.LIFE_LOST, SurvivorWeekOutcome.SURVIVED]],
      [entries.cara]: ['3', false, 0, 2, 0, [SurvivorWeekOutcome.LIFE_LOST, SurvivorWeekOutcome.ELIMINATED]],
    });
    const frozen = await db.contestEntryStanding.findMany({ where: { contestId }, orderBy: { position: 'asc' } });
    expect(frozen.map((standing) => [standing.contestEntryId, standing.totalScore, standing.displayPosition])).toEqual([
      [entries.alice, 2, '1'],
      [entries.bob, 1, '2'],
      [entries.cara, 0, '3'],
    ]);
  });
});
