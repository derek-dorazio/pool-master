import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { BackgroundJobStatus, BackgroundJobType, HomeAway, LockSource, ProviderCode, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { EventWrite } from '../../../packages/core-api/src/modules/events/event-derivations';
import { refreshEventDerivationsJobHandler } from '../../../packages/core-api/src/modules/events/event-derivations-job';
import type { FeedBracketLoad } from '../../../packages/core-api/src/modules/events/sport-event-bracket-service';
import { loadBracketOver } from '../../support/feed-bracket-load';
import { calledVia } from '../../support/in-memory-background-jobs';
import { fixtureSeasonId } from '../../support/event-edition';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { createSlottedEvent } from '../../support/slotted-events';
import { cleanupTestData, createTestUser, drainBackgroundJobs, getApp, getPrisma, holdingBackgroundJobs, runningEveryBackgroundJob, setupIntegrationTests, teardownIntegrationTests, type TestUserResult, integrationEventDerivations, integrationEventGames, integrationSportEventServices, viaFieldSyncUnit } from '../helpers';
import { expectSecondRunWritesNothing } from '../run-twice';
import { recordStatements, statementCounts } from '../statement-log';
import { resultsVersionsSince } from '../results-version';

// A bracket load (#3376, epic #3111) against real Postgres, as a feed's field sync writes it (#3290:
// a test event's bracket comes from its loaded documents, through the same load). Each new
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

/** An event in DRAFT on one slot, both test data unless told otherwise, with `teams` teams in its field and `rounds` rounds a day apart. */
async function draftEvent({ teams, rounds, isTestData = true }: { teams: number; rounds: number; isTestData?: boolean }) {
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
    isTestData,
  });
  const participants = await Promise.all(Array.from({ length: teams }, (_, index) => prisma.sportLeagueParticipant.create({
    data: { sportLeagueId: sportLeague.id, name: `Team ${index + 1}`, participantType: 'TEAM' },
  })));
  await prisma.sportEventParticipant.createMany({ data: participants.map((participant) => ({ sportEventId: event.id, participantId: participant.id })) });
  const field = await prisma.sportEventParticipant.findMany({ where: { sportEventId: event.id }, select: { id: true }, orderBy: { id: 'asc' } });
  // The fixture's own writes queue jobs (its slots' locks); they run before anything is measured.
  await drainBackgroundJobs();
  return { event, field: field.map((row) => row.id), startsAt, rootAdmin: await createTestUser({ isRootAdmin: true }) };
}

/** `rounds` rounds of `games` games each, every team playing once, each game an hour after the last. */
function roundsOfGames(field: readonly string[], { rounds, games }: { rounds: number; games: number }, startsAt: Date): FeedBracketLoad {
  return {
    providerCode: ProviderCode.TEST_DATA,
    matches: Array.from({ length: rounds * games }, (_, index) => ({
      roundNumber: Math.floor(index / games) + 1,
      matchNumber: (index % games) + 1,
      sides: [
        { sideNumber: 1, sportEventParticipantId: field[index * 2 + 1] ?? null, homeAway: HomeAway.AWAY },
        { sideNumber: 2, sportEventParticipantId: field[index * 2] ?? null, homeAway: HomeAway.HOME },
      ],
      isNeutralSite: false,
      scheduledDate: new Date(startsAt.getTime() + index * HOUR),
      advancesTo: null,
      gameOneExternalId: null,
    })),
  };
}

/**
 * A knockout bracket of `rounds` rounds: round 1's matches name every team, each winner advances to
 * the next round's match, and the last round holds the final. Each round a day after the last.
 */
function knockout(field: readonly string[], rounds: number, startsAt: Date): FeedBracketLoad {
  return {
    providerCode: ProviderCode.TEST_DATA,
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
        scheduledDate: new Date(startsAt.getTime() + (roundNumber - 1) * DAY + index * HOUR),
        gameOneExternalId: null,
        advancesTo: roundNumber === rounds ? null : { roundNumber: roundNumber + 1, matchNumber: Math.ceil(matchNumber / 2), sideNumber: matchNumber % 2 === 1 ? 1 : 2 },
      };
    })),
  };
}

/**
 * Loads the bracket as the field sync's job does, in its one unit of work, with the app's jobs
 * held, so what the load leaves is its own work, and its statements its own.
 */
async function loadBracket(sportEventId: string, _rootAdmin: TestUserResult, load: FeedBracketLoad) {
  return holdingBackgroundJobs(() => loadBracketOver(calledVia(integrationSportEventServices().bracket, viaFieldSyncUnit), integrationEventGames(), sportEventId, load));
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

describe('A feed\'s bracket load (SportEventBracketService.loadBracket)', () => {
  it('costs the same statements for a knockout of 2, 4 and 7 rounds (3, 15 and 127 games)', async () => {
    const counts = [];
    for (const rounds of [2, 4, 7]) {
      const { event, field, startsAt, rootAdmin } = await draftEvent({ teams: 2 ** rounds, rounds });
      const { statements } = await recordStatements(() => loadBracket(event.id, rootAdmin, knockout(field, rounds, startsAt)));
      counts.push(statementCounts(statements));
    }
    expect(counts.slice(1)).toEqual([counts[0], counts[0]]);
  });

  it('moves the event\'s results version once with a bracket load (#3113)', async () => {
    const { event, field, startsAt, rootAdmin } = await draftEvent({ teams: 6, rounds: 1 });
    const moved = await resultsVersionsSince([event.id]);

    await loadBracket(event.id, rootAdmin, roundsOfGames(field, { rounds: 1, games: 3 }, startsAt));

    await expect(moved()).resolves.toEqual([1]);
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

  it("moves a reloaded kickoff's Game lock, the slot's lock and its tiebreaker game once the bracket's job has run", async () => {
    const { event, field, startsAt, rootAdmin } = await draftEvent({ teams: 6, rounds: 1 });
    await loadBracket(event.id, rootAdmin, roundsOfGames(field, { rounds: 1, games: 3 }, startsAt));
    await runningEveryBackgroundJob(async () => undefined);

    // Game 1 moves from first to last: a day after the week's last game, as the feed's next load sends it.
    const kickoff = new Date(startsAt.getTime() + DAY);
    const reload = roundsOfGames(field, { rounds: 1, games: 3 }, startsAt);
    await runningEveryBackgroundJob(() => loadBracket(event.id, rootAdmin, { ...reload, matches: reload.matches.map((match) => (match.matchNumber === 1 ? { ...match, scheduledDate: kickoff } : match)) }));

    const [moved, second] = await Promise.all([gameOf(event.id, 1), gameOf(event.id, 2)]);
    expect(moved.locksAt).toEqual(new Date(kickoff.getTime() - LEAD));
    expect(await slotOf(event.id)).toEqual({ tiebreakerGameId: moved.id, seasonSlot: { locksAt: second.locksAt, lockSource: LockSource.START_TIME } });
  });

  it("keeps a root admin's tiebreaker choice through a reload that adds a game: the chosen Game keeps its id and stays chosen by the admin (#3500)", async () => {
    const { event, field, startsAt, rootAdmin } = await draftEvent({ teams: 8, rounds: 1 });
    await loadBracket(event.id, rootAdmin, roundsOfGames(field, { rounds: 1, games: 3 }, startsAt));
    await runningEveryBackgroundJob(async () => undefined);
    const chosen = await gameOf(event.id, 2);
    const { sportLeagueSeasonCompetitionSlotId: seasonSlotId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    const choice = await getApp().inject({ method: 'PUT', url: `/api/v1/events/${event.id}/slots/${seasonSlotId}/tiebreaker-game`, headers: rootAdmin.headers, payload: { gameId: chosen.id } });
    expect(choice.statusCode).toBe(200);

    await loadBracket(event.id, rootAdmin, roundsOfGames(field, { rounds: 1, games: 4 }, startsAt));
    await runningEveryBackgroundJob(async () => undefined);

    expect((await gameOf(event.id, 2)).id).toBe(chosen.id);
    await expect(getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { tiebreakerGameId: true, tiebreakerGameChosenByUserId: true } }))
      .resolves.toEqual({ tiebreakerGameId: chosen.id, tiebreakerGameChosenByUserId: rootAdmin.user.id });
  });

  it("removes a Game's overrides and clears its slot's tiebreaker choice when a reload drops the match, as a named step before the delete (#3500)", async () => {
    const { event, field, startsAt, rootAdmin } = await draftEvent({ teams: 6, rounds: 1 });
    await loadBracket(event.id, rootAdmin, roundsOfGames(field, { rounds: 1, games: 3 }, startsAt));
    await runningEveryBackgroundJob(async () => undefined);
    const dropped = await gameOf(event.id, 3);
    const { sportLeagueSeasonCompetitionSlotId: seasonSlotId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    expect((await getApp().inject({ method: 'PUT', url: `/api/v1/events/${event.id}/slots/${seasonSlotId}/tiebreaker-game`, headers: rootAdmin.headers, payload: { gameId: dropped.id } })).statusCode).toBe(200);

    await loadBracket(event.id, rootAdmin, roundsOfGames(field, { rounds: 1, games: 2 }, startsAt));

    await expect(getPrisma().sportEventRoundMatchGame.count({ where: { id: dropped.id } })).resolves.toBe(0);
    await expect(getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { tiebreakerGameId: true, tiebreakerGameChosenByUserId: true } }))
      .resolves.toEqual({ tiebreakerGameId: null, tiebreakerGameChosenByUserId: null });
  });

  it('costs a fixed number of statements more for each match a reload keeps in place: the third held match adds what the second did (#3500)', async () => {
    const counts = [];
    for (const held of [0, 1, 2, 3]) {
      const { event, field, startsAt, rootAdmin } = await draftEvent({ teams: 10, rounds: 1 });
      await loadBracket(event.id, rootAdmin, roundsOfGames(field, { rounds: 1, games: 5 }, startsAt));
      for (const matchNumber of [1, 2, 3].slice(0, held)) {
        await getPrisma().adminOverride.create({ data: { fact: 'GAME_KICKOFF', kind: 'FILL', status: 'OPEN', note: 'Held', enteredAt: new Date(), enteredByUserId: rootAdmin.user.id, sportEventRoundMatchGameId: (await gameOf(event.id, matchNumber)).id } });
      }
      const { statements } = await recordStatements(() => loadBracket(event.id, rootAdmin, roundsOfGames(field, { rounds: 1, games: 5 }, startsAt)));
      counts.push(statements.length);
    }
    // Holding any match adds a fixed few statements (the links cleared, the dropped overrides and slots); each held match then adds the same.
    const [none = 0, one = 0, two = 0, three = 0] = counts;
    expect(one).toBeGreaterThan(none);
    expect(three - two).toBe(two - one);
  });

  it("keptMatchWrites and keptSideWrite [leaves-others]: a reload that swaps a held match's teams rewrites that match's two sides in place and leaves another event's match sides as they were (#3500)", async () => {
    const neighbour = await draftEvent({ teams: 4, rounds: 1 });
    await loadBracket(neighbour.event.id, neighbour.rootAdmin, roundsOfGames(neighbour.field, { rounds: 1, games: 2 }, neighbour.startsAt));
    const sidesOf = (sportEventId: string) => getPrisma().sportEventRoundMatchSide.findMany({
      where: { match: { sportEventId } },
      select: { id: true, sideNumber: true, sportEventParticipantId: true, teamSetAt: true },
      orderBy: { id: 'asc' },
    });
    const neighbourSides = await sidesOf(neighbour.event.id);
    const { event, field, startsAt, rootAdmin } = await draftEvent({ teams: 4, rounds: 1 });
    await loadBracket(event.id, rootAdmin, roundsOfGames(field, { rounds: 1, games: 2 }, startsAt));
    const held = await gameOf(event.id, 1);
    await getPrisma().adminOverride.create({ data: { fact: 'GAME_KICKOFF', kind: 'FILL', note: 'Held', enteredAt: new Date(), sportEventRoundMatchGameId: held.id } });
    const [first = '', second = '', ...rest] = field;

    await loadBracket(event.id, rootAdmin, roundsOfGames([second, first, ...rest], { rounds: 1, games: 2 }, startsAt));

    expect((await gameOf(event.id, 1)).id).toBe(held.id);
    const heldSides = await getPrisma().sportEventRoundMatchSide.findMany({ where: { match: { sportEventId: event.id, matchNumber: 1 } }, select: { sideNumber: true, sportEventParticipantId: true }, orderBy: { sideNumber: 'asc' } });
    expect(heldSides).toEqual([{ sideNumber: 1, sportEventParticipantId: first }, { sideNumber: 2, sportEventParticipantId: second }]);
    await expect(sidesOf(neighbour.event.id)).resolves.toEqual(neighbourSides);
  });

  it('a reload that keeps a held match and its teams leaves each side holding its team with the time it was set (#3500)', async () => {
    const { event, field, startsAt, rootAdmin } = await draftEvent({ teams: 4, rounds: 1 });
    await loadBracket(event.id, rootAdmin, roundsOfGames(field, { rounds: 1, games: 2 }, startsAt));
    const held = await gameOf(event.id, 1);
    await getPrisma().adminOverride.create({ data: { fact: 'GAME_KICKOFF', kind: 'FILL', note: 'Held', enteredAt: new Date(), sportEventRoundMatchGameId: held.id } });
    const setAt = new Date('2026-01-02T03:04:05.000Z');
    const heldMatch = { match: { sportEventId: event.id, matchNumber: 1 } };
    await getPrisma().sportEventRoundMatchSide.updateMany({ where: heldMatch, data: { teamSetAt: setAt } });
    const sidesOf = () => getPrisma().sportEventRoundMatchSide.findMany({ where: heldMatch, select: { sideNumber: true, sportEventParticipantId: true, teamSetAt: true }, orderBy: { sideNumber: 'asc' } });
    const before = await sidesOf();

    await loadBracket(event.id, rootAdmin, roundsOfGames(field, { rounds: 1, games: 2 }, startsAt));

    expect((await gameOf(event.id, 1)).id).toBe(held.id);
    expect(before.map((side) => side.teamSetAt)).toEqual([setAt, setAt]);
    await expect(sidesOf()).resolves.toEqual(before);
  });

  it("deletes an event whose Games and side results carry overrides, removing the overrides first as the named step, though their keys refuse a delete (#3500)", async () => {
    const { event, field, startsAt, rootAdmin } = await draftEvent({ teams: 4, rounds: 1 });
    await loadBracket(event.id, rootAdmin, roundsOfGames(field, { rounds: 1, games: 2 }, startsAt));
    const game = await gameOf(event.id, 1);
    const side = await getPrisma().sportEventRoundMatchGameSideResult.findFirstOrThrow({ where: { sportEventRoundMatchGameId: game.id }, select: { id: true } });
    await getPrisma().adminOverride.createMany({ data: [
      { fact: 'GAME_KICKOFF', kind: 'FILL', note: 'Held', enteredAt: new Date(), sportEventRoundMatchGameId: game.id },
      { fact: 'GAME_SIDE_SCORE', kind: 'CORRECTION', note: 'Held', enteredAt: new Date(), sportEventRoundMatchGameSideResultId: side.id },
    ] });
    await expect(getPrisma().sportEventRoundMatchGame.delete({ where: { id: game.id } })).rejects.toThrow();

    const deleted = await getApp().inject({ method: 'DELETE', url: `/api/v1/events/${event.id}`, headers: { authorization: `Bearer ${rootAdmin.accessToken}` } });

    expect([deleted.statusCode, deleted.body]).toEqual([204, '']);
    await expect(getPrisma().adminOverride.count({ where: { OR: [{ sportEventRoundMatchGameId: game.id }, { sportEventRoundMatchGameSideResultId: side.id }] } })).resolves.toBe(0);
  });
});

describe('REFRESH_EVENT_DERIVATIONS job: a bracket write\'s event is brought up to date by one job (#4550)', () => {
  const waiting = async (sportEventId: string) => (await getPrisma().backgroundJob.findMany({
    where: { sportEventId, type: BackgroundJobType.REFRESH_EVENT_DERIVATIONS, status: BackgroundJobStatus.QUEUED }, select: { payload: true },
  })).map((job) => job.payload);

  /** What the job works out for the event: its slot's dates and lock, each Game's lock, and the match its tiebreaker game is on. */
  async function derivedFacts(sportEventId: string) {
    const slot = await getPrisma().sportEventSlot.findFirstOrThrow({
      where: { sportEventId },
      select: { tiebreakerGame: { select: { match: { select: { matchNumber: true } } } }, seasonSlot: { select: { startsAt: true, endsAt: true, locksAt: true, lockSource: true } } },
    });
    const games = await getPrisma().sportEventRoundMatchGame.findMany({ where: { sportEventId }, select: { locksAt: true, lockSource: true, match: { select: { matchNumber: true } } }, orderBy: { match: { matchNumber: 'asc' } } });
    return { slot: slot.seasonSlot, tiebreakerMatch: slot.tiebreakerGame?.match.matchNumber ?? null, games };
  }

  it('waits as one job for its event, however many bracket writes come before it runs', async () => {
    const { event, field, startsAt, rootAdmin } = await draftEvent({ teams: 6, rounds: 1 });
    const load = (games: number) => loadBracket(event.id, rootAdmin, roundsOfGames(field, { rounds: 1, games }, startsAt));

    await load(1);
    expect(await waiting(event.id)).toEqual([{ sportEventId: event.id }]);
    await load(2);
    await load(3);

    expect(await waiting(event.id)).toEqual([{ sportEventId: event.id }]);
  });

  it('leaves the slot dates, locks and tiebreaker game a writer of the same games works out in its own unit of work', async () => {
    const byJob = await draftEvent({ teams: 6, rounds: 1, isTestData: false });
    const inline = await draftEvent({ teams: 6, rounds: 1, isTestData: false });
    // The same kickoffs for both, a day after the slots' own dates, so dating the slot moves it.
    const kickoff = new Date(byJob.startsAt.getTime() + DAY);
    for (const { event, field, rootAdmin } of [byJob, inline]) await loadBracket(event.id, rootAdmin, roundsOfGames(field, { rounds: 1, games: 3 }, kickoff));
    await getPrisma().backgroundJob.deleteMany({ where: { sportEventId: inline.event.id } });

    await runningEveryBackgroundJob(async () => undefined);
    await integrationEventDerivations().afterWrite([inline.event.id], [EventWrite.GAMES_CHANGED]);

    const facts = await derivedFacts(byJob.event.id);
    expect(facts).toMatchObject({
      slot: { startsAt: kickoff, endsAt: new Date(kickoff.getTime() + 2 * HOUR), locksAt: new Date(kickoff.getTime() - LEAD), lockSource: LockSource.START_TIME },
      tiebreakerMatch: 3,
    });
    expect(await derivedFacts(inline.event.id)).toEqual(facts);
  });

  it('[run-twice] moves the event\'s results version once for the tiebreaker game it chooses, and a second run writes nothing and queues nothing', async () => {
    const { event, field, startsAt, rootAdmin } = await draftEvent({ teams: 6, rounds: 1, isTestData: false });
    await loadBracket(event.id, rootAdmin, roundsOfGames(field, { rounds: 1, games: 3 }, startsAt));
    const moved = await resultsVersionsSince([event.id]);
    const run = refreshEventDerivationsJobHandler(integrationEventDerivations());

    await holdingBackgroundJobs(async () => {
      await expect(run({ sportEventId: event.id })).resolves.toMatchObject({ tiebreakers: 1, results: 1 });
      await expect(moved()).resolves.toEqual([1]);

      await expect(expectSecondRunWritesNothing(() => run({ sportEventId: event.id }))).resolves.toMatchObject({ changedCount: 0 });
      await expect(moved()).resolves.toEqual([1]);
    });
  });
});
