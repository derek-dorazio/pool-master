import { getEventPage, getEventPageAtSportAddress, getEventPageScoringProfiles, listEventPages, listNextEventPages, type Client } from '@poolmaster/contract/sdk';
import { ContestType, EventPageOfferState, NEXT_EVENT_PAGES, PeriodUnit, Sport } from '@poolmaster/shared/domain';
import { EventPageListResponseSchema, EventPageResponseSchema, EventPageScoringProfilesResponseSchema } from '@poolmaster/shared/dto';
import { buildRegisteredUser, copyOfSeededTemplate, promoteToRootAdmin } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma, getSdkClient } from './setup';
import { expectDefined } from '../support/expect-defined';
import { unmappedSlotFor } from '../support/sync-slots';
import { deleteTestDataLeagues, headToHeadSeason, loadedEventId, testDataCalendar, testDataLeague, weekOfGames } from '../support/test-data-league';

// The public event pages end to end over HTTP (#1007): a visitor with no session reads a league's
// title game page once a loaded title game fills its offer's slot, its squares offer the primary
// one that dates the page, finds the page in the list and the upcoming list, and gets a 404 for an
// address no page has (the seeded NFL page's addresses). Which slot an offer shows is the event
// page service's unit tests'.

const RUN = `pages-${Date.now()}`;

/** The event pages this run added, as a migration adds a league's page. */
const createdPageIds: string[] = [];

afterAll(async () => {
  await cleanupFunctionalData();
  const db = getFunctionalPrisma();
  await db.eventPage.deleteMany({ where: { id: { in: createdPageIds } } });
  await deleteTestDataLeagues(db);
  await disconnectFunctionalPrisma();
});

async function readPage(client: Client, sportLeagueUrlSegment: string, urlSegment: string) {
  const response = await getEventPage({ throwOnError: false, client, path: { sportUrlSegment: 'football', sportLeagueUrlSegment, urlSegment } });
  expect(response.response?.status).toBe(200);
  return EventPageResponseSchema.parse(response.data);
}

describe('SDK Functional: event pages (#1007)', () => {
  it('shows a visitor a title game page with a copy of NFL Squares as its primary offer once the title slot has an edition with a game to come, and keeps it when the list is filtered to squares', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Event Page Editor' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    const db = getFunctionalPrisma();
    // A league of the test's own, its title game loaded as test data documents (#3290) on a slot
    // that takes squares, still to kick off.
    const league = await testDataLeague(db, { sport: Sport.FOOTBALL, name: `Page League ${RUN}` });
    const { key: slotKey, definitionId } = await unmappedSlotFor(db, { sportLeagueId: league.sportLeagueId, seasonIds: [league.seasonId], squaresEligible: true, periods: { unit: PeriodUnit.QUARTER, count: 4 } });
    const calendar = testDataCalendar();
    const title = weekOfGames({ externalId: 'title', name: `Title Game ${RUN}`, slotKey, teams: ['harbour', 'valley'], kickoffs: [calendar.at(0, 23)] });
    await headToHeadSeason(league, calendar, { teams: [{ externalId: 'harbour', name: `Harbour ${RUN}` }, { externalId: 'valley', name: `Valley ${RUN}` }], events: [title] }).load(a);
    const eventId = await loadedEventId(a, league, title.externalId);
    // The league's page on that slot, its primary offer a copy of the NFL's squares setup, as the migration that adds a league's page seeds it.
    const templateId = await copyOfSeededTemplate([eventId], 'nfl-squares');
    const urlSegment = `title-weekend-${RUN}`;
    const created = await db.eventPage.create({
      data: { urlSegment, displayOrder: 0, sportLeagueId: league.sportLeagueId, sportLeagueCompetitionSlotId: definitionId, offers: { create: [{ templateId, sortOrder: 1, isPrimary: true }] } },
      select: { id: true },
    });
    createdPageIds.push(created.id);
    const visitor = getSdkClient();

    // --- The page: its squares offer is the primary -------------------------------------------
    const { eventPage: page, nextUp } = await readPage(visitor, league.urlSegment, urlSegment);
    const primary = expectDefined(page.offers.find((offer) => offer.isPrimary));
    expect([page.sportLeagueName, primary.template.templateKey]).toEqual([`Page League ${RUN}`, 'nfl-squares']);
    expect(page.offers.filter((offer) => offer.isPrimary)).toHaveLength(1);
    // The page names the same offer by id, and an offer is open exactly when nothing refuses setting it up (#4566).
    expect(page.primaryOfferId).toBe(primary.id);
    expect(page.offers.every((offer) => (offer.state === EventPageOfferState.OPEN) === (offer.setUpRefusal === null))).toBe(true);

    // --- The list: the same page, among only pages with a primary edition coming, soonest first (#1202)
    const upcoming = EventPageListResponseSchema.parse((await listEventPages({ client: visitor, query: { sport: Sport.FOOTBALL } })).data);
    expect(upcoming.eventPages.find((listed) => listed.urlSegment === urlSegment)?.offers.find((offer) => offer.isPrimary)?.template.templateKey)
      .toBe('nfl-squares');
    // On every listed page the id and the mark name the same offer.
    expect(upcoming.eventPages.map((listed) => listed.primaryOfferId)).toEqual(upcoming.eventPages.map((listed) => listed.offers.find((offer) => offer.isPrimary)?.id ?? null));
    const starts = upcoming.eventPages.map((listed) => expectDefined(listed.offers.find((offer) => offer.isPrimary)).nextSlot.startDate);
    expect(starts).toEqual([...starts].sort((left, right) => (left ?? '\uffff').localeCompare(right ?? '\uffff')));

    // --- What a visitor of every sport is shown next: the first of every sport's list, no more (#4674)
    const next = EventPageListResponseSchema.parse((await listNextEventPages({ client: visitor })).data);
    const everySport = EventPageListResponseSchema.parse((await listEventPages({ client: visitor })).data);
    expect(next.eventPages.length).toBeGreaterThan(0);
    expect(next.eventPages).toEqual(everySport.eventPages.slice(0, NEXT_EVENT_PAGES));

    // --- Next up (#3140): the soonest other football page whose slot starts after this one's (any
    // other, while this page's slot has no date), or none
    const pageStart = primary.nextSlot.startDate;
    const after = upcoming.eventPages.find((listed) => {
      const start = expectDefined(listed.offers.find((offer) => offer.isPrimary)).nextSlot.startDate;
      return listed.id !== page.id && (pageStart === null || (start !== null && start > pageStart));
    });
    expect(nextUp?.id ?? null).toBe(after?.id ?? null);

    // --- Filtered by contest type: only that type's offers, each with its cutoff (#2507)
    const squares = EventPageListResponseSchema.parse((await listEventPages({ client: visitor, query: { sport: Sport.FOOTBALL, contestType: ContestType.SQUARES } })).data);
    const filtered = expectDefined(squares.eventPages.find((listed) => listed.urlSegment === urlSegment));
    expect(squares.eventPages.every((listed) => listed.offers.length > 0 && listed.offers.every((offer) => offer.template.contestType === ContestType.SQUARES))).toBe(true);
    // A squares offer always names its next game's lock (#3079): with none left it is not offered.
    // Asked on their own, squares' ways of scoring players are none.
    const scoring = EventPageScoringProfilesResponseSchema.parse((await getEventPageScoringProfiles({ client: visitor, query: { contestType: ContestType.SQUARES } })).data);
    expect(scoring.scoringProfiles).toEqual([]);
    expect(filtered.offers.every((offer) => offer.closesAt !== null && !Number.isNaN(Date.parse(offer.closesAt)))).toBe(true);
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

  // What a visitor types is an address, so one no page has is not found, never invalid (#4657).
  it.each([
    ['a letter in the wrong case', 'Championship-Weekend'],
    ['a dot and an underscore', 'championship.week_end'],
    ['a space, a quote and letters with accents', "championship week'énd"],
    ['a character the database refuses', 'championship\u0000weekend'],
    ['as many characters as the route takes', 'x'.repeat(100)],
  ])('answers 404 EVENT_PAGE_NOT_FOUND, not a 400 or a 500, for a typed address with %s, with and without its league in it', async (_shape, typed) => {
    const client = getSdkClient();
    const answers = await Promise.all([
      getEventPage({ throwOnError: false, client, path: { sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: typed } }),
      getEventPage({ throwOnError: false, client, path: { sportUrlSegment: 'football', sportLeagueUrlSegment: typed, urlSegment: 'championship-weekend' } }),
      getEventPage({ throwOnError: false, client, path: { sportUrlSegment: typed, sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend' } }),
      getEventPageAtSportAddress({ throwOnError: false, client, path: { sportUrlSegment: 'football', urlSegment: typed } }),
      getEventPageAtSportAddress({ throwOnError: false, client, path: { sportUrlSegment: typed, urlSegment: 'championship-weekend' } }),
    ]);

    expect(answers.map(({ response, error }) => [response?.status, error?.error.code])).toEqual(answers.map(() => [404, 'EVENT_PAGE_NOT_FOUND']));
  });

  it('answers 400 FST_ERR_VALIDATION when the scoring profiles are asked for with no contest type', async () => {
    const response = await getEventPageScoringProfiles({ throwOnError: false, client: getSdkClient(), query: {} as { contestType: ContestType } });

    expect(response.response?.status).toBe(400);
    expect(response.error?.error.code).toBe('FST_ERR_VALIDATION');
  });

  it('answers the page at its address from before the league was in it, with its own path to move to', async () => {
    const response = await getEventPageAtSportAddress({ throwOnError: false, client: getSdkClient(), path: { sportUrlSegment: 'football', urlSegment: 'championship-weekend' } });

    expect(response.response?.status).toBe(200);
    expect(EventPageResponseSchema.parse(response.data).eventPage.path).toBe('/play/football/nfl/championship-weekend');
  });
});
