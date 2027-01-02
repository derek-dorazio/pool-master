/**
 * #1181 — the event page routes against a stand-in repository: how long a copy of a page may be
 * kept follows its soonest offer cutoff, and a copy this task kept is read afresh once an offer
 * in it has closed, so no page shows a closed contest as open.
 */
import { TEST_SCORING } from '../../support/scoring-fixtures';
import { type FastifyInstance } from 'fastify';
import type { EventPageListResponse, EventPageResponse, EventPageScoringProfilesResponse } from '@poolmaster/shared/dto';
import { ContestOpening, ContestType, Sport, type EventPage, type EventPageOffer, TemplateCoverageMode, LeaguePhase, MatchFormat, SlotKind, SeriesFormat, type ContestTemplateSlot } from '@poolmaster/shared/domain';
import type { ContestOpeningWindow } from '../../../packages/core-api/src/modules/contest-management/contest-opening';
import { createEventPageHandlers } from '../../../packages/core-api/src/modules/event-pages/handler';
import { EventPageService, type EventPageServiceDeps, type EventPageReadView, type EventPageView } from '../../../packages/core-api/src/modules/event-pages/service';
import { publicCacheControlOf } from '../../../packages/core-api/src/core/public-cache';
import { ReadCache, type KeptRead } from '../../../packages/core-api/src/core/read-cache';
import { etagPlugin } from '../../../packages/core-api/src/plugins/etag-support';
import { TEST_TUNING } from '../../support/system-config';
import { buildTestFastify } from '../../support/test-fastify';
import { NO_POLL_SIZES } from '../../support/week-polls';
import { contestTypeDefinitions, withTypeDefinition } from '../../support/contest-type-definitions';

/** The header of a public answer nothing is due to change, at the default lifetimes. */
const PUBLIC_HEADER = publicCacheControlOf(TEST_TUNING.cache.public);

const STAMP = new Date('2026-10-01T00:00:00.000Z');
const PAGE: EventPage = { id: 'page-cw', sport: Sport.FOOTBALL, sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend', displayOrder: 20, isActive: true, redirectTo: null, sportLeagueId: 'cw', sportLeagueName: 'Championship Weekend', sportLeagueCompetitionSlotId: 'conference-championships' };
/** A slot definition a setup lists. */
function listedSlot(id: string): ContestTemplateSlot {
  return { id: id, key: id, name: null, slotKind: SlotKind.SEMIFINAL, weekNumber: null, sportLeagueCompetitionId: 'postseason', competitionCode: 'POSTSEASON', competitionOrderIndex: 1, phase: LeaguePhase.POSTSEASON, matchFormat: MatchFormat.HEAD_TO_HEAD, seriesFormat: SeriesFormat.SINGLE_GAME, canEndTied: false, periods: null };
}

const OFFER: EventPageOffer = {
  id: 'tiered',
  eventPageId: PAGE.id,
  template: withTypeDefinition({
    id: 'cw-tiered',
    coverageMode: TemplateCoverageMode.ONE_SLOT,
    tiebreaker: null,
    scoring: TEST_SCORING,
    slots: [listedSlot(PAGE.sportLeagueCompetitionSlotId)],
    sportLeagueId: 'cw',
    contestType: ContestType.TIERED,
    templateKey: 'cw-tiered',
    name: 'Championship Weekend Stars',
    description: 'Stars',
    sortOrder: 1,
    isDefault: true,
    active: true,
    rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 },
    maxEntriesPerSquad: null,
    createdAt: STAMP,
    updatedAt: STAMP,
  }),
  sortOrder: 1,
  isPrimary: true,
};

const pages: EventPageServiceDeps['pages'] = {
  findByUrlSegments: () => Promise.resolve(PAGE),
  findActive: () => Promise.resolve([PAGE]),
  findActiveOfEvents: () => Promise.resolve([PAGE]),
  findOffers: () => Promise.resolve([OFFER]),
};

const sportEvents: EventPageServiceDeps['sportEvents'] = {
  findSlotsNotOver: (definitionIds) => Promise.resolve(definitionIds.map(() => [{ seasonSlotId: 'cw-slot-2027', sportEventId: 'cw-2027', name: 'Conference Championships', weekName: null, championshipYear: 2027, startDate: STAMP, endDate: null, hasStarted: false }])),
};

/** An app whose offer closes at each of `cutoffs` in turn, one per time the page is computed. */
async function appClosingAt(cutoffs: Array<() => Date | null>, now: () => Date = () => new Date()): Promise<{ app: FastifyInstance; computed: () => number }> {
  let computed = 0;
  const service = new EventPageService({ contestTypeDefinitions, now,
    pages,
    sportEvents,
    clutchCardOffering: { findOfferingLeagueIds: () => Promise.resolve(new Set<string>()) },
    pollSizes: NO_POLL_SIZES,
    scoringProfiles: { findBySportLeague: () => Promise.resolve(new Map()) },
    openings: () => (): Promise<ContestOpeningWindow> => {
      const closesAt = (cutoffs[Math.min(computed, cutoffs.length - 1)] ?? (() => STAMP))();
      computed += 1;
      return Promise.resolve({ opening: ContestOpening.OPEN, reason: null, closesAt });
    },
  });
  const handlers = createEventPageHandlers(service, {
    next: new ReadCache<KeptRead<EventPageView[]>>(60_000),
    lists: new ReadCache<KeptRead<EventPageView[]>>(60_000),
    pages: new ReadCache<KeptRead<EventPageReadView>>(60_000),
  }, now, TEST_TUNING.cache.public.browserMs);
  const app = buildTestFastify();
  await app.register(etagPlugin, { now, publicLifetimes: TEST_TUNING.cache.public });
  await app.register((scope) => {
    scope.get('/', handlers.listEventPages);
    scope.get('/next', handlers.listNextEventPages);
    scope.get('/scoring-profiles', handlers.getScoringProfiles);
    scope.get('/:sportUrlSegment/:sportLeagueUrlSegment/:urlSegment', handlers.getEventPage);
    scope.get('/:sportUrlSegment/:urlSegment', handlers.getEventPageAtSportAddress);
  }, { prefix: '/api/v1/event-pages' });
  await app.ready();
  return { app, computed: () => computed };
}

const inSeconds = (seconds: number) => () => new Date(Date.now() + seconds * 1000 + 500);

/** An app with the page and, a week after it, the Super Bowl's page as its next up; each offer closing when given. */
async function appWithNextUp(closes: { page: () => Date; superBowl: () => Date }): Promise<FastifyInstance> {
  const superBowl: EventPage = { ...PAGE, id: 'page-sb', urlSegment: 'super-bowl', sportLeagueCompetitionSlotId: 'super-bowl' };
  const slot = (definitionId: string) => definitionId === 'super-bowl'
    ? { seasonSlotId: 'sb-slot-2027', sportEventId: 'sb-2027', name: 'Super Bowl', weekName: null, championshipYear: 2027, startDate: new Date(STAMP.getTime() + 7 * 86_400_000), endDate: null, hasStarted: false }
    : { seasonSlotId: 'cw-slot-2027', sportEventId: 'cw-2027', name: 'Conference Championships', weekName: null, championshipYear: 2027, startDate: STAMP, endDate: null, hasStarted: false };
  const service = new EventPageService({ contestTypeDefinitions, now: () => new Date(),
    pages: {
      findByUrlSegments: () => Promise.resolve(PAGE),
      findActive: () => Promise.resolve([PAGE, superBowl]),
      findActiveOfEvents: () => Promise.resolve([PAGE, superBowl]),
      findOffers: () => Promise.resolve([OFFER, { ...OFFER, id: 'sb-tiered', eventPageId: superBowl.id, template: { ...OFFER.template, slots: [listedSlot(superBowl.sportLeagueCompetitionSlotId)] } }]),
    },
    sportEvents: { findSlotsNotOver: (definitionIds) => Promise.resolve(definitionIds.map((definitionId) => [slot(definitionId)])) },
    clutchCardOffering: { findOfferingLeagueIds: () => Promise.resolve(new Set<string>()) },
    pollSizes: NO_POLL_SIZES,
    scoringProfiles: { findBySportLeague: () => Promise.resolve(new Map()) },
    openings: () => (sportEventId): Promise<ContestOpeningWindow> => Promise.resolve({
      opening: ContestOpening.OPEN, reason: null, closesAt: (sportEventId === 'sb-2027' ? closes.superBowl : closes.page)(),
    }),
  });
  const handlers = createEventPageHandlers(service, { next: new ReadCache<KeptRead<EventPageView[]>>(60_000), lists: new ReadCache<KeptRead<EventPageView[]>>(60_000), pages: new ReadCache<KeptRead<EventPageReadView>>(60_000) }, () => new Date(), TEST_TUNING.cache.public.browserMs);
  const app = buildTestFastify();
  await app.register(etagPlugin, { now: () => new Date(), publicLifetimes: TEST_TUNING.cache.public });
  await app.register((scope) => {
    scope.get('/:sportUrlSegment/:sportLeagueUrlSegment/:urlSegment', handlers.getEventPage);
  }, { prefix: '/api/v1/event-pages' });
  await app.ready();
  return app;
}

describe('event page routes (#1181)', () => {
  it('lets a page whose offer closes in 10 minutes be kept 5 minutes in the browser and 10 at CloudFront, no longer', async () => {
    const { app } = await appClosingAt([inSeconds(600)]);

    const page = await app.inject({ method: 'GET', url: '/api/v1/event-pages/football/nfl/championship-weekend' });
    const list = await app.inject({ method: 'GET', url: '/api/v1/event-pages' });

    expect(page.headers['cache-control']).toBe('public, max-age=300, s-maxage=600');
    expect(list.headers['cache-control']).toBe('public, max-age=300, s-maxage=600');
    await app.close();
  });

  it('answers the next pages publicly until the soonest offer closes, from a copy of their own computed once (#4674)', async () => {
    const { app, computed } = await appClosingAt([inSeconds(600)]);

    const first = await app.inject({ method: 'GET', url: '/api/v1/event-pages/next' });
    const again = await app.inject({ method: 'GET', url: '/api/v1/event-pages/next' });

    expect(first.headers['cache-control']).toBe('public, max-age=300, s-maxage=600');
    expect(first.json<EventPageListResponse>().eventPages.map((page) => page.id)).toEqual([PAGE.id]);
    expect(again.json<EventPageListResponse>().eventPages).toEqual(first.json<EventPageListResponse>().eventPages);
    expect(computed()).toBe(1);
    await app.close();
  });

  it('keeps a page whose offers close more than an hour away for the full hour', async () => {
    const { app } = await appClosingAt([inSeconds(7200)]);

    const page = await app.inject({ method: 'GET', url: '/api/v1/event-pages/football/nfl/championship-weekend' });

    expect(page.headers['cache-control']).toBe(PUBLIC_HEADER);
    await app.close();
  });

  it('answers the address from before the league was in it with the page and its own three-part path, to move to', async () => {
    const { app } = await appClosingAt([inSeconds(7200)]);

    const old = await app.inject({ method: 'GET', url: '/api/v1/event-pages/football/championship-weekend' });

    expect([old.statusCode, old.json<EventPageResponse>().eventPage.path]).toEqual([200, '/play/football/nfl/championship-weekend']);
    await app.close();
  });

  it('answers EVENT_PAGE_NOT_FOUND for an address whose league is empty, never the page kept from the address with no league in it (#4657)', async () => {
    const { app } = await appClosingAt([inSeconds(7200)]);

    const kept = await app.inject({ method: 'GET', url: '/api/v1/event-pages/football/championship-weekend' });
    const empty = await app.inject({ method: 'GET', url: '/api/v1/event-pages/football//championship-weekend' });

    expect([kept.statusCode, empty.statusCode, empty.json<{ error: { code: string } }>().error.code]).toEqual([200, 404, 'EVENT_PAGE_NOT_FOUND']);
    await app.close();
  });

  it('reads a page afresh, rather than answering from this task\'s copy, once an offer in the copy has closed', async () => {
    let now = new Date();
    const closesFirst = new Date(now.getTime() + 20_000);
    const { app, computed } = await appClosingAt([() => closesFirst, inSeconds(7200)], () => now);
    await app.inject({ method: 'GET', url: '/api/v1/event-pages/football/nfl/championship-weekend' });
    // Inside the minute this task keeps a copy, and past the offer's close.
    now = new Date(now.getTime() + 30_000);

    const page = await app.inject({ method: 'GET', url: '/api/v1/event-pages/football/nfl/championship-weekend' });
    const again = await app.inject({ method: 'GET', url: '/api/v1/event-pages/football/nfl/championship-weekend' });

    expect(computed()).toBe(2);
    expect(page.headers['cache-control']).toBe(PUBLIC_HEADER);
    expect(again.headers['cache-control']).toBe(PUBLIC_HEADER);
    await app.close();
  });

  it('answers two Coming up requests that differ only in parameter order, or in a parameter the query does not name, from one kept read (#3244)', async () => {
    const { app, computed } = await appClosingAt([inSeconds(7200)]);

    await app.inject({ method: 'GET', url: '/api/v1/event-pages?sport=FOOTBALL&contestType=TIERED' });
    await app.inject({ method: 'GET', url: '/api/v1/event-pages?contestType=TIERED&sport=FOOTBALL' });
    await app.inject({ method: 'GET', url: '/api/v1/event-pages?sport=FOOTBALL&contestType=TIERED&ref=email' });

    expect(computed()).toBe(1);
    await app.close();
  });

  it('answers a contest type\'s scoring profiles from the same kept read as its list of pages, with the same time to ask again', async () => {
    const now = new Date('2026-12-01T12:00:00.000Z');
    const closesAt = new Date(now.getTime() + 100_000);
    const { app, computed } = await appClosingAt([() => closesAt], () => now);

    const list = await app.inject({ method: 'GET', url: '/api/v1/event-pages?contestType=TIERED' });
    const profiles = await app.inject({ method: 'GET', url: '/api/v1/event-pages/scoring-profiles?contestType=TIERED' });
    await app.close();

    expect(computed()).toBe(1);
    expect(profiles.json<EventPageScoringProfilesResponse>()).toEqual({ scoringProfiles: [], answeredAt: now.toISOString(), checkAgainAt: closesAt.toISOString() });
    expect(list.json<EventPageListResponse>().checkAgainAt).toBe(closesAt.toISOString());
    expect(profiles.headers['cache-control']).toBe('public, max-age=100, s-maxage=100');
  });

  it('answers a page with its next up, and keeps it no longer than the next up\'s offers show as they do (#3140)', async () => {
    const app = await appWithNextUp({ page: inSeconds(7200), superBowl: inSeconds(600) });

    const page = await app.inject({ method: 'GET', url: '/api/v1/event-pages/football/nfl/championship-weekend' });

    expect(page.json<EventPageResponse>().nextUp?.path).toBe('/play/football/nfl/super-bowl');
    expect(page.headers['cache-control']).toBe('public, max-age=300, s-maxage=600');
    await app.close();
  });

  it('keeps one sport\'s Coming up list apart from every sport\'s, so neither is answered with the other', async () => {
    const { app, computed } = await appClosingAt([inSeconds(7200)]);

    await app.inject({ method: 'GET', url: '/api/v1/event-pages' });
    await app.inject({ method: 'GET', url: '/api/v1/event-pages?sport=FOOTBALL' });
    await app.inject({ method: 'GET', url: '/api/v1/event-pages?sport=FOOTBALL' });

    expect(computed()).toBe(2);
    await app.close();
  });

  describe('the event page list\'s time to be read again (#4401)', () => {
    const NOW = new Date('2026-12-01T12:00:00.000Z');
    const secondsOn = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);
    const listAnswer = async (closesAt: Date | null, headers: Record<string, string> = {}) => {
      const { app } = await appClosingAt([() => closesAt], () => NOW);
      const response = await app.inject({ method: 'GET', url: '/api/v1/event-pages', headers });
      await app.close();
      const { answeredAt, checkAgainAt } = response.json<EventPageListResponse>();
      return { answeredAt, checkAgainAt, cacheControl: response.headers['cache-control'] };
    };

    it.each([
      ['100 seconds on, inside the browser\'s 5 minutes, the change itself', 100, 100],
      ['10 minutes on, the browser\'s 5 minutes, since a shared copy may arrive late', 600, 300],
    ])('is, for a visitor with no session and an offer closing %s, and no shared copy outlives the change', async (_when, closesIn, checksIn) => {
      expect(await listAnswer(secondsOn(closesIn))).toEqual({
        answeredAt: NOW.toISOString(),
        checkAgainAt: secondsOn(checksIn).toISOString(),
        cacheControl: `public, max-age=${String(Math.min(300, closesIn))}, s-maxage=${String(closesIn)}`,
      });
    });

    it('is the change itself for a signed-in reader, whose answer is never a shared copy', async () => {
      const { answeredAt, checkAgainAt } = await listAnswer(secondsOn(7200), { authorization: 'Bearer any' });

      expect([answeredAt, checkAgainAt]).toEqual([NOW.toISOString(), secondsOn(7200).toISOString()]);
    });

    it('is none for either reader when no offer has a time ahead', async () => {
      const answers = [await listAnswer(null), await listAnswer(null, { authorization: 'Bearer any' })];

      expect(answers.map((answer) => answer.checkAgainAt)).toEqual([null, null]);
    });

    it('is counted from each answer, while the copy this task keeps still changes when it was going to', async () => {
      let now = NOW;
      const { app, computed } = await appClosingAt([() => secondsOn(200)], () => now);
      const checkAgainAt = async () => (await app.inject({ method: 'GET', url: '/api/v1/event-pages' })).json<EventPageListResponse>();

      const first = await checkAgainAt();
      now = secondsOn(50);
      const second = await checkAgainAt();
      await app.close();

      expect(computed()).toBe(1);
      expect([first.answeredAt, second.answeredAt]).toEqual([NOW.toISOString(), now.toISOString()]);
      expect([first.checkAgainAt, second.checkAgainAt]).toEqual([secondsOn(200).toISOString(), secondsOn(200).toISOString()]);
    });
  });
});
