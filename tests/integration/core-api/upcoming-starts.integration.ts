/**
 * Integration tests: the root admin's Upcoming starts read (#3065, epic #3063), against Postgres.
 * The reader lists every synced slot and Game starting in the window and every one holding an open
 * start finding; the route judges each and answers with its DTO; its statement count is fixed.
 */

import { createFeedGame } from '../../support/feed-game-writes';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import {
  HomeAway,
  AdminOverrideCloseReason,
  AdminOverrideFact,
  AdminOverrideKind,
  ContestStatus,
  ContestType,
  LockSource,
  MatchStatus,
  ProviderSyncFindingAction,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  ProviderSyncFindingStatus,
  SeasonSlotStatus,
  Sport,
  StartPrecision,
  StartWatchAction,
  StartWatchHorizon,
  StartWatchState, ProviderCode } from '@poolmaster/shared/domain';
import { UpcomingStartsResponseSchema } from '@poolmaster/shared/dto';
import { cleanupTestData, createTestUser, eachCallAsWriteRoute, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationAdapters } from '../helpers';
import { get } from '../list-route-seeds';
import { refreshEventLocks } from '../event-locks';
import { expectConstantQueries } from '../query-scaling';
import { createMatchRow } from '../../support/match-rows';
import { createContestRow } from '../../support/contest-rows';
import { linkedProviderEvent } from '../../support/event-edition';
import { mapGameAtProvider } from '../../support/game-provider-mappings';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { syncLeagueTo } from '../../support/league-sync';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { dateSyncedSlot, linkUndatedSyncedSlot } from '../../support/test-slots';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { zFindingsListResponse } from '@poolmaster/contract/sdk/schemas';
import { syncFindingsIn } from '../../support/findings-rows';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const HOUR = 60 * 60 * 1000;
const NOW = new Date('2027-05-01T18:00:00.000Z');
const at = (offsetMs: number, now: Date = NOW) => new Date(now.getTime() + offsetMs);
/** The window the service asks for at NOW: 12 hours back to 48 ahead. */
const WINDOW = { from: at(-12 * HOUR), to: at(48 * HOUR) };

/** An active golf league synced from BALLDONTLIE's PGA TOUR; `active: false` makes one no provider syncs. */
async function syncedLeague({ active = true }: { active?: boolean } = {}): Promise<string> {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({ where: { sport: Sport.GOLF }, create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) }, update: {} });
  const league = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Starts Tour ${randomUUID().slice(0, 8)}`, isActive: true },
  });
  await syncLeagueTo(prisma, league.id, 'pga');
  if (!active) await prisma.sportLeague.update({ where: { id: league.id }, data: { isActive: false } });
  return league.id;
}

/**
 * An event of the league with a synced slot posted to start at `startsAt`; with null, its slot the
 * sync has not dated yet, beside its first round, played and completed a month ago.
 */
async function eventStarting(sportLeagueId: string, startsAt: Date | null) {
  const prisma = getPrisma();
  const event = await linkedProviderEvent(prisma, {
    providerCode: ProviderCode.BALLDONTLIE, externalId: `starts-${randomUUID()}`, name: 'Starts Open', startDate: startsAt ?? at(-30 * 24 * HOUR), sportLeagueId,
  });
  const slot = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { id: true, sportLeagueSeasonCompetitionSlotId: true } });
  if (startsAt === null) {
    await setSlotStatusByHand(prisma, [slot.sportLeagueSeasonCompetitionSlotId], SeasonSlotStatus.COMPLETED, (await createTestUser({ isRootAdmin: true })).user.id);
    const undatedId = await linkUndatedSyncedSlot(prisma, event);
    const undated = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportLeagueSeasonCompetitionSlotId: undatedId }, select: { id: true } });
    return { id: event.id, sportEventSlotId: undated.id, seasonSlotId: undatedId };
  }
  await dateSyncedSlot(prisma, slot.sportLeagueSeasonCompetitionSlotId, { startsAt, endsAt: at(4 * HOUR, startsAt) });
  return { id: event.id, sportEventSlotId: slot.id, seasonSlotId: slot.sportLeagueSeasonCompetitionSlotId };
}

/** A Game 1 of a new Match of the event's first round, its kickoff on the Match as `gameKickoffOf` reads it. */
async function gameOf(event: { id: string; sportEventSlotId: string }, kickoff: Date | null, status: MatchStatus = MatchStatus.SCHEDULED, precision: StartPrecision = StartPrecision.DATE_TIME) {
  const prisma = getPrisma();
  const round = await prisma.sportEventRound.findFirstOrThrow({ where: { sportEventId: event.id, roundNumber: 1 }, select: { id: true } });
  const matchNumber = await prisma.sportEventRoundMatch.count({ where: { sportEventId: event.id } }) + 1;
  // A Match and its Game as the feed's Game sync leaves them.
  return createFeedGame(getPrisma(), {
    sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId: event.sportEventSlotId, matchNumber,
    kickoff: kickoff === null ? null : { scheduledDate: kickoff, scheduledDatePrecision: precision }, status,
  });
}

/** An open start finding, as the provider findings check raises it (#3064). */
async function openFinding(sportLeagueId: string, kind: ProviderSyncFindingKind, subject: { seasonSlotId?: string; sportEventId?: string; providerValue?: string }) {
  return getPrisma().providerSyncFinding.create({
    data: { kind, severity: ProviderSyncFindingSeverity.WARNING, status: ProviderSyncFindingStatus.OPEN, sportLeagueId, firstSeenAt: NOW, lastSeenAt: NOW, statusChangedAt: NOW, ...subject },
  });
}

/** A contest in `status` covering the events. */
async function contestOver(sportEventIds: string[], status: ContestStatus = ContestStatus.ACTIVE) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `US${suffix.toUpperCase()}`, name: `Upcoming ${suffix}` } });
  return createContestRow(prisma, integrationAdapters().contests, {
    leagueId: league.id, sportEventIds, name: `Watch ${suffix}`, status, contestType: ContestType.CLUTCH_CARD,
  });
}

const reader = () => integrationAdapters().upcomingStarts;

describe('UpcomingStartsReader.findUpcomingStarts: the slots and Games Upcoming starts reads (#3065)', () => {
  it('[in-window] reads a synced slot starting in the window with its Games kicking off in it, earliest first, its league\'s time zone, and whether an open or live contest covers it', async () => {
    const sportLeagueId = await syncedLeague();
    await getPrisma().sportLeague.update({ where: { id: sportLeagueId }, data: { timeZone: 'America/Denver' } });
    const later = await eventStarting(sportLeagueId, at(30 * HOUR));
    const soon = await eventStarting(sportLeagueId, at(-2 * HOUR));
    await contestOver([soon.id]);
    const lateGame = await gameOf(soon, at(3 * HOUR));
    const earlyGame = await gameOf(soon, at(-2 * HOUR));
    await gameOf(soon, at(60 * HOUR));

    const slots = (await reader().findUpcomingStarts(WINDOW)).filter((slot) => slot.sportLeague.id === sportLeagueId);

    expect(slots.map((slot) => [slot.seasonSlotId, slot.covered])).toEqual([[soon.seasonSlotId, true], [later.seasonSlotId, false]]);
    expect(slots[0]?.sportLeague.timeZone).toBe('America/Denver');
    expect(slots[0]?.games.map((game) => [game.id, game.kickoff])).toEqual([[earlyGame.id, at(-2 * HOUR)], [lateGame.id, at(3 * HOUR)]]);
    expect(slots[0]?.event).toEqual({ id: soon.id, name: { name: 'Starts Open', weekName: null }, status: expect.any(String) });
  });

  it('names a Game\'s visitor first where one side hosts it, and side 1 first at a neutral site (#4406)', async () => {
    const event = await eventStarting(await syncedLeague(), at(-2 * HOUR));
    const prisma = getPrisma();
    const round = await prisma.sportEventRound.findFirstOrThrow({ where: { sportEventId: event.id, roundNumber: 1 }, select: { id: true } });
    const seated = async (matchNumber: number, isNeutralSite: boolean) => {
      const match = await createMatchRow(prisma, { sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId: event.sportEventSlotId, matchNumber, teams: [null, null], isNeutralSite, scheduledDate: at(matchNumber * HOUR) });
      return prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: match.id }, select: { id: true } });
    };
    const [hosted, neutral] = [await seated(1, false), await seated(2, true)];
    // The hosted Game's home team is its side 1.
    for (const [sideNumber, homeAway] of [[1, HomeAway.HOME], [2, HomeAway.AWAY]] as const) {
      await prisma.sportEventRoundMatchGameSideResult.updateMany({ where: { sportEventRoundMatchGameId: hosted.id, side: { sideNumber } }, data: { homeAway } });
    }

    const slot = (await reader().findUpcomingStarts(WINDOW)).find((each) => each.seasonSlotId === event.seasonSlotId);

    expect(slot?.games.map((game) => [game.id, game.isNeutralSite, game.sides.map((side) => side.sideNumber)])).toEqual([[hosted.id, false, [2, 1]], [neutral.id, true, [1, 2]]]);
  });

  it('[in-window] reads a slot under way since before the window for its Games kicking off in it, and leaves out one under way with none in it', async () => {
    const sportLeagueId = await syncedLeague();
    const week = await eventStarting(sportLeagueId, at(-3 * 24 * HOUR));
    await dateSyncedSlot(getPrisma(), week.seasonSlotId, { startsAt: at(-3 * 24 * HOUR), endsAt: at(20 * HOUR) });
    await gameOf(week, at(-3 * 24 * HOUR), MatchStatus.COMPLETED);
    const sunday = await gameOf(week, at(2 * HOUR));
    const quiet = await eventStarting(sportLeagueId, at(-3 * 24 * HOUR));
    await dateSyncedSlot(getPrisma(), quiet.seasonSlotId, { startsAt: at(-3 * 24 * HOUR), endsAt: at(60 * HOUR) });
    await gameOf(quiet, at(60 * HOUR));

    const slots = (await reader().findUpcomingStarts(WINDOW)).filter((slot) => slot.sportLeague.id === sportLeagueId);

    expect(slots.map((slot) => [slot.seasonSlotId, slot.games.map((game) => game.id)])).toEqual([[week.seasonSlotId, [sunday.id]]]);
  });

  it('[in-window] leaves out a slot starting before or after the window, a test slot, and a slot of a league no provider syncs', async () => {
    const sportLeagueId = await syncedLeague();
    const offLeagueId = await syncedLeague({ active: false });
    await eventStarting(sportLeagueId, at(-13 * HOUR));
    await eventStarting(sportLeagueId, at(49 * HOUR));
    const testSlot = await eventStarting(sportLeagueId, at(HOUR));
    await getPrisma().sportLeagueSeasonCompetitionSlot.update({ where: { id: testSlot.seasonSlotId }, data: { isTestData: true, label: 'a test slot' } });
    await eventStarting(offLeagueId, at(HOUR));

    const slots = await reader().findUpcomingStarts(WINDOW);

    expect(slots.filter((slot) => [sportLeagueId, offLeagueId].includes(slot.sportLeague.id))).toEqual([]);
  });

  it('[finding-held] reads a slot holding an open START_TIME_MISSING at any age, undated last, and a Game holding GAME_KICKOFF_MISSING with its slot, each with its finding', async () => {
    const sportLeagueId = await syncedLeague();
    const undated = await eventStarting(sportLeagueId, null);
    const slotFinding = await openFinding(sportLeagueId, ProviderSyncFindingKind.START_TIME_MISSING, { seasonSlotId: undated.seasonSlotId });
    const old = await eventStarting(sportLeagueId, at(-5 * 24 * HOUR));
    const undatedGame = await gameOf(old, null);
    await mapGameAtProvider(getPrisma(), undatedGame, 'bdl-no-kickoff');
    const gameFinding = await openFinding(sportLeagueId, ProviderSyncFindingKind.GAME_KICKOFF_MISSING, { sportEventId: old.id, providerValue: 'bdl-no-kickoff' });
    // A resolved finding no longer holds its slot on the watch.
    const resolvedSlot = await eventStarting(sportLeagueId, null);
    await getPrisma().providerSyncFinding.update({
      where: { id: (await openFinding(sportLeagueId, ProviderSyncFindingKind.START_TIME_MISSING, { seasonSlotId: resolvedSlot.seasonSlotId })).id },
      data: { status: ProviderSyncFindingStatus.RESOLVED },
    });

    const slots = (await reader().findUpcomingStarts(WINDOW)).filter((slot) => slot.sportLeague.id === sportLeagueId);

    expect(slots.map((slot) => [slot.seasonSlotId, slot.openFindings, slot.games.map((game) => [game.id, game.openFindings])])).toEqual([
      [old.seasonSlotId, [], [[undatedGame.id, [{ id: gameFinding.id, kind: ProviderSyncFindingKind.GAME_KICKOFF_MISSING, status: ProviderSyncFindingStatus.OPEN }]]]],
      [undated.seasonSlotId, [{ id: slotFinding.id, kind: ProviderSyncFindingKind.START_TIME_MISSING, status: ProviderSyncFindingStatus.OPEN }], []],
    ]);
  });
});

describe('GET /api/v1/ingestion/upcoming-starts: kickoffs a root admin entered (#3066, #3281)', () => {
  it('names the standing kickoff override of a Game a root admin entered, offering a newer entry, and none for a Game whose override closed, whose only override is of another fact, or that has none', async () => {
    const now = new Date();
    const sportLeagueId = await syncedLeague();
    const event = await eventStarting(sportLeagueId, at(2 * HOUR, now));
    const prisma = getPrisma();
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    // A root admin enters and releases the kickoff through the write routes (#3697).
    const overrides = eachCallAsWriteRoute(integrationAdapters().adminOverrides, ['open', 'closeByAdmin']);
    const gameWith = async () => (await gameOf(event, at(2 * HOUR, now))).id;
    const enter = (gameId: string) => overrides.open({ subject: { fact: AdminOverrideFact.GAME_KICKOFF, subjectId: gameId }, kind: AdminOverrideKind.FILL, enteredByUserId: rootAdmin.user.id, enteredAt: now, note: 'The league published it.' });
    const [entered, closed, plain] = [await gameWith(), await gameWith(), await gameWith()];
    const standing = await enter(entered);
    await overrides.closeByAdmin((await enter(closed)).id, { reason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedByUserId: rootAdmin.user.id, closedAt: now, closedValue: null });

    const body = UpcomingStartsResponseSchema.parse((await get('/api/v1/ingestion/upcoming-starts', rootAdmin)).json());

    const games = body.slots.filter((slot) => slot.sportLeague.id === sportLeagueId).flatMap((slot) => slot.games);
    expect(Object.fromEntries(games.map((game) => [game.id, [game.kickoffOverrideId, game.actions.includes(StartWatchAction.ENTER_KICKOFF)]]))).toEqual({
      [entered]: [standing.id, true], [closed]: [null, false], [plain]: [null, false],
    });
    expect(await prisma.adminOverride.count({ where: { sportEventRoundMatchGameId: { in: [entered, closed, plain] } } })).toBe(2);
  });
});

describe('GET /api/v1/ingestion/upcoming-starts (#3065)', () => {
  it('answers a root admin with each row judged: a Game whose kickoff passed an hour ago with the feed still scheduled is NOT_LIVE_AFTER_START and offers a scores sync', async () => {
    const now = new Date();
    const sportLeagueId = await syncedLeague();
    const event = await eventStarting(sportLeagueId, at(-HOUR, now));
    const game = await gameOf(event, at(-HOUR, now));
    // Its lock, worked out as the job works it out, passed five minutes before the kickoff, so no lock move is offered.
    await refreshEventLocks([event.id], now);
    const rootAdmin = await createTestUser({ isRootAdmin: true });

    const response = await get('/api/v1/ingestion/upcoming-starts', rootAdmin);

    expect(response.statusCode).toBe(200);
    const body = UpcomingStartsResponseSchema.parse(response.json());
    const slot = body.slots.find((row) => row.seasonSlotId === event.seasonSlotId);
    expect(slot?.watchState).toBe(StartWatchState.NOT_LIVE_AFTER_START);
    expect(slot?.games[0]?.lockSource).toBe(LockSource.START_TIME);
    expect(slot?.games).toEqual([expect.objectContaining({
      id: game.id,
      watchState: StartWatchState.NOT_LIVE_AFTER_START,
      actions: [StartWatchAction.SYNC_SCORES, StartWatchAction.OPEN_EVENT],
      minutesToStart: expect.any(Number),
    })]);
    expect(slot?.games[0]?.minutesToStart).toBeLessThanOrEqual(-60);
  });

  it('answers a Game whose kickoff the feed sent as a day with no time as START_MISSING with that precision (#3068), never NOT_LIVE_AFTER_START once the day began', async () => {
    const now = new Date();
    const sportLeagueId = await syncedLeague();
    const event = await eventStarting(sportLeagueId, at(-HOUR, now));
    const game = await gameOf(event, at(-HOUR, now), MatchStatus.SCHEDULED, StartPrecision.DATE);
    const rootAdmin = await createTestUser({ isRootAdmin: true });

    const response = await get('/api/v1/ingestion/upcoming-starts', rootAdmin);

    expect(response.statusCode).toBe(200);
    const body = UpcomingStartsResponseSchema.parse(response.json());
    const slot = body.slots.find((row) => row.seasonSlotId === event.seasonSlotId);
    expect(slot?.games).toEqual([expect.objectContaining({ id: game.id, kickoffPrecision: StartPrecision.DATE, watchState: StartWatchState.START_MISSING })]);
  });

  it('lists a slot starting in 5 days only when the next 7 days are asked for, and refuses a horizon it does not know with 400', async () => {
    const now = new Date();
    const sportLeagueId = await syncedLeague();
    const event = await eventStarting(sportLeagueId, at(5 * 24 * HOUR, now));
    const rootAdmin = await createTestUser({ isRootAdmin: true });

    const twoDays = UpcomingStartsResponseSchema.parse((await get('/api/v1/ingestion/upcoming-starts', rootAdmin)).json());
    const sevenDays = UpcomingStartsResponseSchema.parse((await get(`/api/v1/ingestion/upcoming-starts?horizon=${StartWatchHorizon.NEXT_7_DAYS}`, rootAdmin)).json());
    const unknown = await get('/api/v1/ingestion/upcoming-starts?horizon=NEXT_30_DAYS', rootAdmin);

    expect(twoDays.horizon).toBe(StartWatchHorizon.NEXT_2_DAYS);
    expect(twoDays.slots.map((slot) => slot.seasonSlotId)).not.toContain(event.seasonSlotId);
    expect(sevenDays.horizon).toBe(StartWatchHorizon.NEXT_7_DAYS);
    expect(sevenDays.slots.map((slot) => slot.seasonSlotId)).toContain(event.seasonSlotId);
    expect(unknown.statusCode).toBe(400);
  });

  it('refuses a member who is not a root admin with 403', async () => {
    const member = await createTestUser();

    expect((await get('/api/v1/ingestion/upcoming-starts', member)).statusCode).toBe(403);
  });

  it('costs the same statements for 2 slots, each with a Game and an open finding, as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/ingestion/upcoming-starts/',
      seed: async (rows) => {
        const now = new Date();
        const sportLeagueId = await syncedLeague();
        for (let index = 0; index < rows; index += 1) {
          const event = await eventStarting(sportLeagueId, at((index + 1) * HOUR, now));
          const game = await gameOf(event, at((index + 1) * HOUR, now));
          await mapGameAtProvider(getPrisma(), game, `bdl-scale-${randomUUID()}`);
          await openFinding(sportLeagueId, ProviderSyncFindingKind.SLOT_GAMES_NOT_PLACED_AT_START, { seasonSlotId: event.seasonSlotId });
        }
        return { sportLeagueId, rootAdmin: await createTestUser({ isRootAdmin: true }) };
      },
      call: async ({ sportLeagueId, rootAdmin }) => ({ sportLeagueId, response: await get('/api/v1/ingestion/upcoming-starts/', rootAdmin) }),
      rowsShown: ({ sportLeagueId, response }) => {
        const rows = UpcomingStartsResponseSchema.parse(response.json()).slots.filter((slot) => slot.sportLeague.id === sportLeagueId);
        for (const row of rows) expect(row.openFindings).toHaveLength(1);
        return rows.length;
      },
    });
  });
});

/** A start finding as the offer asks after its Game, from its row. */
function subjectOf(finding: { id: string; kind: ProviderSyncFindingKind; sportLeagueId: string; sportEventId: string | null; seasonSlotId: string | null; providerValue: string | null }) {
  return { id: finding.id, kind: finding.kind, sportLeagueId: finding.sportLeagueId, sportEventId: finding.sportEventId, seasonSlotId: finding.seasonSlotId, providerValue: finding.providerValue };
}

describe('UpcomingStartsReader.findStartFindingGames: the Games a start finding\'s kickoff entry may fill (#3497)', () => {
  it('[game-finding] answers a missing kickoff with the Game its provider id names on its event, and none when no Game holds that id', async () => {
    const sportLeagueId = await syncedLeague();
    const event = await eventStarting(sportLeagueId, at(2 * HOUR));
    const game = await gameOf(event, at(HOUR), MatchStatus.SCHEDULED, StartPrecision.DATE);
    await mapGameAtProvider(getPrisma(), game, 'bdl-day-only');
    await gameOf(event, at(HOUR));
    const named = await openFinding(sportLeagueId, ProviderSyncFindingKind.GAME_KICKOFF_MISSING, { sportEventId: event.id, providerValue: 'bdl-day-only' });
    const gone = await openFinding(sportLeagueId, ProviderSyncFindingKind.GAME_KICKOFF_MISSING, { sportEventId: event.id, providerValue: 'bdl-gone' });

    const games = await reader().findStartFindingGames([subjectOf(named), subjectOf(gone)]);

    expect([games.get(named.id)?.map((each) => [each.id, each.kickoffPrecision, each.status]), games.get(gone.id)]).toEqual([[[game.id, StartPrecision.DATE, MatchStatus.SCHEDULED]], []]);
  });

  it('[slot-finding] answers a slot\'s missing start with every Game placed in it, and none for a slot no Game is placed in', async () => {
    const sportLeagueId = await syncedLeague();
    const event = await eventStarting(sportLeagueId, at(2 * HOUR));
    const [first, second] = [await gameOf(event, null), await gameOf(event, at(3 * HOUR))];
    const empty = await eventStarting(sportLeagueId, at(4 * HOUR));
    const placed = await openFinding(sportLeagueId, ProviderSyncFindingKind.START_TIME_MISSING, { seasonSlotId: event.seasonSlotId });
    const none = await openFinding(sportLeagueId, ProviderSyncFindingKind.START_TIME_MISSING, { seasonSlotId: empty.seasonSlotId });

    const games = await reader().findStartFindingGames([subjectOf(placed), subjectOf(none)]);

    expect([games.get(placed.id)?.map((each) => each.id).sort(), games.get(none.id)]).toEqual([[first.id, second.id].sort(), []]);
  });

  it('[other-kind] answers no finding of another kind, reading nothing for a page with no start finding', async () => {
    const sportLeagueId = await syncedLeague();
    const event = await eventStarting(sportLeagueId, at(2 * HOUR));
    await gameOf(event, null);
    const other = await openFinding(sportLeagueId, ProviderSyncFindingKind.SLOT_GAMES_NOT_PLACED_AT_START, { seasonSlotId: event.seasonSlotId });

    expect(await reader().findStartFindingGames([subjectOf(other)])).toEqual(new Map());
  });
});

describe('GET /api/v1/ingestion/sync-findings: a start finding offers its kickoff entry (#3497)', () => {
  it('offers Enter kickoff on a missing kickoff\'s scheduled Game and on a slot\'s earliest placed Game, naming each Game, and not on a Game under way nor a slot with no Game', async () => {
    const now = new Date();
    const sportLeagueId = await syncedLeague();
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const event = await eventStarting(sportLeagueId, at(2 * HOUR, now));
    const dayOnly = await gameOf(event, at(2 * HOUR, now), MatchStatus.SCHEDULED, StartPrecision.DATE);
    await mapGameAtProvider(getPrisma(), dayOnly, 'bdl-fillable');
    const live = await gameOf(event, null, MatchStatus.IN_PROGRESS);
    await mapGameAtProvider(getPrisma(), live, 'bdl-live');
    const undated = await eventStarting(sportLeagueId, null);
    const slotGame = await gameOf(undated, null);
    const empty = await eventStarting(sportLeagueId, null);
    const fillable = await openFinding(sportLeagueId, ProviderSyncFindingKind.GAME_KICKOFF_MISSING, { sportEventId: event.id, providerValue: 'bdl-fillable' });
    const underWay = await openFinding(sportLeagueId, ProviderSyncFindingKind.GAME_KICKOFF_MISSING, { sportEventId: event.id, providerValue: 'bdl-live' });
    const slot = await openFinding(sportLeagueId, ProviderSyncFindingKind.START_TIME_MISSING, { seasonSlotId: undated.seasonSlotId });
    const noGame = await openFinding(sportLeagueId, ProviderSyncFindingKind.START_TIME_MISSING, { seasonSlotId: empty.seasonSlotId });

    const findings = syncFindingsIn(zFindingsListResponse.parse((await get('/api/v1/ingestion/findings', rootAdmin)).json()));

    const offered = Object.fromEntries(findings.filter((finding) => finding.sportLeague.id === sportLeagueId)
      .map((finding) => [finding.id, [finding.actions.includes(ProviderSyncFindingAction.ENTER_KICKOFF), finding.kickoffGame?.id ?? null]]));
    expect(offered).toEqual({ [fillable.id]: [true, dayOnly.id], [underWay.id]: [false, null], [slot.id]: [true, slotGame.id], [noGame.id]: [false, null] });
    expect(findings.find((finding) => finding.id === fillable.id)?.kickoffGame).toEqual({
      id: dayOnly.id, sportEventId: event.id, kickoff: at(2 * HOUR, now).toISOString(), kickoffPrecision: StartPrecision.DATE, kickoffOverrideId: null,
    });
  });

  it('costs the same statements for 2 start findings, each naming a fillable Game, as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/ingestion/findings/',
      seed: async (rows) => {
        const now = new Date();
        const sportLeagueId = await syncedLeague();
        for (let index = 0; index < rows; index += 1) {
          const event = await eventStarting(sportLeagueId, at((index + 1) * HOUR, now));
          const game = await gameOf(event, null);
          const externalId = `bdl-scale-${randomUUID()}`;
          await mapGameAtProvider(getPrisma(), game, externalId);
          await openFinding(sportLeagueId, ProviderSyncFindingKind.GAME_KICKOFF_MISSING, { sportEventId: event.id, providerValue: externalId });
          await openFinding(sportLeagueId, ProviderSyncFindingKind.START_TIME_MISSING, { seasonSlotId: event.seasonSlotId });
        }
        return { sportLeagueId, rootAdmin: await createTestUser({ isRootAdmin: true }) };
      },
      call: async ({ sportLeagueId, rootAdmin }) => ({ sportLeagueId, response: await get('/api/v1/ingestion/findings/', rootAdmin) }),
      rowsShown: ({ sportLeagueId, response }) => syncFindingsIn(zFindingsListResponse.parse(response.json()))
        .filter((finding) => finding.sportLeague.id === sportLeagueId && finding.kickoffGame !== null).length / 2,
    });
  });
});
