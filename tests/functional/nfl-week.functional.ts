import { withScoresRead } from '../support/game-results';
import { deleteTestSportLeagues } from '../support/test-slots';
import {
  autoAssignEventSlotPrices,
  autoAssignEventSlotTiers,
  createContest,
  enterGameStatus,
  getEventSchedule,
  listEventParticipants,
  getEvent,
  releaseEvent,
  updateEvent,
} from '@poolmaster/contract/sdk';
import {
  MatchStatus,
  ContestType,
  Sport,
} from '@poolmaster/shared/domain';
import { SportEventScheduleResponseSchema, SportEventRoundMatchResponseSchema } from '@poolmaster/shared/dto';
import { buildLeagueWithCommissioner, buildRegisteredUser, promoteToRootAdmin, contestTemplateFor, setEventSlotsStatus } from './builders';
import {
  cleanupFunctionalData,
  disconnectFunctionalPrisma,
  expectFunctionalError,
  getFunctionalPrisma,
} from './setup';
import { expectDefined } from '../support/expect-defined';
import { unlinkContestsFromSportEvents } from '../support/contest-event-links';
import { standardPricingFor } from './standard-pricing';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { sportRowKeys } from '../support/sport-rows';
import { withHomeAwayRead } from '../support/match-requests';
import { tierSetSlotPath } from './tier-set-slot';
import { deleteRunParticipants } from './season-seats';
import { MatchSide } from '../support/match-sides';
import { DOUBLING_KNOCKOUT_SCORING } from '../support/scoring-configuration';
import { unmappedSlotFor } from '../support/sync-slots';
import { committedEventLeague, deleteTestDataLeagues, headToHeadSeason, loadedEventId, sendCommittedSet, testDataCalendar, testDataLeague, weekGameKey, weekOfGames } from '../support/test-data-league';

// An NFL regular-season week end to end over HTTP (#715). The week is its own event of one round,
// its field the eight teams playing, and its four games link nowhere: they form no bracket, even
// in a league that reseeds its playoff bracket. An admin loads the games, releases the week,
// cancels the game that is postponed, enters the other three results (one first as a tie, #792)
// and completes the week. A
// contest scored by knockout round points is refused on it, because no team goes a round further.
// The QA test seed of the 2025 season's first weeks loads a week the same way, played.
//
// Every date in the first test is fixed in 2099, so the server's real clock never reaches the week.

const RUN = `nfl-week-${Date.now()}`;
const TEAMS = ['Bills', 'Jets', 'Chiefs', 'Raiders', 'Packers', 'Bears', 'Eagles', 'Giants'];

const created = {
  sportEventIds: new Set<string>(),
  participantIds: new Set<string>(),
  sportLeagueIds: new Set<string>(),
};

async function cleanup(): Promise<void> {
  const db = getFunctionalPrisma();
  const eventIds = [...created.sportEventIds];
  // The run's players, read before its fields go (the loader finds a player by name, #2040).
  const runParticipantIds = (await db.sportEventParticipant.findMany({ where: { sportEventId: { in: eventIds } }, select: { participantId: true } }))
    .map((row) => row.participantId);
  if (eventIds.length) {
    await unlinkContestsFromSportEvents(db, eventIds);
    // A synced game's call-off is a root admin's override on it, which its Game's delete refuses
    // to lose silently (RESTRICT): the overrides go first, their findings with them.
    await db.adminOverride.deleteMany({ where: { OR: [{ sportEventId: { in: eventIds } }, { game: { sportEventId: { in: eventIds } } }] } });
    await db.sportEventRoundMatch.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventParticipantStanding.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventSlotParticipantValuation.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventParticipant.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventRound.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventSlotTier.deleteMany({ where: { slot: { sportEventId: { in: eventIds } } } });
    await db.sportEvent.deleteMany({ where: { id: { in: eventIds } } });
  }
  if (created.participantIds.size) {
    await deleteRunParticipants(db, [...created.participantIds], { unfieldedOnly: false });
  }
  // Only those no other event's field still holds.
  await deleteRunParticipants(db, runParticipantIds, { unfieldedOnly: true });
  if (created.sportLeagueIds.size) {
    await deleteTestSportLeagues(db, [...created.sportLeagueIds]);
  }
}

afterAll(async () => {
  await cleanupFunctionalData();
  await cleanup();
  await deleteTestDataLeagues(getFunctionalPrisma());
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: an NFL regular-season week (#715)', () => {
  it('loads a week whose games link nowhere, releases it, cancels a game, takes a tie on a game, completes it on the other three results, and refuses knockout round points on it', async () => {
    const db = getFunctionalPrisma();
    // The migration's reference row, restored in case an earlier suite cleared the sports table.
    await db.sport.upsert({
      where: { sport: Sport.FOOTBALL },
      create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) },
      update: {},
    });
    const admin = await buildRegisteredUser({ displayName: 'Week Director' });
    await promoteToRootAdmin(admin);
    const a = admin.client;

    // --- A league and a week of three games -----------------------------------------------------
    // Loaded as test data documents into a league of the test's own, on a week definition whose
    // games can end level, as a regular season's can (#2046), listed by a setup that scores by
    // knockout round points, as football's own tiered setups do.
    const weekLeague = await testDataLeague(db, { sport: Sport.FOOTBALL, name: `Week League ${RUN}` });
    const { key: slotKey } = await unmappedSlotFor(db, { sportLeagueId: weekLeague.sportLeagueId, seasonIds: [weekLeague.seasonId], weekNumber: 1, canEndTied: true, scoring: DOUBLING_KNOCKOUT_SCORING });
    const calendar = testDataCalendar();
    // Bills-Jets, Chiefs-Raiders, Packers-Bears, Eagles-Giants: the home team first, every game linking nowhere.
    const week = weekOfGames({
      externalId: `week-1-${RUN}`,
      name: `Week 1 ${RUN}`,
      slotKey,
      teams: TEAMS,
      kickoffs: [calendar.at(0, 17), calendar.at(0, 17, 5), calendar.at(0, 20, 25), calendar.at(1, 0, 20)],
    });
    const season = headToHeadSeason(weekLeague, calendar, { teams: TEAMS.map((team) => ({ externalId: team, name: `${team} ${RUN}` })), events: [week] });
    const gameOf = (matchNumber: number) => ({ eventExternalId: week.externalId, gameExternalId: weekGameKey(week.externalId, matchNumber) });
    await season.load(a);
    const eventId = await loadedEventId(a, weekLeague, week.externalId);
    // The suite moves the week's status by hand.
    expect((await updateEvent({ throwOnError: false, client: a, path: { eventId }, body: { autoLifecycleEnabled: false } })).response?.status).toBe(200);
    // Release asks every event for its roster setup too: tiers and prices.
    expect((await autoAssignEventSlotTiers({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: {} })).response?.status).toBe(200);
    expect((await autoAssignEventSlotPrices({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: await standardPricingFor(a) })).response?.status).toBe(200);
    expect((await listEventParticipants({ client: a, path: { eventId } })).data.participants).toHaveLength(TEAMS.length);

    const bracketOf = async () => expectMatchesSchema(SportEventScheduleResponseSchema, (await getEventSchedule({ client: a, path: { eventId } })).data).matches;
    const loaded = await bracketOf();
    expect(loaded.map(withHomeAwayRead).map((game) => [game.matchNumber, game.advancesToMatchId])).toEqual([[1, null], [2, null], [3, null], [4, null]]);
    /** Calls off game `matchNumber` by its Game 1, a single game's one Game: on a fed game, a root admin's override with its note. */
    const cancelGame = (matchNumber: number) => {
      const match = expectDefined(loaded.find((each) => each.matchNumber === matchNumber), `game ${String(matchNumber)}`);
      const gameId = expectDefined(match.games.find((each) => each.gameNumber === 1), `game ${String(matchNumber)}'s Game 1`).id;
      return enterGameStatus({ throwOnError: false, client: a, path: { eventId, gameId }, body: { status: MatchStatus.CANCELLED, note: 'Called off for this week.' } });
    };

    // --- Released, a game is cancelled one by one; a draft's games are edited freely -----------
    expectFunctionalError(await cancelGame(4), { status: 409, code: 'SPORT_EVENT_NOT_RELEASED' });
    const released = await releaseEvent({ throwOnError: false, client: a, path: { eventId } });
    expect([released.error, (await getEvent({ client: a, path: { eventId } })).data.event.status]).toEqual([undefined, 'SCHEDULED']);

    // Knockout round points need a team to go further; a week has nowhere to go.
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Week Commissioner', leagueName: `Week Pool ${RUN}` });
    expectFunctionalError(await createContest({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: {
        name: `Week Knockout ${RUN}`,
        sportEventIds: [eventId],
        templateId: await contestTemplateFor([eventId], ContestType.TIERED),
        contestType: ContestType.TIERED,
        configuration: {
          maxEntriesPerSquad: 1,
          contestType: ContestType.TIERED,
          picksPerTier: 1,
          countedScores: 2,
          scoring: { scoringDefinition: 'KNOCKOUT_ROUND_POINTS', settings: { pointsPerWin: 1, roundMultiplier: 1, upsetBonusPerSeed: 0 } },
        },
      },
    }), { status: 422, code: 'CONTEST_EVENT_NOT_A_BRACKET' });

    // Eagles-Giants is called off for this week: cancelled here, it would be added to the week it
    // moves to. Only the feed postpones a game (#2074).
    const cancelled = await cancelGame(4);
    expect([cancelled.error, cancelled.response?.status]).toEqual([undefined, 200]);
    const statusOf = (matches: readonly { matchNumber: number; status: string }[]) => matches.map((game) => [game.matchNumber, game.status]);
    // The answer is the one match changed; the week's others stand as they were, read below.
    expect(statusOf([expectMatchesSchema(SportEventRoundMatchResponseSchema, cancelled.data).match])).toEqual([[4, MatchStatus.CANCELLED]]);
    // Called off again, it is refused as the status the game holds, as on any event (#3870).
    expectFunctionalError(await cancelGame(4), { status: 409, code: 'ADMIN_OVERRIDE_SAME_AS_FEED' });
    expect(statusOf((await bracketOf()).map(withHomeAwayRead)))
      .toEqual([[1, MatchStatus.SCHEDULED], [2, MatchStatus.SCHEDULED], [3, MatchStatus.SCHEDULED], [4, MatchStatus.CANCELLED]]);

    // --- The other three games are played, and the week completes -------------------------------
    expect((await setEventSlotsStatus(a, eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    await season.play(a, [{ ...gameOf(1), final: { homeScore: 27, awayScore: 20 } }]);
    // A game of a week can end in a tie (#792): no winner, and both scores, level. Corrected here
    // to the Raiders' win.
    await season.play(a, [{ ...gameOf(2), final: { homeScore: 20, awayScore: 20 } }]);
    const tied = await withScoresRead(a, expectDefined((await bracketOf()).find((game) => game.matchNumber === 2)));
    expect([tied.status, tied.winnerSide, tied.homeScore, tied.awayScore]).toEqual([MatchStatus.COMPLETED, null, 20, 20]);
    await season.play(a, [{ ...gameOf(2), final: { homeScore: 17, awayScore: 24 } }]);
    await season.play(a, [{ ...gameOf(3), final: { homeScore: 31, awayScore: 10 } }]);
    expect((await bracketOf()).map(withHomeAwayRead).map((game) => [game.matchNumber, game.status, game.winnerSide]))
      .toEqual([[1, MatchStatus.COMPLETED, MatchSide.HOME], [2, MatchStatus.COMPLETED, MatchSide.AWAY], [3, MatchStatus.COMPLETED, MatchSide.HOME], [4, MatchStatus.CANCELLED, null]]);
    // A played game is not cancelled.
    expectFunctionalError(await cancelGame(1), { status: 409, code: 'MATCH_ALREADY_PLAYED' });

    expect((await setEventSlotsStatus(a, eventId, 'COMPLETED')).data.event.status).toBe('COMPLETED');
  });

  it('calls off every game of a released week one by one, the last too, each within the request query budget (#3830)', async () => {
    const db = getFunctionalPrisma();
    const admin = await buildRegisteredUser({ displayName: 'Week Caller' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    const weekLeague = await testDataLeague(db, { sport: Sport.FOOTBALL, name: `Called Off League ${RUN}` });
    const { key: slotKey } = await unmappedSlotFor(db, { sportLeagueId: weekLeague.sportLeagueId, seasonIds: [weekLeague.seasonId], weekNumber: 1 });
    const calendar = testDataCalendar();
    const week = weekOfGames({
      externalId: `called-off-week-${RUN}`, name: `Called Off Week ${RUN}`, slotKey, teams: TEAMS,
      kickoffs: [calendar.at(0, 17), calendar.at(0, 17, 5), calendar.at(0, 20, 25), calendar.at(1, 0, 20)],
    });
    await headToHeadSeason(weekLeague, calendar, { teams: TEAMS.map((team) => ({ externalId: team, name: `${team} ${RUN} off` })), events: [week] }).load(a);
    const eventId = await loadedEventId(a, weekLeague, week.externalId);
    expect((await updateEvent({ throwOnError: false, client: a, path: { eventId }, body: { autoLifecycleEnabled: false } })).response?.status).toBe(200);
    expect((await autoAssignEventSlotTiers({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: {} })).response?.status).toBe(200);
    expect((await autoAssignEventSlotPrices({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: await standardPricingFor(a) })).response?.status).toBe(200);
    expect((await releaseEvent({ throwOnError: false, client: a, path: { eventId } })).error).toBeUndefined();
    const games = expectMatchesSchema(SportEventScheduleResponseSchema, (await getEventSchedule({ client: a, path: { eventId } })).data).matches;

    // The last call-off also moves the slot's tiebreaker off the week's last game and raises its
    // finding: the request that does the most work. The suite's per-request budget check is the assertion.
    for (const match of [...games].sort((left, right) => left.matchNumber - right.matchNumber)) {
      const gameId = expectDefined(match.games.find((each) => each.gameNumber === 1), `game ${String(match.matchNumber)}'s Game 1`).id;
      const called = await enterGameStatus({ throwOnError: false, client: a, path: { eventId, gameId }, body: { status: MatchStatus.CANCELLED, note: 'Called off for this week.' } });
      expect([called.error, called.response?.status]).toEqual([undefined, 200]);
    }
    expect(expectMatchesSchema(SportEventScheduleResponseSchema, (await getEventSchedule({ client: a, path: { eventId } })).data).matches.map((match) => match.status))
      .toEqual([MatchStatus.CANCELLED, MatchStatus.CANCELLED, MatchStatus.CANCELLED, MatchStatus.CANCELLED]);
  });

  it('calls off every game of the NFL\'s 2025 week 1 one by one on its own lifecycle, the last ending its Season slot and the week, each within the route\'s query ceiling (#3830)', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Week Off Caller' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    const { league, set } = await committedEventLeague(getFunctionalPrisma(), {
      setFolder: 'american-football-2025-nfl-weeks/nfl', eventExternalId: 'nfl-2025-week-1', slotKeys: ['WEEK_1'], name: `NFL Off ${RUN}`,
    });
    await sendCommittedSet(a, set, 'BEFORE_PLAY');
    const eventId = await loadedEventId(a, league, 'nfl-2025-week-1');
    created.sportEventIds.add(eventId);
    await autoAssignEventSlotTiers({ client: a, path: await tierSetSlotPath(a, eventId), body: {} });
    await autoAssignEventSlotPrices({ client: a, path: await tierSetSlotPath(a, eventId), body: await standardPricingFor(a) });
    expect((await releaseEvent({ throwOnError: false, client: a, path: { eventId } })).error).toBeUndefined();
    const games = expectMatchesSchema(SportEventScheduleResponseSchema, (await getEventSchedule({ client: a, path: { eventId } })).data).matches;
    expect(games).toHaveLength(16);

    // The event keeps its own lifecycle, so the last call-off moves the Season slot and the week in
    // the same request: the route's costliest path the suite walks, which its query ceiling is
    // measured on. The suite's per-request check against that ceiling is the assertion.
    for (const match of [...games].sort((left, right) => left.matchNumber - right.matchNumber)) {
      const gameId = expectDefined(match.games.find((each) => each.gameNumber === 1), `game ${String(match.matchNumber)}'s Game 1`).id;
      const called = await enterGameStatus({ throwOnError: false, client: a, path: { eventId, gameId }, body: { status: MatchStatus.CANCELLED, note: 'Called off for this week.' } });
      expect([called.error, called.response?.status]).toEqual([undefined, 200]);
    }
    expect((await getEvent({ client: a, path: { eventId } })).data.event.status).toBe('CANCELLED');
  });

  it('loads week 1 of the NFL\'s 2025 season from its test data documents, released with its sixteen games played, and completes it', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Week Loader' });
    await promoteToRootAdmin(admin);
    const a = admin.client;

    // Week 1 only, in a league of this run's own with the NFL's week 1 definition.
    const { league, set } = await committedEventLeague(getFunctionalPrisma(), {
      setFolder: 'american-football-2025-nfl-weeks/nfl', eventExternalId: 'nfl-2025-week-1', slotKeys: ['WEEK_1'], name: `NFL ${RUN}`,
    });
    // The week and its field load first, dated a few days out, since release refuses an event that
    // has started by the server's clock. It is released with its lifecycle held, and then every
    // game's result loads.
    await sendCommittedSet(a, set, 'BEFORE_PLAY');
    const eventId = await loadedEventId(a, league, 'nfl-2025-week-1');
    created.sportEventIds.add(eventId);
    await updateEvent({ client: a, path: { eventId }, body: { autoLifecycleEnabled: false } });
    await autoAssignEventSlotTiers({ client: a, path: await tierSetSlotPath(a, eventId), body: {} });
    await autoAssignEventSlotPrices({ client: a, path: await tierSetSlotPath(a, eventId), body: await standardPricingFor(a) });
    await releaseEvent({ client: a, path: { eventId } });
    await sendCommittedSet(a, set, 'AFTER_PLAY');

    const event = expectDefined((await getEvent({ client: a, path: { eventId } })).data).event;
    created.sportEventIds.add(event.id);
    expect([event.status, event.roundCount]).toEqual(['SCHEDULED', 1]);
    const games = expectMatchesSchema(SportEventScheduleResponseSchema, (await getEventSchedule({ client: a, path: { eventId: event.id } })).data).matches.map(withHomeAwayRead);
    expect(games).toHaveLength(16);
    expect(games.every((game) => game.status === MatchStatus.COMPLETED && game.advancesToMatchId === null)).toBe(true);
    const field = expectDefined((await listEventParticipants({ client: a, path: { eventId: event.id } })).data).participants;
    const nameOf = (id: string | null) => expectDefined(field.find((row) => row.id === id)).participant.name;
    const opener = await withScoresRead(a, expectDefined(games[0]));
    expect([nameOf(opener.homeSportEventParticipantId), nameOf(opener.awaySportEventParticipantId), opener.homeScore, opener.awayScore, opener.winnerSide])
      .toEqual(['Philadelphia Eagles', 'Dallas Cowboys', 24, 20, MatchSide.HOME]);

    expect((await setEventSlotsStatus(a, event.id, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    expect((await setEventSlotsStatus(a, event.id, 'COMPLETED')).data.event.status).toBe('COMPLETED');
  });
});
