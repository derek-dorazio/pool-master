/**
 * Event pages module (#1007) — the public event pages, under /api/v1/event-pages: one event a fan
 * would name ("Championship Weekend") and its ways to play. Both reads are public: the pages are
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

const PAGE_READ = 'Active or retired: a retired page has no offers and names the page its URL redirects to, if any. Each offer carries its slot definition\'s next Season slot that can still take the contest (the one under way, else the soonest upcoming), with the event that owns it, and whether Create contest would take it now (OPEN) or later (NOT_YET); an offer with no such slot is left out.';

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
      description: `The active event pages with a slot coming, of one sport or every sport, soonest first, each with its offers and their next Season slots: How to Play's and the welcome page's Coming up row and the Clutch Card calendar (an event page's next up comes with the page, #3140). ${PUBLIC} Don't use for: one page at its address (getEventPage).`,
      operationId: 'listEventPages',
      querystring: schemaRef('EventPageListQuery'),
      response: { 200: schemaRef('EventPageListResponse') },
    },
    handler: handlers.listEventPages,
  });

  fastify.get('/:sportUrlSegment/:sportLeagueUrlSegment/:urlSegment', {
    access: { roles: [AccessRole.PUBLIC], reason: PublicReason.REFERENCE_DATA },
    schema: {
      tags: TAGS,
      summary: 'Get an event page',
      description: `One event page by its address: the sport's URL segment, the sport league's, then the page's (#2466). ${PAGE_READ} 404 EVENT_PAGE_NOT_FOUND when no page has that address, as when the address names another league than the page's. ${PUBLIC} Don't use for: the pages coming up (listEventPages).`,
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
      description: `One event page by the address pages had before #2466, the sport's URL segment then the page's, which shared links and link previews still carry. The page's URL segment is unique site-wide, so this finds the one page; its \`path\` is the address to move to. It answers the page as the full address does, its \`nextUp\` too. ${PAGE_READ} 404 EVENT_PAGE_NOT_FOUND when no page has that address. ${PUBLIC}`,
      operationId: 'getEventPageAtSportAddress',
      // Kept for good: links shared before #2466 never expire. New code reads a page at its full address.
      params: SPORT_ADDRESS_PARAMS,
      response: { 200: schemaRef('EventPageResponse'), 404: schemaRef('ErrorEnvelope') },
    },
    handler: handlers.getEventPageAtSportAddress,
  });
}
