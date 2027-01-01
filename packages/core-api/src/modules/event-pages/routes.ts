/**
 * Event pages module (#1007) — the public event pages, under /api/v1/event-pages: one event a fan
 * would name ("Championship Weekend") and its ways to play. Every read is public: the pages are
 * platform reference data, identical for every viewer and tied to no league or user.
 */
import { systemClock } from '../../core/clock';
import type { FastifyInstance } from 'fastify';
import { URL_SEGMENT_PATTERN } from '@poolmaster/shared/domain';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
// Registers the named components these routes $ref (#192).
import '@poolmaster/shared/dto';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
import { createEventPageHandlers, type EventPageReadCaches } from './handler';
import type { EventPageService } from './service';
import { AccessRole, PublicReason } from '../../plugins/route-access';

const TAGS = ['Event pages'];
const PUBLIC = 'Public: no session is needed, and it holds nothing about any league or user.';

const SPORT_URL_SEGMENT = { type: 'string', pattern: URL_SEGMENT_PATTERN.source, description: 'The page\'s sport, by the sport\'s stored URL segment, such as football: the first segment of the page\'s web address.' } as const;
const PAGE_URL_SEGMENT = { type: 'string', pattern: URL_SEGMENT_PATTERN.source, description: 'The page\'s stored URL segment, unique site-wide, such as championship-weekend.' } as const;

const PAGE_PARAMS = {
  type: 'object',
  required: ['sportUrlSegment', 'sportLeagueUrlSegment', 'urlSegment'],
  properties: {
    sportUrlSegment: SPORT_URL_SEGMENT,
    sportLeagueUrlSegment: { type: 'string', pattern: URL_SEGMENT_PATTERN.source, description: 'The page\'s sport league, by its stored URL segment, such as nfl: the second segment of the page\'s web address (#2466).' },
    urlSegment: PAGE_URL_SEGMENT,
  },
} as const;

const SPORT_ADDRESS_PARAMS = {
  type: 'object',
  required: ['sportUrlSegment', 'urlSegment'],
  properties: { sportUrlSegment: SPORT_URL_SEGMENT, urlSegment: PAGE_URL_SEGMENT },
} as const;

const PAGE_READ = 'Active or retired: a retired page has no offers and names the page its URL redirects to, if any. Each offer carries its slot definition\'s next Season slot that can still take the contest (the one under way, else the soonest upcoming), with the event that owns it, and why it cannot be set up as a contest now (setUpRefusal, null when it can); an offer with no such slot is left out. `primaryOfferId` names the offer that heads the page.';

export interface EventPagesModuleOptions {
  eventPageService: EventPageService;
  /** The lists and pages this container read lately (#1181), built by the composition root (#3244). */
  eventPageReadCaches: EventPageReadCaches;
  /** How long a browser keeps a public answer, which also caps when it is asked for again (#4401). */
  publicBrowserMs: number;
}

export function eventPagesModule(fastify: FastifyInstance, opts: EventPagesModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);
  // No write reaches these caches: the pages are seeded by migration, and an offer's next slot and
  // whether it opens follow the events, so each task's copy is at most one TTL old (#1181).
  const handlers = createEventPageHandlers(opts.eventPageService, opts.eventPageReadCaches, systemClock, opts.publicBrowserMs);

  fastify.get('/', {
    // #1007 — migration-seeded event pages, identical for every viewer and tied to no league or user.
    access: { roles: [AccessRole.PUBLIC], reason: PublicReason.REFERENCE_DATA },
    schema: {
      tags: TAGS,
      summary: 'List event pages',
      description: `Purpose: which events are coming up that a contest can be played on, for a visitor on How to Play, the welcome page or the Clutch Card page's calendar. Returns: the active event pages with a slot coming, of one sport or every sport, soonest first, each with its offers, their next Season slots and the offer that heads it. Detail: getEventPage. Don't use for: one page at its address. Use getEventPage. An event page's next up, which comes with the page (#3140). The ways a contest type scores players. Use getEventPageScoringProfiles. ${PUBLIC}`,
      operationId: 'listEventPages',
      querystring: schemaRef('EventPageListQuery'),
      response: { 200: schemaRef('EventPageListResponse') },
    },
    handler: handlers.listEventPages,
  });

  fastify.get('/scoring-profiles', {
    access: { roles: [AccessRole.PUBLIC], reason: PublicReason.REFERENCE_DATA },
    schema: {
      tags: TAGS,
      summary: 'Get how a contest type\'s coming offers score players',
      description: `Purpose: the ways contests of one contest type score players, for a visitor on that type's own page (the Clutch Card page's card types). Returns: each scoring profile the type's offers on the coming event pages score by, once, with its weights and the sport leagues that use it. None when no such offer is coming. Don't use for: the coming events themselves. Use listEventPages. How a contest already created scores. Use getContest. ${PUBLIC}`,
      operationId: 'getEventPageScoringProfiles',
      querystring: schemaRef('EventPageScoringProfilesQuery'),
      response: { 200: schemaRef('EventPageScoringProfilesResponse'), 400: schemaRef('ErrorEnvelope') },
    },
    handler: handlers.getScoringProfiles,
  });

  fastify.get('/:sportUrlSegment/:sportLeagueUrlSegment/:urlSegment', {
    access: { roles: [AccessRole.PUBLIC], reason: PublicReason.REFERENCE_DATA },
    schema: {
      tags: TAGS,
      summary: 'Get an event page',
      description: `Purpose: one event's ways to play, for a visitor on its page. Returns: the page at its address, the sport's URL segment, the sport league's, then the page's (#2466). ${PAGE_READ} 404 EVENT_PAGE_NOT_FOUND when no page has that address, as when the address names another league than the page's. Don't use for: the pages coming up. Use listEventPages. Whether one league can set an offer up. Use getContestOfferingAtSlot. ${PUBLIC}`,
      operationId: 'getEventPage',
      params: PAGE_PARAMS,
      response: { 200: schemaRef('EventPageResponse'), 404: schemaRef('ErrorEnvelope') },
    },
    handler: handlers.getEventPage,
  });

  fastify.get('/:sportUrlSegment/:urlSegment', {
    access: { roles: [AccessRole.PUBLIC], reason: PublicReason.REFERENCE_DATA },
    schema: {
      tags: TAGS,
      summary: 'Get an event page by its address before the league was in it',
      description: `Purpose: one event's page for a link shared before #2466. Returns: the page by the address pages had before #2466, the sport's URL segment then the page's, which shared links and link previews still carry. The page's URL segment is unique site-wide, so this finds the one page; its \`path\` is the address to move to. It answers the page as the full address does, its \`nextUp\` too. ${PAGE_READ} 404 EVENT_PAGE_NOT_FOUND when no page has that address. Don't use for: a link that names the sport league. Use getEventPage. ${PUBLIC}`,
      operationId: 'getEventPageAtSportAddress',
      // Kept for good: links shared before #2466 never expire. New code reads a page at its full address.
      params: SPORT_ADDRESS_PARAMS,
      response: { 200: schemaRef('EventPageResponse'), 404: schemaRef('ErrorEnvelope') },
    },
    handler: handlers.getEventPageAtSportAddress,
  });
}
