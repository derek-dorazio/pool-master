import { getEventPage, getEventPageAtSportAddress, listEventPages, listSportLeagues, type Client } from '@poolmaster/contract/sdk';
import { ContestType, EventPageOfferState, Sport } from '@poolmaster/shared/domain';
import { EventPageListResponseSchema, EventPageResponseSchema } from '@poolmaster/shared/dto';
import { buildRegisteredUser, promoteToRootAdmin, createTestEvent } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma, getSdkClient } from './setup';
import { putEventInSlot } from '../support/event-edition';
import { createMatchRow } from '../support/match-rows';
import { expectDefined } from '../support/expect-defined';
import { createEventRounds, rescheduleEventRounds } from '../support/slotted-events';

// The public event pages end to end over HTTP (#1007): a visitor with no session reads
// Championship Weekend once the NFL Playoffs fill its offer's slot, its squares offer the primary
// one that dates the page, finds the page in the list and the upcoming list, and gets a 404 for an
// address no page has. Other suites create NFL events of their own, so the slot the page
// shows is not asserted here; which slot an offer shows is the event page service's unit tests'.

const YEAR = 2099;

/** The NFL Playoffs edition this run created. */
const createdEventIds: string[] = [];

afterAll(async () => {
  await cleanupFunctionalData();
  if (createdEventIds.length > 0) {
    const db = getFunctionalPrisma();
    const where = { sportEventId: { in: createdEventIds } };
    await db.sportEventRoundMatch.deleteMany({ where });
    await db.sportEventRound.deleteMany({ where });
    await db.sportEventSlotTier.deleteMany({ where: { slot: where } });
    await db.sportEvent.deleteMany({ where: { id: { in: createdEventIds } } });
    await db.sportLeagueSeasonCompetitionSlot.deleteMany({ where: { label: { in: createdEventIds.map((id) => `event ${id}`) } } });
  }
  await disconnectFunctionalPrisma();
});

async function readPage(client: Client) {
  const response = await getEventPage({ throwOnError: false, client, path: { sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend' } });
  expect(response.response?.status).toBe(200);
  return EventPageResponseSchema.parse(response.data);
}

describe('SDK Functional: event pages (#1007)', () => {
  it('shows a visitor Championship Weekend with NFL Squares as its primary offer once the playoffs have an edition with a game to come, and keeps it when the list is filtered to squares', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Event Page Editor' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    const nflId = expectDefined(expectDefined((await listSportLeagues({ client: a, query: { sport: Sport.FOOTBALL } })).data).sportLeagues
      .find((league) => league.name === 'NFL')).id;
    const created = await createTestEvent({
      client: a,
      body: { sportLeagueId: nflId, championshipYear: YEAR, name: 'NFL Playoffs', startDate: `${YEAR}-01-10T18:00:00.000Z`, endDate: `${YEAR}-02-09T12:00:00.000Z`, rounds: 4, autoLifecycleEnabled: false },
    });
    expect(created.response?.status).toBe(201);
    const eventId = expectDefined(created.data).event.id;
    createdEventIds.push(eventId);
    // The page shows the next slot of its definition (#2010, #2050); until the sync gives events their
    // slots (slice 8), the test puts the playoffs in the offer's.
    const offered = await getFunctionalPrisma().eventPage.findFirstOrThrow({
      where: { urlSegment: 'championship-weekend' },
      select: { sportLeagueCompetitionSlotId: true },
    });
    await putEventInSlot(getFunctionalPrisma(), eventId, offered.sportLeagueCompetitionSlotId);
    // A squares offer opens on a game still to kick off, until the sync gives the playoffs theirs.
    const db = getFunctionalPrisma();
    const round = await db.sportEventRound.findFirst({ where: { sportEventId: eventId }, orderBy: { roundNumber: 'desc' } }) ?? await (async () => {
      // An event with no round yet is given the one it is created with, then a root admin moves it to the game's day.
      await createEventRounds(db, eventId, 1);
      await rescheduleEventRounds(db, eventId, [new Date(`${YEAR}-01-24T20:00:00.000Z`)]);
      return db.sportEventRound.findFirstOrThrow({ where: { sportEventId: eventId } });
    })();
    // With its Game 1, which a squares contest is played on (#2050).
    await createMatchRow(db, { sportEventId: eventId, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber: 1, teams: [null, null], isNeutralSite: false, scheduledDate: new Date(`${YEAR}-01-24T20:00:00.000Z`) });
    const visitor = getSdkClient();

    // --- The page: its squares offer is the primary -------------------------------------------
    const { eventPage: page, nextUp } = await readPage(visitor);
    const primary = expectDefined(page.offers.find((offer) => offer.isPrimary));
    expect([page.sportLeagueName, primary.template.templateKey]).toEqual(['NFL', 'nfl-squares']);
    expect([EventPageOfferState.NOT_YET, EventPageOfferState.OPEN]).toContain(primary.state);
    expect(page.offers.filter((offer) => offer.isPrimary)).toHaveLength(1);

    // --- The list: the same page, among only pages with a primary edition coming, soonest first (#1202)
    const upcoming = EventPageListResponseSchema.parse((await listEventPages({ client: visitor, query: { sport: Sport.FOOTBALL } })).data);
    expect(upcoming.eventPages.find((listed) => listed.urlSegment === 'championship-weekend')?.offers.find((offer) => offer.isPrimary)?.template.templateKey)
      .toBe('nfl-squares');
    const starts = upcoming.eventPages.map((listed) => expectDefined(listed.offers.find((offer) => offer.isPrimary)).nextSlot.startDate);
    expect(starts).toEqual([...starts].sort((left, right) => (left ?? '\uffff').localeCompare(right ?? '\uffff')));

    // --- Next up (#3140): the soonest other football page whose slot starts after this one's (any
    // other, while this page's slot has no date), or none
    const pageStart = primary.nextSlot.startDate;
    const after = upcoming.eventPages.find((listed) => {
      const start = expectDefined(listed.offers.find((offer) => offer.isPrimary)).nextSlot.startDate;
      return listed.id !== page.id && (pageStart === null || (start !== null && start > pageStart));
    });
    expect(nextUp?.id ?? null).toBe(after?.id ?? null);

    // --- Filtered by contest type: only that type's offers, each with its cutoff and no composite (#2507)
    const squares = EventPageListResponseSchema.parse((await listEventPages({ client: visitor, query: { sport: Sport.FOOTBALL, contestType: ContestType.SQUARES } })).data);
    const filtered = expectDefined(squares.eventPages.find((listed) => listed.urlSegment === 'championship-weekend'));
    expect(squares.eventPages.every((listed) => listed.offers.length > 0 && listed.offers.every((offer) => offer.template.contestType === ContestType.SQUARES))).toBe(true);
    // A squares offer always names its next game's lock (#3079): with none left it is not offered.
    expect(filtered.offers.map((offer) => [offer.scoringProfile, offer.closesAt !== null && !Number.isNaN(Date.parse(offer.closesAt))])).toEqual(filtered.offers.map(() => [null, true]));
  });

  it('answers 404 EVENT_PAGE_NOT_FOUND at the sport\'s old long address, now that football\'s pages live under /play/football', async () => {
    const response = await getEventPageAtSportAddress({ throwOnError: false, client: getSdkClient(), path: { sportUrlSegment: 'american-football', urlSegment: 'championship-weekend' } });

    expect(response.response?.status).toBe(404);
    expect(response.error?.error.code).toBe('EVENT_PAGE_NOT_FOUND');
  });

  it('answers 404 EVENT_PAGE_NOT_FOUND for an address no page has', async () => {
    const response = await getEventPage({ throwOnError: false, client: getSdkClient(), path: { sportUrlSegment: 'basketball', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend' } });

    expect(response.response?.status).toBe(404);
    expect(response.error?.error.code).toBe('EVENT_PAGE_NOT_FOUND');
  });

  it('answers 404 EVENT_PAGE_NOT_FOUND at an address naming another league than the page\'s', async () => {
    const response = await getEventPage({ throwOnError: false, client: getSdkClient(), path: { sportUrlSegment: 'football', sportLeagueUrlSegment: 'ncaaf', urlSegment: 'championship-weekend' } });

    expect(response.response?.status).toBe(404);
    expect(response.error?.error.code).toBe('EVENT_PAGE_NOT_FOUND');
  });

  it('answers 400 FST_ERR_VALIDATION, not a page or a 404, for an address whose page segment no page could have (upper case and a dot)', async () => {
    const response = await getEventPage({ throwOnError: false, client: getSdkClient(), path: { sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'Championship.Weekend' } });

    expect(response.response?.status).toBe(400);
    expect(response.error?.error.code).toBe('FST_ERR_VALIDATION');
  });

  it('answers 400 FST_ERR_VALIDATION at the address from before the league was in it when its sport segment no page could have', async () => {
    const response = await getEventPageAtSportAddress({ throwOnError: false, client: getSdkClient(), path: { sportUrlSegment: 'Foot_Ball', urlSegment: 'championship-weekend' } });

    expect(response.response?.status).toBe(400);
    expect(response.error?.error.code).toBe('FST_ERR_VALIDATION');
  });

  it('answers the page at its address from before the league was in it, with its own path to move to', async () => {
    const response = await getEventPageAtSportAddress({ throwOnError: false, client: getSdkClient(), path: { sportUrlSegment: 'football', urlSegment: 'championship-weekend' } });

    expect(response.response?.status).toBe(200);
    expect(EventPageResponseSchema.parse(response.data).eventPage.path).toBe('/play/football/nfl/championship-weekend');
  });
});
