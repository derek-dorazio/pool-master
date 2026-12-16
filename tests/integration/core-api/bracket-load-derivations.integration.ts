import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { HomeAway, LockSource, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import type { LoadSportEventBracketRequest } from '@poolmaster/shared/dto';
import { fixtureSeasonId } from '../../support/event-edition';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { createSlottedEvent } from '../../support/slotted-events';
import { cleanupTestData, createTestUser, drainBackgroundJobs, getApp, getPrisma, holdingBackgroundJobs, runningEveryBackgroundJob, setupIntegrationTests, teardownIntegrationTests, type TestUserResult } from '../helpers';
import { recordStatements, statementCounts } from '../statement-log';

// A root admin's bracket load (#3376, epic #3111) against real Postgres, through the route. Each new
// Game is written with its lock in its own insert, by the one lock rule, so the load costs the same
// statements however many games and rounds it holds. Its slots' lock and tiebreaker game are one
// value per round, each a write of its own, so they follow by the bracket's job (#2833).

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** The league's lock profile's lead: a Game locks five minutes before its kickoff. */
const LEAD = 5 * 60 * 1000;

/** A test event in DRAFT on one test slot, with `teams` teams in its field and `rounds` rounds a day apart. */
async function draftEvent({ teams, rounds }: { teams: number; rounds: number }) {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.FOOTBALL },
    create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) },
    update: {},
  });
  const sportLeague = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Bracket load league ${randomUUID()}` },
  });
  const startsAt = new Date(Date.now() + 7 * DAY);
  const event = await createSlottedEvent(prisma, {
    sportLeagueId: sportLeague.id,
    sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, startsAt.getUTCFullYear()),
    name: `Bracket load ${randomUUID().slice(0, 8)}`,
    slots: [{ startsAt }],
    rounds,
    status: SportEventStatus.DRAFT,
    isTestData: true,
  });
  const participants = await Promise.all(Array.from({ length: teams }, (_, index) => prisma.participant.create({
    data: { sportLeagueId: sportLeague.id, name: `Team ${index + 1}`, participantType: 'TEAM' },
  })));
  await prisma.sportEventParticipant.createMany({ data: participants.map((participant) => ({ sportEventId: event.id, participantId: participant.id })) });
  const field = await prisma.sportEventParticipant.findMany({ where: { sportEventId: event.id }, select: { id: true }, orderBy: { id: 'asc' } });
  // The fixture's own writes queue jobs (its slots' locks); they run before anything is measured.
  await drainBackgroundJobs();
  return { event, field: field.map((row) => row.id), startsAt, rootAdmin: await createTestUser({ isRootAdmin: true }) };
}

/** `rounds` rounds of `games` games each, every team playing once, each game an hour after the last. */
function roundsOfGames(field: readonly string[], { rounds, games }: { rounds: number; games: number }, startsAt: Date): LoadSportEventBracketRequest {
  return {
    matches: Array.from({ length: rounds * games }, (_, index) => ({
      roundNumber: Math.floor(index / games) + 1,
      matchNumber: (index % games) + 1,
      sides: [
        { sideNumber: 1, sportEventParticipantId: field[index * 2 + 1] ?? null, homeAway: HomeAway.AWAY },
        { sideNumber: 2, sportEventParticipantId: field[index * 2] ?? null, homeAway: HomeAway.HOME },
      ],
      isNeutralSite: false,
      scheduledDate: new Date(startsAt.getTime() + index * HOUR).toISOString(),
      advancesTo: null,
    })),
  };
}

/**
 * A knockout bracket of `rounds` rounds: round 1's matches name every team, each winner advances to
 * the next round's match, and the last round holds the final. Each round a day after the last.
 */
function knockout(field: readonly string[], rounds: number, startsAt: Date): LoadSportEventBracketRequest {
  return {
    matches: Array.from({ length: rounds }, (_, index) => index + 1).flatMap((roundNumber) => Array.from({ length: 2 ** (rounds - roundNumber) }, (_, index) => {
      const matchNumber = index + 1;
      const teams = roundNumber === 1 ? [field[index * 2 + 1] ?? null, field[index * 2] ?? null] : [null, null];
      return {
        roundNumber,
        matchNumber,
        sides: [
          { sideNumber: 1, sportEventParticipantId: teams[0] ?? null, homeAway: HomeAway.AWAY },
          { sideNumber: 2, sportEventParticipantId: teams[1] ?? null, homeAway: HomeAway.HOME },
        ],
        isNeutralSite: false,
        scheduledDate: new Date(startsAt.getTime() + (roundNumber - 1) * DAY + index * HOUR).toISOString(),
        advancesTo: roundNumber === rounds ? null : { roundNumber: roundNumber + 1, matchNumber: Math.ceil(matchNumber / 2), sideNumber: matchNumber % 2 === 1 ? 1 : 2 },
      };
    })),
  };
}

/** Loads the bracket with the app's jobs held, so what the load leaves is its own work, and its statements its own. */
async function loadBracket(sportEventId: string, rootAdmin: TestUserResult, body: LoadSportEventBracketRequest) {
  const response = await holdingBackgroundJobs(() => getApp().inject({ method: 'PUT', url: `/api/v1/events/${sportEventId}/bracket`, headers: rootAdmin.headers, payload: body }));
  expect(response.statusCode).toBe(200);
  return response;
}

async function gameOf(sportEventId: string, matchNumber: number) {
  return getPrisma().sportEventRoundMatchGame.findFirstOrThrow({
    where: { sportEventId, match: { matchNumber, sportEventRound: { roundNumber: 1 } } },
    select: { id: true, locksAt: true, lockSource: true },
  });
}

async function slotOf(sportEventId: string) {
  return getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId }, select: { tiebreakerGameId: true, seasonSlot: { select: { locksAt: true, lockSource: true } } } });
}

describe('PUT /api/v1/events/{eventId}/bracket', () => {
  it('costs the same statements for a knockout of 2, 4 and 7 rounds (3, 15 and 127 games)', async () => {
    const counts = [];
    for (const rounds of [2, 4, 7]) {
      const { event, field, startsAt, rootAdmin } = await draftEvent({ teams: 2 ** rounds, rounds });
      const { statements } = await recordStatements(() => loadBracket(event.id, rootAdmin, knockout(field, rounds, startsAt)));
      counts.push(statementCounts(statements));
    }
    expect(counts.slice(1)).toEqual([counts[0], counts[0]]);
  });

  it("writes every new Game's lock with the load itself, before any job runs: the league's lead before its kickoff", async () => {
    const { event, field, startsAt, rootAdmin } = await draftEvent({ teams: 6, rounds: 1 });
    await loadBracket(event.id, rootAdmin, roundsOfGames(field, { rounds: 1, games: 3 }, startsAt));

    const games = await Promise.all([1, 2, 3].map((matchNumber) => gameOf(event.id, matchNumber)));
    expect(games.map((game) => [game.locksAt, game.lockSource])).toEqual([0, 1, 2].map((index) => [new Date(startsAt.getTime() + index * HOUR - LEAD), LockSource.START_TIME]));
  });

  it("locks the slot at its first Game and makes its last kickoff the tiebreaker game once the bracket's job has run", async () => {
    const { event, field, startsAt, rootAdmin } = await draftEvent({ teams: 6, rounds: 1 });
    await loadBracket(event.id, rootAdmin, roundsOfGames(field, { rounds: 1, games: 3 }, startsAt));

    // The jobs the load queued, each by the app's own handler.
    await runningEveryBackgroundJob(async () => undefined);

    const [first, last] = await Promise.all([gameOf(event.id, 1), gameOf(event.id, 3)]);
    expect(await slotOf(event.id)).toEqual({ tiebreakerGameId: last.id, seasonSlot: { locksAt: first.locksAt, lockSource: LockSource.START_TIME } });
  });

  it("moves an edited kickoff's Game lock, the slot's lock and its tiebreaker game once the bracket's job has run", async () => {
    const { event, field, startsAt, rootAdmin } = await draftEvent({ teams: 6, rounds: 1 });
    await loadBracket(event.id, rootAdmin, roundsOfGames(field, { rounds: 1, games: 3 }, startsAt));
    await runningEveryBackgroundJob(async () => undefined);

    // Game 1 moves from first to last: a day after the week's last game.
    const kickoff = new Date(startsAt.getTime() + DAY);
    const response = await runningEveryBackgroundJob(() => getApp().inject({
      method: 'PATCH',
      url: `/api/v1/events/${event.id}/bracket/rounds/1/matches/1`,
      headers: rootAdmin.headers,
      payload: { scheduledDate: kickoff.toISOString() },
    }));
    expect(response.statusCode).toBe(200);

    const [moved, second] = await Promise.all([gameOf(event.id, 1), gameOf(event.id, 2)]);
    expect(moved.locksAt).toEqual(new Date(kickoff.getTime() - LEAD));
    expect(await slotOf(event.id)).toEqual({ tiebreakerGameId: moved.id, seasonSlot: { locksAt: second.locksAt, lockSource: LockSource.START_TIME } });
  });
});
