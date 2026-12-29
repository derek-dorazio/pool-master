import { feedLoad, feedWrite, loadBracketOver } from '../../support/feed-bracket-load';
import { expect } from '@jest/globals';
import { FEED_SOURCE } from '../../support/fed-facts';
import { randomUUID } from 'node:crypto';
import { AdminOverrideFact, AdminOverrideLockScope, BackgroundJobType, HomeAway, ProviderSyncFindingKind, Sport, StartPrecision } from '@poolmaster/shared/domain';
import { timedPrecisionOf } from '../../support/timed-starts';
import { PrismaSportEventParticipantRepository, PrismaSportEventRepository, PrismaSportEventRoundMatchRepository, PrismaSportEventRoundRepository } from '../../../packages/core-api/src/adapters';
import { PrismaSlotTiebreakerRepository } from '../../../packages/core-api/src/adapters/prisma-slot-tiebreaker-repository';
import { SlotTiebreakerService } from '../../../packages/core-api/src/modules/events/slot-tiebreaker-service';
import { testDomainEvents } from '../../support/domain-events';
import { calledVia, viaAdmin, viaJobHandler, type AsyncTestEntryPoint } from '../../support/in-memory-background-jobs';
import { expectDefined } from '../../support/expect-defined';
import { fixtureSeasonId } from '../../support/event-edition';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { createRoundRows, createSportEventRow } from '../../support/sport-event-rows';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { cleanupTestData, getAppPrisma, getPrisma, asJobUnit, asRootAdminRequest, asWriteRoute, integrationAdapters, integrationEventGames, integrationSportEventServices, integrationSyncFindings, setupIntegrationTests, teardownIntegrationTests, integrationEventResults } from '../helpers';
import { recordStatements, statementCounts, expectCountsWithin } from '../statement-log';
import { cancelMatches } from '../../support/match-rows';
import { holdTransaction, waitUntilBlockedBy } from '../contest-lock';
import { resultsVersionsSince } from '../results-version';

// An event slot's tiebreaker game (#2048) against real Postgres: the rule over a week's Games, run
// again on a schedule change until the slot locks (#3078) or the chosen game starts, and a cancelled or moved game replaced
// with a finding. No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** The day before the week, before the slot's lock: the slot locks at its first kickoff, Sunday early. */
const SATURDAY = new Date('2027-01-09T18:00:00.000Z');
const SUNDAY_EARLY = new Date('2027-01-10T18:00:00.000Z');
const SUNDAY_LATE = new Date('2027-01-10T21:25:00.000Z');
const MONDAY_NIGHT = new Date('2027-01-12T01:15:00.000Z');

/** A week of three games in one slot: two on Sunday and one on Monday night; released unless a test asks for a draft. */
async function week(status: 'SCHEDULED' | 'DRAFT' = 'SCHEDULED') {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.FOOTBALL },
    create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) },
    update: {},
  });
  const sportLeague = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Tiebreaker league ${randomUUID()}` },
  });
  const event = await asWriteRoute(async () => createSportEventRow(new PrismaSportEventRepository(getAppPrisma()), {
    sportLeagueId: sportLeague.id,
    sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, 2027),
    name: 'Week 18',
    startDate: SUNDAY_EARLY,
    status,
    autoLifecycleEnabled: false,
  }));
  await asWriteRoute(() => createRoundRows(prisma, new PrismaSportEventRoundRepository(getAppPrisma()), event, [{ roundNumber: 1, scheduledDate: SUNDAY_EARLY }]));
  const teams = await Promise.all(['A', 'B', 'C', 'D', 'E', 'F'].map((name) => prisma.sportLeagueParticipant.create({ data: { sportLeagueId: sportLeague.id, name: `Team ${name}`, participantType: 'TEAM' } })));
  const field = new PrismaSportEventParticipantRepository(getAppPrisma());
  await asWriteRoute(() => field.createMany(event.id, teams.map((team) => ({ participantId: team.id }))));
  const rows = await field.findBySportEvent(event.id);
  const row = (index: number) => expectDefined(rows.find((each) => each.participantId === teams[index]?.id), 'field row').id;
  const matches = new PrismaSportEventRoundMatchRepository(getAppPrisma());
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  const kickoffs = [SUNDAY_EARLY, SUNDAY_LATE, MONDAY_NIGHT];
  await asWriteRoute(() => matches.replaceBracket(event.id, feedWrite(ids.map((id, index) => ({
    id, roundNumber: 1, matchNumber: index + 1,
    sides: [
      { sideNumber: 1, sportEventParticipantId: row(index * 2 + 1), homeAway: HomeAway.AWAY },
      { sideNumber: 2, sportEventParticipantId: row(index * 2), homeAway: HomeAway.HOME },
    ],
    isNeutralSite: false, scheduledDate: kickoffs[index] ?? null, scheduledDatePrecision: timedPrecisionOf(kickoffs[index] ?? null), advancesToMatchId: null, advancesToSideNumber: null, loserAdvancesToMatchId: null, loserAdvancesToSideNumber: null, seedGroupId: null, gameOneLock: null,
  })))));
  const games = await prisma.sportEventRoundMatchGame.findMany({ where: { sportEventId: event.id }, select: { id: true, sportEventRoundMatchId: true } });
  const gameOf = (index: number) => expectDefined(games.find((game) => game.sportEventRoundMatchId === ids[index]), 'game').id;
  const slot = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { id: true, sportLeagueSeasonCompetitionSlotId: true } });
  return { event, sportLeague, matchIds: ids, gameOf, slot, matches };
}

function rootAdmin() {
  const id = randomUUID();
  return getPrisma().user.create({ data: { email: `admin-${id}@integration.test`, username: `admin-${id}`, firstName: 'Root', lastName: 'Admin', isRootAdmin: true } });
}

/** The tiebreaker service as the app calls it: its refresh is the REFRESH_SLOT_TIEBREAKERS job's. */
function service(now: Date) {
  return calledVia(new SlotTiebreakerService({ years: integrationAdapters().championshipYears, eventResults: integrationEventResults(),
    slots: new PrismaSlotTiebreakerRepository(getAppPrisma()),
    scopeLocks: integrationAdapters(getAppPrisma()).scopeLocks,
    findings: integrationSyncFindings(),
    domainEvents: testDomainEvents(),
    now: () => now,
  }), { refresh: inRuleJobUnit, chooseTiebreakerGame: inWriteRoute });
}

/** The rule's job, in its unit of work as the runner opens it: the save's event lock needs one (#3555). */
const inRuleJobUnit: AsyncTestEntryPoint = (work) => viaJobHandler(() => asJobUnit(work));
/** A root admin's choice, in its route's unit of work; the caller gives the request. */
const inWriteRoute: AsyncTestEntryPoint = (work) => asWriteRoute(work);
/** A root admin's request and its route's unit of work, as the choose route runs it (#3555). */
const asAdmin = (userId: string): AsyncTestEntryPoint => (work) => viaAdmin(userId)(() => asWriteRoute(work));

async function storedTiebreaker(sportEventSlotId: string): Promise<string | null> {
  return (await getPrisma().sportEventSlot.findUniqueOrThrow({ where: { id: sportEventSlotId }, select: { tiebreakerGameId: true } })).tiebreakerGameId;
}

describe('SlotTiebreakerService.refresh', () => {
  it('chooses the week\'s last kickoff, writing it with the jobs that rebuild the boards and tell live contests their standings, and no second run of the rule', async () => {
    const { event, gameOf, slot } = await week();

    expect(await service(SUNDAY_EARLY).refresh([event.id])).toEqual({ changedCount: 1, replacedCount: 0, changedEventIds: [event.id] });

    expect(await storedTiebreaker(slot.id)).toBe(gameOf(2));
    const jobs = await getPrisma().backgroundJob.findMany({ where: { sportEventId: event.id }, select: { type: true } });
    // A changed tiebreaker is a results change: its event's live contests hear their standings (#2849).
    expect(jobs.map((job) => job.type)).toEqual([BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS]);
  });

  it('moves the event\'s results version once with the rule\'s chosen game, and not when the rule runs again and its game is already chosen (#3113)', async () => {
    const { event } = await week();
    const moved = await resultsVersionsSince([event.id]);

    await service(SUNDAY_EARLY).refresh([event.id]);
    await expect(moved()).resolves.toEqual([1]);
    expect(await service(SUNDAY_EARLY).refresh([event.id])).toEqual({ changedCount: 0, replacedCount: 0, changedEventIds: [] });
    await expect(moved()).resolves.toEqual([1]);
  });

  it('reads an event\'s slots and Games in a fixed number of statements, and changes nothing when the rule\'s game is already chosen', async () => {
    const { event } = await week();
    await service(SUNDAY_EARLY).refresh([event.id]);

    const { result, statements } = await recordStatements(() => service(SUNDAY_EARLY).refresh([event.id]));

    expect(result).toEqual({ changedCount: 0, replacedCount: 0, changedEventIds: [] });
    // Pinned: one read of the slots and one of their Games, each with its relations (a Game's match,
    // its sides' teams and its round; a slot's kind, its league's poll size and its poll, #2165);
    // no write. A league with no provider selected reads no provider league. Before them, one
    // statement locks the events' rows (#3555).
    expectCountsWithin(statementCounts(statements), [
      ['SELECT sport_event_participants', 1],
      ['SELECT sport_event_round_match_games', 1],
      ['SELECT sport_event_round_match_sides', 1],
      ['SELECT sport_event_round_matches', 1],
      ['SELECT sport_event_rounds', 1],
      ['SELECT sport_event_slots', 1],
      ['SELECT sport_events', 1],
      ['SELECT sport_league_competition_slots', 1],
      ['SELECT sport_league_season_competition_slot_poll_ranks', 1],
      ['SELECT sport_league_season_competition_slots', 1],
      ['SELECT sport_league_seasons', 1],
      ['SELECT sport_league_sync_providers', 1], // each league read reads its per-kind sync providers (#3288)
      ['SELECT sport_leagues', 1],
    ]);
  });

  it('chooses each of several events\' own last kickoff in one pass, and reads them in the same statements as one event, each slot reading only its own event\'s Games', async () => {
    const one = await week();
    const two = await week();

    // The changed events in no set order: the writes land in the order their slots were read.
    const refreshed = await service(SUNDAY_EARLY).refresh([one.event.id, two.event.id]);
    expect({ ...refreshed, changedEventIds: [...refreshed.changedEventIds].sort() }).toEqual({ changedCount: 2, replacedCount: 0, changedEventIds: [one.event.id, two.event.id].sort() });

    expect(await storedTiebreaker(one.slot.id)).toBe(one.gameOf(2));
    expect(await storedTiebreaker(two.slot.id)).toBe(two.gameOf(2));
    const single = await recordStatements(() => service(SUNDAY_EARLY).refresh([one.event.id]));
    const both = await recordStatements(() => service(SUNDAY_EARLY).refresh([one.event.id, two.event.id]));
    expect(both.result).toEqual({ changedCount: 0, replacedCount: 0, changedEventIds: [] });
    expect(statementCounts(both.statements)).toEqual(statementCounts(single.statements));
    const slots = await new PrismaSlotTiebreakerRepository(getAppPrisma()).findBySportEvents([one.event.id, two.event.id]);
    expect(slots.map((slot) => ({ sportEventId: slot.sportEventId, games: slot.games.length }))).toEqual(expect.arrayContaining([
      { sportEventId: one.event.id, games: 3 },
      { sportEventId: two.event.id, games: 3 },
    ]));
    expect(slots).toHaveLength(2);
  });

  it('moves to the new last kickoff when the schedule changes before the slot locks', async () => {
    const { event, matchIds, gameOf, slot, matches } = await week();
    await service(SATURDAY).refresh([event.id]);

    await asWriteRoute(() => matches.edit(expectDefined(matchIds[1]), { kickoff: { scheduled: { scheduledDate: new Date('2027-01-12T03:00:00.000Z'), scheduledDatePrecision: StartPrecision.DATE_TIME }, source: FEED_SOURCE } }));
    await service(SATURDAY).refresh([event.id]);

    expect(await storedTiebreaker(slot.id)).toBe(gameOf(1));
  });

  it('keeps the slot\'s game once the slot\'s lock has passed, though that game has not started and the schedule now makes another the last (#3078)', async () => {
    const { event, matchIds, gameOf, slot, matches } = await week();
    await service(SATURDAY).refresh([event.id]);

    await asWriteRoute(() => matches.edit(expectDefined(matchIds[1]), { kickoff: { scheduled: { scheduledDate: new Date('2027-01-12T03:00:00.000Z'), scheduledDatePrecision: StartPrecision.DATE_TIME }, source: FEED_SOURCE } }));
    expect(await service(SUNDAY_EARLY).refresh([event.id])).toEqual({ changedCount: 0, replacedCount: 0, changedEventIds: [] });

    expect(await storedTiebreaker(slot.id)).toBe(gameOf(2));
  });

  it('keeps the chosen game once it has started, whatever the schedule does next', async () => {
    const { event, matchIds, gameOf, slot, matches } = await week();
    await service(SUNDAY_EARLY).refresh([event.id]);

    await asWriteRoute(() => matches.edit(expectDefined(matchIds[1]), { kickoff: { scheduled: { scheduledDate: new Date('2027-01-12T03:00:00.000Z'), scheduledDatePrecision: StartPrecision.DATE_TIME }, source: FEED_SOURCE } }));
    expect(await service(new Date('2027-01-12T01:30:00.000Z')).refresh([event.id])).toEqual({ changedCount: 0, replacedCount: 0, changedEventIds: [] });

    expect(await storedTiebreaker(slot.id)).toBe(gameOf(2));
  });

  it('replaces a cancelled game by the rule\'s next choice and raises a finding, though the game had started', async () => {
    const { event, sportLeague, matchIds, gameOf, slot } = await week();
    await service(SUNDAY_EARLY).refresh([event.id]);

    // The feed calls the game off.
    await cancelMatches(getAppPrisma(), [expectDefined(matchIds[2])]);
    expect(await service(new Date('2027-01-12T02:00:00.000Z')).refresh([event.id])).toEqual({ changedCount: 1, replacedCount: 1, changedEventIds: [event.id] });

    expect(await storedTiebreaker(slot.id)).toBe(gameOf(1));
    const findings = await getPrisma().providerSyncFinding.findMany({ where: { sportEventId: event.id }, select: { kind: true, sportLeagueId: true, severity: true } });
    expect(findings).toEqual([{ kind: ProviderSyncFindingKind.TIEBREAKER_GAME_REPLACED, sportLeagueId: sportLeague.id, severity: 'WARNING' }]);
  });

  it('replaces a game a root admin chose once it is moved out of the slot, clearing the choice and leaving every entry\'s guess untouched', async () => {
    const { event, gameOf, slot } = await week();
    const tiebreakers = service(SATURDAY);
    await tiebreakers.refresh([event.id]);
    const admin = await rootAdmin();
    await asAdmin(admin.id)(() => tiebreakers.chooseTiebreakerGame(event.id, slot.sportLeagueSeasonCompetitionSlotId, gameOf(1), admin.id));

    // The provider moves the chosen game to another week (#2007): its Game is kept, marked moved.
    await getPrisma().sportEventRoundMatchGame.update({ where: { id: gameOf(1) }, data: { movedToGameId: gameOf(0) } });
    const { result, statements } = await recordStatements(() => tiebreakers.refresh([event.id]));
    expect(result).toEqual({ changedCount: 1, replacedCount: 1, changedEventIds: [event.id] });

    const stored = await getPrisma().sportEventSlot.findUniqueOrThrow({ where: { id: slot.id }, select: { tiebreakerGameId: true, tiebreakerGameChosenAt: true, tiebreakerGameChosenByUserId: true } });
    expect(stored).toEqual({ tiebreakerGameId: gameOf(2), tiebreakerGameChosenAt: null, tiebreakerGameChosenByUserId: null });
    // A guess is stored on the entry, never tied to a Game, so it carries over: nothing touches it.
    expect(statements.filter((statement) => statement.sql.includes('contest_entr'))).toEqual([]);
  });

  it('keeps a root admin\'s choice made after a refresh read the slot and before it wrote, so the rule\'s write is skipped and the admin\'s game and name stand', async () => {
    const { event, gameOf, slot } = await week();
    const admin = await rootAdmin();
    const slots = new PrismaSlotTiebreakerRepository(getAppPrisma());
    // The race, made to happen every time: the refresh reads the slot with no game chosen, then a
    // root admin's choice commits, then the refresh writes what the rule chose.
    const racing = new SlotTiebreakerService({ years: integrationAdapters().championshipYears, eventResults: integrationEventResults(),
      slots: {
        findBySportEvents: async (sportEventIds) => {
          const read = await slots.findBySportEvents(sportEventIds);
          await asAdmin(admin.id)(() => service(SATURDAY).chooseTiebreakerGame(event.id, slot.sportLeagueSeasonCompetitionSlotId, gameOf(1), admin.id));
          return read;
        },
        findRuleSlot: (sportEventId, seasonSlotId) => slots.findRuleSlot(sportEventId, seasonSlotId),
        findTiebreakerGameIds: (sportEventId) => slots.findTiebreakerGameIds(sportEventId),
        findChoicesByEvent: (sportEventId) => slots.findChoicesByEvent(sportEventId),
        findChoice: (sportEventId, seasonSlotId) => slots.findChoice(sportEventId, seasonSlotId),
        findTiebreakerGame: (sportEventId, seasonSlotId) => slots.findTiebreakerGame(sportEventId, seasonSlotId),
        saveTiebreakerGames: (writes, followUps) => slots.saveTiebreakerGames(writes, followUps),
      },
      // No lock: the race the event's lock now prevents (#3555), made here to show the guarded write holds without it.
      scopeLocks: { lock: async () => undefined, lockEach: async () => undefined },
      findings: integrationSyncFindings(),
      domainEvents: testDomainEvents(),
      now: () => SATURDAY,
    });
    const result = await viaJobHandler(() => racing.refresh([event.id]));

    const stored = await getPrisma().sportEventSlot.findUniqueOrThrow({ where: { id: slot.id }, select: { tiebreakerGameId: true, tiebreakerGameChosenByUserId: true } });
    expect(stored).toEqual({ tiebreakerGameId: gameOf(1), tiebreakerGameChosenByUserId: admin.id });
    expect(result).toEqual({ changedCount: 0, replacedCount: 0, changedEventIds: [] });
  });

  it('leaves a root admin\'s choice alone on a schedule change while it has not started', async () => {
    const { event, matchIds, gameOf, slot, matches } = await week();
    const tiebreakers = service(new Date('2027-01-10T12:00:00.000Z'));
    const admin = await rootAdmin();
    await asAdmin(admin.id)(() => tiebreakers.chooseTiebreakerGame(event.id, slot.sportLeagueSeasonCompetitionSlotId, gameOf(0), admin.id));

    await asWriteRoute(() => matches.edit(expectDefined(matchIds[0]), { kickoff: { scheduled: { scheduledDate: new Date('2027-01-10T19:00:00.000Z'), scheduledDatePrecision: StartPrecision.DATE_TIME }, source: FEED_SOURCE } }));
    expect(await tiebreakers.refresh([event.id])).toEqual({ changedCount: 0, replacedCount: 0, changedEventIds: [] });

    expect(await storedTiebreaker(slot.id)).toBe(gameOf(0));
  });
});

describe('SlotTiebreakerRepository.findTiebreakerGameIds', () => {
  it('answers the event\'s slot with the Game its tiebreaker is on, none before one is chosen, and not another event\'s', async () => {
    const slots = new PrismaSlotTiebreakerRepository(getAppPrisma());
    const { event, gameOf, slot } = await week();
    const other = await week();
    await service(SUNDAY_EARLY).refresh([other.event.id]);
    await expect(slots.findTiebreakerGameIds(event.id)).resolves.toEqual([]);

    await service(SUNDAY_EARLY).refresh([event.id]);

    await expect(slots.findTiebreakerGameIds(event.id)).resolves.toEqual([{ sportEventSlotId: slot.id, gameId: gameOf(2) }]);
  });
});

describe('SlotTiebreakerRepository.saveTiebreakerGames', () => {
  it('[rule-write] [leaves-others] writes the rule\'s game only to a slot still holding the game and choice read, answers and follows up that write alone, and leaves a slot a root admin chose since as it was', async () => {
    const one = await week();
    const two = await week();
    const slots = new PrismaSlotTiebreakerRepository(getAppPrisma());
    const read = await slots.findBySportEvents([one.event.id, two.event.id]);
    const admin = await rootAdmin();
    await asAdmin(admin.id)(() => service(SATURDAY).chooseTiebreakerGame(two.event.id, two.slot.sportLeagueSeasonCompetitionSlotId, two.gameOf(1), admin.id));
    const followedUp: string[][] = [];

    const written = await slots.saveTiebreakerGames(
      read.map((slot) => ({
        sportEventSlotId: slot.sportEventSlotId,
        tiebreakerGameId: (slot.sportEventId === one.event.id ? one : two).gameOf(2),
        chosen: null,
        read: { tiebreakerGameId: slot.tiebreakerGameId, chosenAt: slot.chosen?.at ?? null },
      })),
      async (made) => {
        followedUp.push(made.map((write) => write.sportEventSlotId));
        return [];
      },
    );

    expect(written.map((write) => write.sportEventSlotId)).toEqual([one.slot.id]);
    expect(followedUp).toEqual([[one.slot.id]]);
    expect(await storedTiebreaker(one.slot.id)).toBe(one.gameOf(2));
    const kept = await getPrisma().sportEventSlot.findUniqueOrThrow({ where: { id: two.slot.id }, select: { tiebreakerGameId: true, tiebreakerGameChosenByUserId: true } });
    expect(kept).toEqual({ tiebreakerGameId: two.gameOf(1), tiebreakerGameChosenByUserId: admin.id });
  });

  it('[admin-write] writes a root admin\'s game, who chose it and when, whatever the slot holds', async () => {
    const { event, gameOf, slot } = await week();
    await service(SATURDAY).refresh([event.id]);
    const admin = await rootAdmin();
    const slots = new PrismaSlotTiebreakerRepository(getAppPrisma());

    const written = await slots.saveTiebreakerGames([{ sportEventSlotId: slot.id, tiebreakerGameId: gameOf(0), chosen: { at: SATURDAY, byUserId: admin.id } }], async () => []);

    expect(written).toHaveLength(1);
    const stored = await getPrisma().sportEventSlot.findUniqueOrThrow({ where: { id: slot.id }, select: { tiebreakerGameId: true, tiebreakerGameChosenAt: true, tiebreakerGameChosenByUserId: true } });
    expect(stored).toEqual({ tiebreakerGameId: gameOf(0), tiebreakerGameChosenAt: SATURDAY, tiebreakerGameChosenByUserId: admin.id });
  });
});

/**
 * One event's tiebreaker writes and its bracket writes take turns on the event's row (#3555). A
 * bracket reload deletes Games, and a Game's delete clears the slot that names it (`SetNull`):
 * Game, then slot. The rule's write moves a slot onto a Game: slot, then the Game's key. Run at
 * once on one event's several slots, the two deadlock. Each takes the event's row first, so the
 * second waits for the first. Each test holds the event's row from a connection of its own, as the
 * other writer would.
 */
describe('a slot tiebreaker write and a bracket write of one event', () => {
  /** Holds the event's row as a bracket reload or a tiebreaker write would, until `release`. */
  const holdEvent = (sportEventId: string) => holdTransaction(getPrisma(), (tx) => tx.$queryRaw`SELECT id FROM "sport_events" WHERE id = ${sportEventId}::uuid FOR NO KEY UPDATE`);

  /** True when `write` waited for the holder; false when it finished without waiting. */
  async function waitedFor(holderPid: number, write: Promise<unknown>): Promise<boolean> {
    return Promise.race([waitUntilBlockedBy(getPrisma(), holderPid).then(() => true), write.then(() => false)]);
  }

  it('makes the rule\'s tiebreaker write wait while a bracket write holds the event, then choose the week\'s last kickoff', async () => {
    const { event, gameOf, slot } = await week();
    const reload = holdEvent(event.id);
    const pid = await reload.ready;

    const refreshed = service(SUNDAY_EARLY).refresh([event.id]);
    const waited = await waitedFor(pid, refreshed);
    await reload.release();

    expect(waited).toBe(true);
    await expect(refreshed).resolves.toEqual({ changedCount: 1, replacedCount: 0, changedEventIds: [event.id] });
    expect(await storedTiebreaker(slot.id)).toBe(gameOf(2));
  });

  it('makes a root admin\'s tiebreaker choice wait while a bracket write holds the event, then keep the choice', async () => {
    const { event, gameOf, slot } = await week();
    const admin = await rootAdmin();
    const reload = holdEvent(event.id);
    const pid = await reload.ready;

    const chosen = asAdmin(admin.id)(() => service(SATURDAY).chooseTiebreakerGame(event.id, slot.sportLeagueSeasonCompetitionSlotId, gameOf(1), admin.id));
    const waited = await waitedFor(pid, chosen);
    await reload.release();

    expect(waited).toBe(true);
    await chosen;
    expect(await storedTiebreaker(slot.id)).toBe(gameOf(1));
  });

  /** A stored match's side, as a reload names it again: side 1 away, side 2 home. */
  const sideOf = (sides: readonly { sideNumber: number; sportEventParticipantId: string | null }[], sideNumber: number) => ({
    sideNumber,
    sportEventParticipantId: expectDefined(sides.find((side) => side.sideNumber === sideNumber)?.sportEventParticipantId, `side ${String(sideNumber)}`),
    homeAway: sideNumber === 1 ? HomeAway.AWAY : HomeAway.HOME,
  });

  it('makes the rule\'s tiebreaker write wait while a feed\'s write step holds the event for its standing overrides, so both take the one scope lock', async () => {
    const { event, gameOf, slot } = await week();
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => { release = resolve; });
    let read: (pid: number) => void = () => undefined;
    const readUnder = new Promise<number>((resolve) => { read = resolve; });

    // A feed's write step: its read of the event's standing overrides, which takes the event's scope lock itself.
    const step = asJobUnit(async () => {
      await integrationAdapters(getAppPrisma()).adminOverrides.standingOverridesToWrite({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId: event.id }, [AdminOverrideFact.GAME_KICKOFF]);
      read(await getAppPrisma().$transaction(async (tx) => (await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`)[0].pid));
      await released;
    });
    const pid = await readUnder;

    const refreshed = service(SUNDAY_EARLY).refresh([event.id]);
    const waited = await waitedFor(pid, refreshed);
    release();
    await step;

    expect(waited).toBe(true);
    await expect(refreshed).resolves.toEqual({ changedCount: 1, replacedCount: 0, changedEventIds: [event.id] });
    expect(await storedTiebreaker(slot.id)).toBe(gameOf(2));
  });

  it('makes a root admin\'s tiebreaker choice of a Game a bracket load is creating wait for the load\'s commit, then store that Game', async () => {
    const { event, matchIds, slot } = await week('DRAFT');
    const admin = await rootAdmin();
    const before = new Set((await getPrisma().sportEventRoundMatchGame.findMany({ where: { sportEventId: event.id }, select: { id: true } })).map((game) => game.id));
    const stored = await getPrisma().sportEventRoundMatch.findMany({ where: { id: { in: matchIds } }, include: { sides: true } });
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => { release = resolve; });
    let wrote: (seen: { pid: number; gameIds: string[] }) => void = () => undefined;
    const written = new Promise<{ pid: number; gameIds: string[] }>((resolve) => { wrote = resolve; });

    // The real load, paused after its writes and before its commit, still holding what it took.
    const loaded = asRootAdminRequest(() => asWriteRoute(async () => {
      await loadBracketOver(integrationSportEventServices().bracket, integrationEventGames(), event.id, feedLoad(stored.map((match) => ({
        roundNumber: 1, matchNumber: match.matchNumber,
        sides: [sideOf(match.sides, 1), sideOf(match.sides, 2)],
        isNeutralSite: false, scheduledDate: SUNDAY_LATE, advancesTo: null,
      }))));
      wrote(await getAppPrisma().$transaction(async (tx) => {
        const [{ pid }] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
        const games = await tx.sportEventRoundMatchGame.findMany({ where: { sportEventId: event.id }, select: { id: true } });
        return { pid, gameIds: games.map((game) => game.id) };
      }));
      await released;
    }));
    const { pid, gameIds } = await written;
    const created = expectDefined(gameIds.find((id) => !before.has(id)), 'a Game the load created');

    const chosen = asAdmin(admin.id)(() => service(SATURDAY).chooseTiebreakerGame(event.id, slot.sportLeagueSeasonCompetitionSlotId, created, admin.id));
    await waitUntilBlockedBy(getPrisma(), pid);
    release();
    await loaded;
    await chosen;

    expect(await storedTiebreaker(slot.id)).toBe(created);
  });

  it('makes a draft\'s bracket reload wait while a tiebreaker write holds the event, then land with the slot still naming the Game the refresh chose, which the reload keeps', async () => {
    const { event, matchIds, slot } = await week('DRAFT');
    await service(SUNDAY_EARLY).refresh([event.id]);
    // The week's last kickoff, the rule's choice.
    const chosen = expectDefined(await storedTiebreaker(slot.id), 'the refresh\'s choice');
    const write = holdEvent(event.id);
    const pid = await write.ready;

    const stored = await getPrisma().sportEventRoundMatch.findMany({ where: { id: { in: matchIds } }, include: { sides: true } });
    const reloaded = asRootAdminRequest(() => asWriteRoute(() => loadBracketOver(integrationSportEventServices().bracket, integrationEventGames(), event.id, feedLoad(stored.map((match) => ({
      roundNumber: 1, matchNumber: match.matchNumber,
      sides: [sideOf(match.sides, 1), sideOf(match.sides, 2)],
      isNeutralSite: false, scheduledDate: SUNDAY_LATE, advancesTo: null,
    }))))));
    const waited = await waitedFor(pid, reloaded);
    await write.release();

    expect(waited).toBe(true);
    await reloaded;
    const games = await getPrisma().sportEventRoundMatchGame.findMany({ where: { sportEventId: event.id }, select: { id: true } });
    expect(await storedTiebreaker(slot.id)).toBe(chosen);
    expect(games.map((game) => game.id)).toContain(chosen);
  });
});

describe('PrismaSlotTiebreakerRepository, one slot', () => {
  it('PrismaSlotTiebreakerRepository.findChoice answers one slot of the event with its Games as the rule reads them, and null for another event\'s slot', async () => {
    const [mine, other] = [await week(), await week()];
    const slots = new PrismaSlotTiebreakerRepository(getAppPrisma());

    const found = await slots.findChoice(mine.event.id, mine.slot.sportLeagueSeasonCompetitionSlotId);

    expect(found?.games.map((game) => game.id).sort()).toEqual([0, 1, 2].map(mine.gameOf).sort());
    expect(await slots.findBySportEvents([mine.event.id])).toMatchObject([found]);
    await expect(slots.findChoice(mine.event.id, other.slot.sportLeagueSeasonCompetitionSlotId)).resolves.toBeNull();
  });

  it('PrismaSlotTiebreakerRepository.findRuleSlot answers one slot as the rule reads every slot of the event, and null for another event\'s slot', async () => {
    const [mine, other] = [await week(), await week()];
    const slots = new PrismaSlotTiebreakerRepository(getAppPrisma());

    const found = await slots.findRuleSlot(mine.event.id, mine.slot.sportLeagueSeasonCompetitionSlotId);

    expect(found?.games).toHaveLength(3);
    expect([found]).toEqual(await slots.findBySportEvents([mine.event.id]));
    await expect(slots.findRuleSlot(mine.event.id, other.slot.sportLeagueSeasonCompetitionSlotId)).resolves.toBeNull();
  });

  it('PrismaSlotTiebreakerRepository.findChoicesByEvent answers every slot of the event with its Games as the rule reads them, and none of another event\'s', async () => {
    const [mine, other] = [await week(), await week()];
    const slots = new PrismaSlotTiebreakerRepository(getAppPrisma());

    const found = await slots.findChoicesByEvent(mine.event.id);

    expect(found.map((slot) => slot.sportEventSlotId)).toEqual([mine.slot.id]);
    expect(await slots.findBySportEvents([mine.event.id])).toMatchObject(found);
    expect(found.flatMap((slot) => slot.games.map((game) => game.id))).not.toContain(other.gameOf(0));
  });

  it('PrismaSlotTiebreakerRepository.findTiebreakerGame answers the game the slot holds with its match\'s kickoff, and null while it holds none and for another event\'s slot', async () => {
    const [mine, other] = [await week(), await week()];
    const slots = new PrismaSlotTiebreakerRepository(getAppPrisma());
    const held = () => slots.findTiebreakerGame(mine.event.id, mine.slot.sportLeagueSeasonCompetitionSlotId);
    await getPrisma().sportEventSlot.update({ where: { id: mine.slot.id }, data: { tiebreakerGameId: null } });
    await expect(held()).resolves.toBeNull();

    await getPrisma().sportEventSlot.update({ where: { id: mine.slot.id }, data: { tiebreakerGameId: mine.gameOf(1) } });

    await expect(held()).resolves.toEqual({ gameId: mine.gameOf(1), scheduledDate: SUNDAY_LATE });
    await expect(slots.findTiebreakerGame(other.event.id, mine.slot.sportLeagueSeasonCompetitionSlotId)).resolves.toBeNull();
  });
});
