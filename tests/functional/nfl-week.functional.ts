import { deleteTestSportLeagues, LEVEL_TEST_DEFINITION_KEY, withTestDefinition } from '../support/test-slots';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  addEventParticipants,
  autoAssignEventSlotPrices,
  autoAssignEventSlotTiers,
  createContest,
  enterGameStatus,
  createParticipant,
  getEventBracket,
  listEventParticipants,
  listEvents,
  listSportLeagues,
  loadEventBracket,
  recordEventMatchResult,
  getEvent,
  releaseEvent,
} from '@poolmaster/contract/sdk';
import {
  MatchStatus,
  ContestType,
  Sport,
} from '@poolmaster/shared/domain';
import { SportEventBracketResponseSchema } from '@poolmaster/shared/dto';
import { LoadMode } from '../../packages/core-api/scripts/seed-golf/load-report';
import { loadSportData } from '../../packages/core-api/scripts/seed-golf/seed-golf';
import { parseSportDataFile } from '../../packages/core-api/scripts/seed-golf/sport-data-file';
import { buildLeagueWithCommissioner, buildRegisteredUser, promoteToRootAdmin, createTestEvent, contestTemplateFor, setEventSlotsStatus } from './builders';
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
import { EVERY_GAME_PLAYED, oneEventOf } from '../support/sport-test-seed';
import { sportRowKeys } from '../support/sport-rows';
import { insertTestSportLeague } from '../support/test-sport-league';
import { bracketMatch, resultBody, withHomeAwayRead } from '../support/match-requests';
import { setFieldRows } from './field-rows';
import { tierSetSlotPath } from './tier-set-slot';
import { deleteRunParticipants } from './season-seats';
import { MatchSide } from '../support/match-sides';

// An NFL regular-season week end to end over HTTP (#715). The week is its own event of one round,
// its field the eight teams playing, and its four games link nowhere: they form no bracket, even
// in a league that reseeds its playoff bracket. An admin loads the games, releases the week,
// cancels the game that is postponed, enters the other three results (one first as a tie, #792)
// and completes the week. A
// contest scored by knockout round points is refused on it, because no team goes a round further.
// The QA test seed of the 2025 season's first weeks loads a week the same way, played.
// A soccer week loads the same way: the Premier League seed's matchweek 31, whose two postponed
// games the loader cancels after release (its describe block is at the end of this file).
//
// Every date in the first test is fixed in 2099, so the server's real clock never reaches the week.

const RUN = `nfl-week-${Date.now()}`;
const SEED_FILE = join(__dirname, '../../packages/core-api/scripts/seed-golf/american-football-2025-nfl-weeks-test.json');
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
    const { id: sportLeagueId } = await insertTestSportLeague(getFunctionalPrisma(), { sport: Sport.FOOTBALL, name: `Week League ${RUN}` });
    created.sportLeagueIds.add(sportLeagueId);
    // The week is played on a test definition whose games can end level, as a regular season's can (#2046).
    await withTestDefinition(getFunctionalPrisma(), sportLeagueId, LEVEL_TEST_DEFINITION_KEY);
    const teamIds: string[] = [];
    for (const team of TEAMS) {
      const participant = await createParticipant({ client: a, body: { sportLeagueId, participantType: 'TEAM', name: `${team} ${RUN}` } });
      const id = expectDefined(participant.data).participant.id;
      created.participantIds.add(id);
      teamIds.push(id);
    }
    const event = await createTestEvent({
      client: a,
      body: { sportLeagueId: sportLeagueId, championshipYear: 2099, name: `Week 1 ${RUN}`, startDate: '2099-09-10T17:00:00.000Z', rounds: 1, autoLifecycleEnabled: false },
    });
    const eventId = expectDefined(event.data, JSON.stringify(event.error)).event.id;
    created.sportEventIds.add(eventId);
    expect((await addEventParticipants({ client: a, path: { eventId }, body: { participantIds: teamIds } })).data.added).toBe(TEAMS.length);
    // Release asks every event for its roster setup too: seeds, tiers and prices.
    expect((await setFieldRows({
      client: a,
      path: { eventId },
      body: { rows: TEAMS.map((team, index) => ({ playerName: `${team} ${RUN}`, seedNumber: index + 1 })) },
    })).response?.status).toBe(200);
    expect((await autoAssignEventSlotTiers({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: {} })).response?.status).toBe(200);
    expect((await autoAssignEventSlotPrices({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: await standardPricingFor(a) })).response?.status).toBe(200);
    const field = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
    const rowOf = (team: string) => expectDefined(field.find((row) => row.participant.name === `${team} ${RUN}`), team).id;

    // Bills-Jets, Chiefs-Raiders, Packers-Bears, Eagles-Giants: the home team first, every game linking nowhere.
    const kickoffs = ['2099-09-10T17:00:00.000Z', '2099-09-10T17:00:00.000Z', '2099-09-10T20:25:00.000Z', '2099-09-11T00:20:00.000Z'];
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
          scheduledDate: expectDefined(kickoffs[index]),
          advancesTo: null,
        })),
      },
    });
    expect([loaded.error, loaded.response?.status]).toEqual([undefined, 200]);
    expect(expectMatchesSchema(SportEventBracketResponseSchema, loaded.data).matches.map(withHomeAwayRead).map((game) => [game.matchNumber, game.advancesToMatchId])).toEqual([[1, null], [2, null], [3, null], [4, null]]);
    /** Calls off game `matchNumber` by its Game 1, a single game's one Game. */
    const cancelGame = (matchNumber: number) => {
      const match = expectDefined(expectDefined(loaded.data).matches.find((each) => each.matchNumber === matchNumber), `game ${String(matchNumber)}`);
      const gameId = expectDefined(match.games.find((each) => each.gameNumber === 1), `game ${String(matchNumber)}'s Game 1`).id;
      return enterGameStatus({ throwOnError: false, client: a, path: { eventId, gameId }, body: { status: MatchStatus.CANCELLED, note: null } });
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
    expect(statusOf(expectMatchesSchema(SportEventBracketResponseSchema, cancelled.data).matches.map(withHomeAwayRead)))
      .toEqual([[1, MatchStatus.SCHEDULED], [2, MatchStatus.SCHEDULED], [3, MatchStatus.SCHEDULED], [4, MatchStatus.CANCELLED]]);
    expect(statusOf(expectDefined((await cancelGame(4)).data).matches))
      .toEqual([[1, MatchStatus.SCHEDULED], [2, MatchStatus.SCHEDULED], [3, MatchStatus.SCHEDULED], [4, MatchStatus.CANCELLED]]);

    // --- The other three games are played, and the week completes -------------------------------
    expect((await setEventSlotsStatus(a, eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    const billsWin = await recordEventMatchResult({ throwOnError: false, client: a, path: { eventId, roundNumber: 1, matchNumber: 1 }, body: resultBody({ winnerSide: MatchSide.HOME, homeScore: 27, awayScore: 20 }) });
    expect([billsWin.error, billsWin.response?.status]).toEqual([undefined, 200]);
    // A game of a week can end in a tie (#792): no winner, and both scores, level. Corrected here
    // to the Raiders' win.
    expectFunctionalError(
      await recordEventMatchResult({ throwOnError: false, client: a, path: { eventId, roundNumber: 1, matchNumber: 2 }, body: resultBody({ winnerSide: null, homeScore: 17, awayScore: 24 }) }),
      { status: 422, code: 'MATCH_RESULT_INVALID' },
    );
    const tie = await recordEventMatchResult({ client: a, path: { eventId, roundNumber: 1, matchNumber: 2 }, body: resultBody({ winnerSide: null, homeScore: 20, awayScore: 20 }) });
    expect(expectMatchesSchema(SportEventBracketResponseSchema, tie.data).matches.map(withHomeAwayRead).filter((game) => game.matchNumber === 2)
      .map((game) => [game.status, game.winnerSide, game.homeScore, game.awayScore])).toEqual([[MatchStatus.COMPLETED, null, 20, 20]]);
    expect((await recordEventMatchResult({ throwOnError: false, client: a, path: { eventId, roundNumber: 1, matchNumber: 2 }, body: resultBody({ winnerSide: MatchSide.AWAY, homeScore: 17, awayScore: 24 }) })).response?.status).toBe(200);
    const packersWin = await recordEventMatchResult({ client: a, path: { eventId, roundNumber: 1, matchNumber: 3 }, body: resultBody({ winnerSide: MatchSide.HOME, homeScore: 31, awayScore: 10 }) });
    expect(expectMatchesSchema(SportEventBracketResponseSchema, packersWin.data).matches.map(withHomeAwayRead).map((game) => [game.matchNumber, game.status, game.winnerSide]))
      .toEqual([[1, MatchStatus.COMPLETED, MatchSide.HOME], [2, MatchStatus.COMPLETED, MatchSide.AWAY], [3, MatchStatus.COMPLETED, MatchSide.HOME], [4, MatchStatus.CANCELLED, null]]);
    // A played game is not cancelled.
    expectFunctionalError(await cancelGame(1), { status: 409, code: 'MATCH_ALREADY_PLAYED' });

    expect((await setEventSlotsStatus(a, eventId, 'COMPLETED')).data.event.status).toBe('COMPLETED');
  });

  it('loads week 1 of the 2025 season\'s test seed into the NFL, released with its sixteen games played, and completes it', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Week Loader' });
    await promoteToRootAdmin(admin);
    const a = admin.client;

    // Week 1 only, its teams and event tagged with this run.
    const file = parseSportDataFile(JSON.parse(readFileSync(SEED_FILE, 'utf8')) as unknown);
    const [nflLeague] = file.sportLeagues;
    const week = expectDefined(nflLeague.events[0]);
    nflLeague.events = [week];
    const tagged = (key: string | null) => (key === null ? null : `${RUN}-${key}`);
    week.name = `NFL Week 1 ${RUN}`;
    for (const player of nflLeague.players) player.key = expectDefined(tagged(player.key));
    for (const entry of week.field) entry.player = expectDefined(tagged(entry.player));
    for (const game of week.matches ?? []) game.sides = game.sides.map((side) => ({ ...side, player: tagged(side.player) }));
    // Release refuses an event that has started by the server's clock, so the seed is dated from today.
    await loadSportData(file, { getClient: () => Promise.resolve(a), now: new Date(), mode: LoadMode.APPLY, resultsThrough: EVERY_GAME_PLAYED });

    const nfl = expectDefined(expectDefined((await listSportLeagues({ client: a, query: { sport: Sport.FOOTBALL } })).data).sportLeagues
      .find((league) => league.name === 'NFL'));
    const event = expectDefined(expectDefined((await listEvents({ client: a, query: { sportLeagueId: nfl.id } })).data).events
      .find((row) => row.name === week.name));
    created.sportEventIds.add(event.id);
    expect([event.status, event.roundCount]).toEqual(['SCHEDULED', 1]);
    const games = expectMatchesSchema(SportEventBracketResponseSchema, (await getEventBracket({ client: a, path: { eventId: event.id } })).data).matches.map(withHomeAwayRead);
    expect(games).toHaveLength(16);
    expect(games.every((game) => game.status === MatchStatus.COMPLETED && game.advancesToMatchId === null)).toBe(true);
    const field = expectDefined((await listEventParticipants({ client: a, path: { eventId: event.id } })).data).participants;
    const nameOf = (id: string | null) => expectDefined(field.find((row) => row.id === id)).participant.name;
    expect(games.slice(0, 1).map((game) => [nameOf(game.homeSportEventParticipantId), nameOf(game.awaySportEventParticipantId), game.homeScore, game.awayScore, game.winnerSide]))
      .toEqual([['Philadelphia Eagles', 'Dallas Cowboys', 24, 20, MatchSide.HOME]]);

    expect((await setEventSlotsStatus(a, event.id, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    expect((await setEventSlotsStatus(a, event.id, 'COMPLETED')).data.event.status).toBe('COMPLETED');
  });
});

describe('SDK Functional: a soccer week with postponed games', () => {
  it('loads Premier League Matchweek 31 of the test seed released, its two postponed games cancelled and its other eight played, and completes it', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Matchweek Loader' });
    await promoteToRootAdmin(admin);
    const a = admin.client;

    const tag = `${RUN}-pl-31`;
    const file = oneEventOf('soccer-2026-premier-league-weeks-test.json', 'Premier League', 'Premier League Matchweek 31')(tag, 2026);
    const weekName = file.sportLeagues[0].events[0].name;
    // Release refuses an event that has started by the server's clock, so the seed is dated from today.
    await loadSportData(file, { getClient: () => Promise.resolve(a), now: new Date(), mode: LoadMode.APPLY, resultsThrough: EVERY_GAME_PLAYED });

    const premierLeague = expectDefined(expectDefined((await listSportLeagues({ client: a, query: { sport: Sport.SOCCER } })).data).sportLeagues
      .find((league) => league.name === 'Premier League'));
    const event = expectDefined(expectDefined((await listEvents({ client: a, query: { sportLeagueId: premierLeague.id } })).data).events
      .find((row) => row.name === weekName));
    created.sportEventIds.add(event.id);
    expect(event.status).toBe('SCHEDULED');
    const games = expectMatchesSchema(SportEventBracketResponseSchema, (await getEventBracket({ client: a, path: { eventId: event.id } })).data).matches.map(withHomeAwayRead);
    const field = expectDefined((await listEventParticipants({ client: a, path: { eventId: event.id } })).data).participants;
    const nameOf = (id: string | null) => expectDefined(field.find((row) => row.id === id)).participant.name;
    expect(games.filter((game) => game.status === MatchStatus.CANCELLED).map((game) => [nameOf(game.homeSportEventParticipantId), nameOf(game.awaySportEventParticipantId), game.homeScore]))
      .toEqual([['Wolverhampton Wanderers', 'Arsenal', null], ['Manchester City', 'Crystal Palace', null]]);
    expect(games.filter((game) => game.status === MatchStatus.COMPLETED)).toHaveLength(8);

    expect((await setEventSlotsStatus(a, event.id, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    expect((await setEventSlotsStatus(a, event.id, 'COMPLETED')).data.event.status).toBe('COMPLETED');
  });
});
