/**
 * #4017 — every root admin route that changes an event, a Season slot, a Season or a result refuses
 * it once the championship year has begun to close: 409 CHAMPIONSHIP_YEAR_CLOSED, through the app's
 * own routes against Postgres, with no table changed. The routes are the ones the API's own
 * description says it of, so a route added with the refusal must be added here too.
 */
import { randomUUID } from 'node:crypto';
import { AdminOverrideSubject, ProviderCode, Sport, SportEventParticipantStatus, SportEventStatus } from '@poolmaster/shared/domain';
import type { SportLeagueSeasonDto } from '@poolmaster/shared/dto';
import { beginClosingYearOf } from '../../support/championship-years';
import { RUN_SEASON_YEAR, freshEventEdition, linkedProviderEvent, withCurrentSeason } from '../../support/event-edition';
import { expectDefined } from '../../support/expect-defined';
import { syncLeagueTo } from '../../support/league-sync';
import { createSlottedEvent } from '../../support/slotted-events';
import { testSlotId, testSlotIdIn } from '../../support/test-slots';
import { cleanupTestData, createTestUser, drainBackgroundJobs, getApp, getPrisma, setupIntegrationTests, teardownIntegrationTests, withoutJsonBodyHeaders, type TestUserResult } from '../helpers';
import { DAY, seedEventWithField, seedFootballWeek, seedTiers } from '../list-route-seeds';
import { routeLabel, routeTable, type Route } from '../route-table-requests';
import { tableSnapshots } from '../table-snapshots';

/** The refusal's words in the API description of each route that has it (`YEAR_CLOSED_REFUSAL`). */
const REFUSED_ROUTES = routeTable().filter(({ operation }) => (operation.description ?? '').includes('CHAMPIONSHIP_YEAR_CLOSED once'));

const NO_ROW = '00000000-0000-4000-8000-000000000000';

/** A horse race with one runner on its field: the event a race's result is entered on. */
async function seedRace() {
  const prisma = getPrisma();
  const edition = await freshEventEdition(prisma, { sport: Sport.HORSE_RACING });
  const event = await createSlottedEvent(prisma, { ...edition, name: `Closed Year Stakes ${randomUUID().slice(0, 8)}`, rounds: 1, slots: [{ startsAt: new Date(Date.now() - DAY), endsAt: new Date() }] });
  const runner = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: edition.sportLeagueId, name: `Runner ${event.id}`, participantType: 'INDIVIDUAL' }, select: { id: true } });
  const { id: sportEventParticipantId } = await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: runner.id }, select: { id: true } });
  return { id: event.id, sportEventParticipantId };
}

/** The events and slots the routes act on, all in one championship year, with a root admin. */
async function seedWorld() {
  const prisma = getPrisma();
  const admin = await createTestUser({ displayName: 'Closed Year Admin', isRootAdmin: true });
  const week = await seedFootballWeek({ games: 2, startDate: new Date(Date.now() + 3 * DAY), status: SportEventStatus.SCHEDULED });
  const golf = await seedEventWithField(4, { status: SportEventStatus.DRAFT, ownSportLeague: true });
  await seedTiers(golf.event.id, golf.field, 2);
  const slotOf = async (sportEventId: string) => (await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId }, select: { sportLeagueSeasonCompetitionSlotId: true } })).sportLeagueSeasonCompetitionSlotId;
  const eventOf = (sportEventId: string) => prisma.sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { sportLeagueSeasonId: true, sportLeagueSeason: { select: { sportLeagueId: true } } } });
  const { sportLeagueSeasonId, sportLeagueSeason: { sportLeagueId } } = await eventOf(week.event.id);
  const game = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId: week.event.id }, orderBy: { id: 'asc' }, select: { id: true } });
  const fieldRow = await prisma.sportEventParticipant.findFirstOrThrow({ where: { sportEventId: week.event.id }, select: { id: true, participantId: true } });
  const golfer = expectDefined(golf.field[0]);
  // The golf events' league syncs the linked one, which has its rounds; its Season holds a test slot and a real one that no event plays.
  const golfLeagueId = (await eventOf(golf.event.id)).sportLeagueSeason.sportLeagueId;
  await syncLeagueTo(prisma, golfLeagueId, 'pga');
  const linked = await linkedProviderEvent(prisma, { sportLeagueId: golfLeagueId, providerCode: ProviderCode.BALLDONTLIE, externalId: `closed-${randomUUID().slice(0, 8)}`, name: 'Closed Year Open', startDate: new Date(Date.now() - DAY) });
  const golfSeasonId = await withCurrentSeason(prisma, golfLeagueId);
  const inFourDays = new Date(Date.now() + 4 * DAY);
  const { sportLeagueCompetitionSlotId } = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: await slotOf(golf.event.id) }, select: { sportLeagueCompetitionSlotId: true } });
  return {
    admin,
    linked: { id: linked.id },
    race: await seedRace(),
    testSlot: { id: NO_ROW, seasonSlotId: await testSlotId(prisma, golfLeagueId, inFourDays), sportLeagueId: golfLeagueId },
    emptySlot: { id: NO_ROW, seasonSlotId: await testSlotIdIn(prisma, golfLeagueId, golfSeasonId, inFourDays, null, false), sportLeagueId: golfLeagueId, sportLeagueSeasonId: golfSeasonId },
    week: { id: week.event.id, seasonSlotId: await slotOf(week.event.id), gameId: game.id, sportEventParticipantId: fieldRow.id, participantId: fieldRow.participantId, sportLeagueId, sportLeagueSeasonId },
    golf: { id: golf.event.id, seasonSlotId: await slotOf(golf.event.id), sportEventParticipantId: golfer.id, participantId: golfer.participantId, sportLeagueId: golfLeagueId, slotDefinitionId: sportLeagueCompetitionSlotId },
  };
}

type World = Awaited<ReturnType<typeof seedWorld>> & { overrideId: string };

const NOTE = 'The league confirmed it.';
const LATER = () => new Date(Date.now() + 4 * DAY).toISOString();

/** Which of the world's events or slots a request is on: the football week unless it says. */
type On = 'golf' | 'linked' | 'race' | 'testSlot' | 'emptySlot';
interface RouteRequest { on?: On; ids?: Record<string, string | number>; query?: string; body?: object }

/** Each route's own path ids and body, valid but for the year, so only the year can refuse it. */
const REQUESTS: Readonly<Partial<Record<string, (world: World) => RouteRequest>>> = {
  updateEvent: () => ({ body: { name: 'Renamed too late', note: NOTE } }),
  deleteEvent: () => ({ on: 'golf' }),
  releaseEvent: () => ({ on: 'golf' }),
  updateEventRounds: () => ({ on: 'golf', body: { rounds: [{ roundNumber: 1, scheduledDate: LATER() }] } }),
  updateEventParticipants: ({ golf }) => ({ on: 'golf', body: { participants: [{ sportEventParticipantId: golf.sportEventParticipantId, ranking: 3 }], note: NOTE } }),
  refreshEventParticipants: () => ({ on: 'linked' }),
  setEventParticipantStatus: () => ({ on: 'golf', body: { toStatus: SportEventParticipantStatus.WITHDRAWN, note: NOTE } }),
  enterEventParticipantPlace: () => ({ on: 'golf', body: { position: 1, tied: false, note: NOTE } }),
  removeEventParticipant: () => ({ on: 'golf' }),
  replaceEventSlotTiers: () => ({ on: 'golf', body: { tierCount: 1, tierSize: 10, lastTier: 'ALL_REMAINING' } }),
  autoAssignEventSlotTiers: () => ({ on: 'golf' }),
  replaceEventSlotTierAssignments: ({ golf }) => ({ on: 'golf', body: { assignments: [{ sportEventParticipantId: golf.sportEventParticipantId, tierKey: 'T2', tierOrderIndex: 1 }], note: NOTE } }),
  autoAssignEventSlotPrices: () => ({ on: 'golf' }),
  updateEventParticipantGolfRoundScore: () => ({ on: 'golf', ids: { roundNumber: 1 }, body: { strokes: 70, scoreToPar: -2, status: 'FINISHED', note: NOTE } }),
  enterEventRaceResult: () => ({ on: 'race', ids: { roundNumber: 1 }, body: { status: 'FINISHED', position: 1, note: NOTE } }),
  enterEventGamePlayerStats: () => ({ body: { stats: [{ stat: 'PASSING_TOUCHDOWNS', value: 2 }], note: NOTE } }),
  chooseEventSlotTiebreakerGame: ({ week }) => ({ body: { gameId: week.gameId } }),
  setSeasonSlotBracketSeats: () => ({ body: { seedGroupNames: [{ seedGroupId: NO_ROW, name: 'East' }] } }),
  setSeasonSlotPlayInLinks: () => ({ body: { links: [] } }),
  loadSeasonSlotProviderSeeds: () => ({}),
  setSeasonSlotGames: () => ({ body: { gameIds: [] } }),
  setSeasonSlotWindow: () => ({ body: { startsAt: LATER(), endsAt: new Date(Date.now() + 5 * DAY).toISOString(), status: 'CONFIRMED' } }),
  previewSeasonSlotStart: () => ({ query: `?startsAt=${encodeURIComponent(LATER())}` }),
  enterSeasonSlotStart: () => ({ body: { startsAt: LATER(), note: NOTE } }),
  previewWeekPoll: () => ({}),
  enterWeekPoll: ({ week }) => ({ body: { ranks: [{ participantId: week.participantId, rank: 1 }], note: NOTE } }),
  setEventSlotStatus: () => ({ body: { toStatus: 'IN_PROGRESS' } }),
  resettleEventSlot: () => ({ body: {} }),
  setMatchSpread: () => ({ ids: { roundNumber: 1, matchNumber: 1 }, body: { spread: -3.5 } }),
  saveGameSideLine: () => ({ ids: { sideNumber: 1 }, body: { final: { score: 21, shootoutScore: null }, note: NOTE } }),
  setSeasonSlotLock: () => ({ body: { locksAt: LATER() } }),
  clearSeasonSlotLock: () => ({}),
  setGameLock: () => ({ body: { locksAt: LATER() } }),
  clearGameLock: () => ({}),
  enterGameKickoff: () => ({ body: { kickoff: LATER(), note: NOTE } }),
  enterGameStatus: () => ({ body: { status: 'CANCELLED', note: NOTE } }),
  callOffEventRound: () => ({ on: 'linked', ids: { roundNumber: 1 }, body: { note: NOTE } }),
  createTestSlot: ({ golf }) => ({ on: 'golf', body: { slotDefinitionId: golf.slotDefinitionId, label: 'Too late', start: { at: LATER(), precision: 'DATE_TIME' } } }),
  deleteTestSlot: () => ({ on: 'testSlot' }),
  setSeasonSlotStatus: () => ({ on: 'emptySlot', body: { toStatus: 'IN_PROGRESS' } }),
  setSportLeagueSeasonScheduleState: () => ({ body: { scheduleState: 'COMPLETE', note: NOTE } }),
  submitEventSync: () => ({ on: 'linked', body: { kinds: ['SCORES'] } }),
  removeAdminOverride: ({ overrideId }) => ({ ids: { overrideId } }),
  removeAdminOverrideSubjectRow: ({ overrideId, golf }) => ({ ids: { subject: AdminOverrideSubject.EVENT, subjectId: golf.id }, body: { adminOverrideIds: [overrideId] } }),
  putBackAdminOverrideValue: ({ overrideId }) => ({ ids: { overrideId }, body: { note: NOTE } }),
};

function call(caller: TestUserResult, method: Route['method'], url: string, body?: object) {
  return getApp().inject({ method, url, headers: body === undefined ? withoutJsonBodyHeaders(caller.headers) : caller.headers, ...(body !== undefined && { payload: body }) });
}

/** The route's url with each path id taken from its request, then its event's. */
function urlOf(route: Route, world: World, { on = 'week', ids = {}, query = '' }: Omit<RouteRequest, 'on'> & { on?: On | 'week' }): string {
  const { id: eventId, ...rest } = world[on];
  const values: Record<string, string | number> = { eventId, ...rest, ...ids };
  return route.path.replace(/\{(\w+)\}/g, (_match, name: string) => String(expectDefined(values[name], `${routeLabel(route)}'s ${name}`))) + query;
}

interface FactOffer { refusal: string | null }
/**
 * What each read that offers a root admin one of these changes answers of it: `offered` picks the
 * part of the answer that says whether the change can be made. Asked while the year is open and
 * again once it has begun to close.
 */
const OFFERS: ReadonlyArray<{ change: string; url: (world: World) => string; offered: (body: never) => unknown; open: unknown; closed: unknown }> = [
  {
    change: 'an event\'s own name, venue and location', url: ({ golf }) => `/api/v1/events/${golf.id}`,
    offered: ({ event }: { event: { factEntries: Record<'name' | 'venue' | 'location', FactOffer> } }) => [event.factEntries.name.refusal, event.factEntries.venue.refusal, event.factEntries.location.refusal],
    open: [null, null, null], closed: ['CHAMPIONSHIP_YEAR_CLOSED', 'CHAMPIONSHIP_YEAR_CLOSED', 'CHAMPIONSHIP_YEAR_CLOSED'],
  },
  {
    change: 'every root admin change to the event, its round dates and automatic lifecycle among them', url: ({ golf }) => `/api/v1/events/${golf.id}`,
    offered: ({ event }: { event: { changeRefusal: string | null } }) => event.changeRefusal, open: null, closed: 'CHAMPIONSHIP_YEAR_CLOSED',
  },
  {
    change: 'a sync of the event', url: ({ linked }) => `/api/v1/events/${linked.id}`,
    offered: ({ event }: { event: { syncKinds: string[] } }) => event.syncKinds.length > 0, open: true, closed: false,
  },
  {
    change: 'a field row\'s status', url: ({ golf }) => `/api/v1/events/${golf.id}/participants/${golf.sportEventParticipantId}/admin-actions`,
    offered: ({ moves }: { moves: unknown[] }) => moves.length > 0, open: true, closed: false,
  },
  {
    change: 'a field row\'s ranking', url: ({ golf }) => `/api/v1/events/${golf.id}/participants/${golf.sportEventParticipantId}/admin-actions`,
    offered: ({ entries }: { entries: { ranking: FactOffer } }) => entries.ranking.refusal, open: null, closed: 'CHAMPIONSHIP_YEAR_CLOSED',
  },
  {
    change: 'a slot\'s status', url: ({ week }) => `/api/v1/events/${week.id}/slots/${week.seasonSlotId}/status-moves`,
    offered: ({ moves }: { moves: unknown[] }) => moves.length > 0, open: true, closed: false,
  },
  {
    change: 'a slot\'s status, as its event\'s own read lists the moves', url: ({ week }) => `/api/v1/events/${week.id}`,
    offered: ({ event }: { event: { slots: Array<{ allowedStatusMoves: string[] }> } }) => event.slots.map(({ allowedStatusMoves }) => allowedStatusMoves.length > 0), open: [true], closed: [false],
  },
  {
    change: 'a slot\'s status and its date window, as its Season\'s list of slots offers them', url: ({ week }) => `/api/v1/sport-leagues/${week.sportLeagueId}/seasons`,
    offered: ({ seasons }: { seasons: SportLeagueSeasonDto[] }) => seasons.flatMap(({ phases }) => phases.flatMap(({ competitions }) => competitions.flatMap(({ slots }) => slots)))
      .filter(({ event }) => event !== null).map(({ allowedStatusMoves, windowRefusal }) => [allowedStatusMoves.length > 0, windowRefusal === 'CHAMPIONSHIP_YEAR_CLOSED']),
    open: [[true, false]], closed: [[false, true]],
  },
  {
    change: 'a slot\'s own tiers', url: ({ golf }) => `/api/v1/events/${golf.id}/slots/${golf.seasonSlotId}/tiers/settings`,
    offered: ({ changeRefusal }: { changeRefusal: string | null }) => changeRefusal, open: null, closed: 'CHAMPIONSHIP_YEAR_CLOSED',
  },
  {
    change: 'a slot\'s tiers and prices', url: ({ golf }) => `/api/v1/events/${golf.id}`,
    offered: ({ event }: { event: { tiersLocked: boolean; tierSets: Array<{ tiersLocked: boolean }> } }) => [event.tiersLocked, ...event.tierSets.map(({ tiersLocked }) => tiersLocked)],
    open: [false, false], closed: [true, true],
  },
  {
    change: 'a slot\'s seats and its seed groups\' names', url: ({ week }) => `/api/v1/events/season-slots/${week.seasonSlotId}/bracket-seats`,
    // The week's event is released, so its seats are closed already: only the names were still open.
    offered: ({ slot }: { slot: { editable: boolean; namesEditable: boolean } }) => [slot.editable, slot.namesEditable], open: [false, true], closed: [false, false],
  },
  {
    change: 'the status of a slot no event plays', url: ({ emptySlot }) => `/api/v1/sport-leagues/${emptySlot.sportLeagueId}/seasons/${emptySlot.sportLeagueSeasonId}/slots/${emptySlot.seasonSlotId}/status-moves`,
    offered: ({ moves }: { moves: unknown[] }) => moves.length > 0, open: true, closed: false,
  },
  {
    change: 'a slot\'s lock', url: ({ week }) => `/api/v1/events/${week.id}/slots/${week.seasonSlotId}/lock`,
    offered: ({ adjustRefusal }: { adjustRefusal: string | null }) => adjustRefusal, open: null, closed: 'CHAMPIONSHIP_YEAR_CLOSED',
  },
  {
    change: 'a Game\'s lock', url: ({ week }) => `/api/v1/events/${week.id}/games/${week.gameId}/lock`,
    offered: ({ adjustRefusal }: { adjustRefusal: string | null }) => adjustRefusal, open: null, closed: 'CHAMPIONSHIP_YEAR_CLOSED',
  },
  {
    change: 'a slot\'s tiebreaker game', url: ({ week }) => `/api/v1/events/${week.id}/slots/tiebreakers`,
    offered: ({ slots }: { slots: Array<{ editable: boolean }> }) => slots.map((each) => each.editable), open: [true], closed: [false],
  },
  {
    change: 'a round called off', url: ({ linked }) => `/api/v1/events/${linked.id}/rounds/1/call-off`,
    offered: ({ refusal }: { refusal: string | null }) => refusal, open: null, closed: 'CHAMPIONSHIP_YEAR_CLOSED',
  },
];

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

describe('a championship year that has begun to close', () => {
  let world: World;
  let snapshot: () => Promise<Record<string, string>>;
  /** What each offer read answered while the year was open, by the change it offers. */
  const openOffers = new Map<string, unknown>();
  const offerOf = async ({ url, offered }: (typeof OFFERS)[number]) => {
    const response = await call(world.admin, 'GET', url(world));
    expect(response.statusCode).toBe(200);
    return offered(response.json<never>());
  };

  beforeAll(async () => {
    await cleanupTestData();
    const seeded = await seedWorld();
    // While the year is open the same admin's correction is taken: only the year refuses the ones below.
    const renamed = await call(seeded.admin, 'PATCH', `/api/v1/events/${seeded.golf.id}`, { name: 'Corrected in time', note: NOTE });
    expect(renamed.statusCode).toBe(200);
    const { id: overrideId } = await getPrisma().adminOverride.findFirstOrThrow({ where: { sportEventId: seeded.golf.id }, select: { id: true } });
    world = { ...seeded, overrideId };
    await drainBackgroundJobs();
    for (const offer of OFFERS) openOffers.set(offer.change, await offerOf(offer));
    await beginClosingYearOf(getPrisma(), world.week.id);
    for (const { id } of [world.golf, world.linked, world.race]) await beginClosingYearOf(getPrisma(), id);
    snapshot = await tableSnapshots(getPrisma());
  });

  it('is refused by every route this file has a request for, and by no route without one', () => {
    expect(new Set(REFUSED_ROUTES.map((route) => route.operationId))).toEqual(new Set(Object.keys(REQUESTS)));
    expect(REFUSED_ROUTES).toHaveLength(Object.keys(REQUESTS).length);
    expect(REFUSED_ROUTES.filter((route) => !route.documented.includes(409)).map(routeLabel)).toEqual([]);
  });

  it.each(REFUSED_ROUTES.map((route) => ({ name: routeLabel(route), route })))('refuses $name with 409 CHAMPIONSHIP_YEAR_CLOSED, writing nothing', async ({ route }) => {
    const request = expectDefined(REQUESTS[expectDefined(route.operationId)], `a request for ${routeLabel(route)}`)(world);
    const before = await snapshot();

    const response = await call(world.admin, route.method, urlOf(route, world, request), request.body);

    expect([response.statusCode, response.json<{ error?: { code?: string } }>().error?.code]).toEqual([409, 'CHAMPIONSHIP_YEAR_CLOSED']);
    expect(await snapshot()).toEqual(before);
  });

  it.each(OFFERS)('no longer offers $change, which the same read offered while the year was open', async (offer) => {
    expect({ open: openOffers.get(offer.change), closed: await offerOf(offer) }).toEqual({ open: offer.open, closed: offer.closed });
  });

  it('still takes a change to an event of the league\'s next Season, whose championship year is open', async () => {
    const next = await seedEventWithField(1, { startsInDays: 380, championshipYear: RUN_SEASON_YEAR + 1 });

    const renamed = await call(world.admin, 'PATCH', `/api/v1/events/${next.event.id}`, { name: 'Next Season Open', note: NOTE });

    expect(renamed.statusCode).toBe(200);
    await expect(getPrisma().sportEvent.findUniqueOrThrow({ where: { id: next.event.id }, select: { name: true } })).resolves.toEqual({ name: 'Next Season Open' });
  });
});
