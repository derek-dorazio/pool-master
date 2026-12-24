/**
 * The SportEvent operation set and its children's — rounds, the field
 * (SportEventParticipant), tiers and valuations, the golf score corrections (#236), and a
 * race's finishing order (#622), and a bracket's matches (#698).
 *
 * Before #236 everything here past `listEvents` was a golf-named admin operation under
 * /admin/sports/golf, and the event browser's participant list was a third projection of
 * the field. Each now acts on the object it names. Reads need a signed-in user; every
 * write needs the root-admin claim (access rule A10). Admin-only fields on the DTOs are
 * annotated, not stripped (plans/145 rule 4).
 */
import { systemClock } from '../../core/clock';
import type { FastifyInstance } from 'fastify';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
// Registers ErrorEnvelope, which this module's error responses $ref (#192).
import '@poolmaster/shared/dto/errors.dto';
// Registers the named components this module's routes $ref (#192). ingestion.dto holds the
// provider sync submission the field refresh returns.
import '@poolmaster/shared/dto/ingestion.dto';
import '@poolmaster/shared/dto/events.dto';
import '@poolmaster/shared/dto/golf-scores.dto';
import '@poolmaster/shared/dto/race-results.dto';
import '@poolmaster/shared/dto/bracket.dto';
import '@poolmaster/shared/dto/sport-catalog.dto';
import '@poolmaster/shared/dto/participants.dto';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
import type { IngestionService } from '../ingestion/ingestion-service';
import { createEventHandlers, type EventHandlerDeps } from './handler';
import type { EventFieldCache } from './event-field-cache';
import type { CdnInvalidator } from '../../core/cdn-invalidator';
import { PublicReadPath } from '../../core/public-cache';
import type { SlotTiebreakerService } from './slot-tiebreaker-service';
import type { SlotResettleService } from './slot-resettle-service';
import type { AdminSlotStatusService } from './admin-slot-status-service';
import { AccessRole, type RouteAccess } from '../../plugins/route-access';
import type { JobStarter } from '../background-jobs/background-job-queue';

export interface EventsModuleOptions {
  ingestionService: IngestionService;
  cdn: CdnInvalidator;
  /** The app's one event field cache (#1163): a write here forgets what it changed. */
  eventFieldCache: EventFieldCache;
  /** The app's one set of event services (#3004). */
  sportEventServices: EventHandlerDeps['services'];
  sportLeaguePageService: EventHandlerDeps['eventOverviews'];
  seasonSlotGamesService: EventHandlerDeps['slotGames'];
  /** A root admin's read of an event's unplaced provider games (#3737). */
  unplacedGames: EventHandlerDeps['unplacedGames'];
  seasonSlotWindowService: EventHandlerDeps['slotWindows'];
  lockTimes: EventHandlerDeps['lockTimes'];
  slotTiebreakers: Pick<SlotTiebreakerService, 'listSlotTiebreakers' | 'chooseTiebreakerGame'>;
  slotStatuses: Pick<AdminSlotStatusService, 'setSlotStatus' | 'statusMoves'>;
  slotResettles: Pick<SlotResettleService, 'preview' | 'resettleJob'>;
  /** Starts the job a root admin's Re-settle asks for (#3152). */
  jobs: Pick<JobStarter, 'enqueueAll'>;
}

const TAGS = ['Events'];
/** The kept admin result writes refuse a real event (#2074, domain-model-concepts §4 *Not in the model*): results come only from the feed. */
const TEST_EVENT_ONLY = 'Test events only (#2074): an event that covers no test slot takes its results from the feed alone, 409 SPORT_EVENT_NOT_TEST_DATA; a test event whose results its loaded documents set takes them from those, 409 SPORT_EVENT_FED_BY_DOCUMENTS (#3290).';

function errors(...statuses: number[]) {
  const envelope = schemaRef('ErrorEnvelope');
  return Object.fromEntries(statuses.map((status) => [status, envelope]));
}

const uuid = { type: 'string', format: 'uuid' };
const EVENT_PARAMS = { type: 'object', required: ['eventId'], properties: { eventId: uuid } };
/** An event and a Season slot it is played in: the slot whose tier set a slot route reads or writes (#2044). */
const SLOT_PARAMS = { type: 'object', required: ['eventId', 'seasonSlotId'], properties: { eventId: uuid, seasonSlotId: uuid } };
/** An event and one of its Games. */
const GAME_PARAMS = { type: 'object', required: ['eventId', 'gameId'], properties: { eventId: uuid, gameId: uuid } };
const ROUND_PARAMS = {
  type: 'object',
  required: ['eventId', 'roundNumber'],
  properties: { eventId: uuid, roundNumber: { type: 'integer', minimum: 1 } },
};
const NO_CONTENT = { 204: { type: 'null' } };

export function eventsModule(fastify: FastifyInstance, opts: EventsModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const handler = createEventHandlers({
    now: systemClock,
    fieldCache: opts.eventFieldCache,
    services: opts.sportEventServices,
    ingestion: opts.ingestionService,
    eventOverviews: opts.sportLeaguePageService,
    slotTiebreakers: opts.slotTiebreakers,
    slotStatuses: opts.slotStatuses,
    slotResettles: opts.slotResettles,
    jobs: opts.jobs,
    slotGames: opts.seasonSlotGamesService,
    unplacedGames: opts.unplacedGames,
    slotWindows: opts.seasonSlotWindowService,
    lockTimes: opts.lockTimes,
  });
  const write: { readonly access: RouteAccess } = { access: { roles: [AccessRole.ROOT_ADMIN] } };

  // A write to an event forgets the field this container last read of it (#1163) before the
  // write answers, so the admin's next read, and every contest's on the event, is current.
  // A write that lands can change which edition an event page offers, and whether it opens now
  // (#1181), so the public event pages are cleared at the CDN too. No leaderboard is cleared
  // here: a board is kept under its inputs' versions, which each write that changes it moves (#3114).
  fastify.addHook('onSend', async (request, reply, payload) => {
    if (request.method === 'GET' || request.method === 'HEAD') return payload;
    const { eventId } = request.params as { eventId?: string };
    if (eventId !== undefined) opts.eventFieldCache.forget(eventId);
    if (reply.statusCode < 400) {
      opts.cdn.invalidate([PublicReadPath.EVENT_PAGES]);
    }
    return payload;
  });

  // --- SportEvent --------------------------------------------------------------------

  fastify.get('/', {
    access: { roles: [AccessRole.SIGNED_IN] },
    schema: {
      tags: TAGS,
      summary: 'List sport events',
      description:
        'One list of sport events, never paged: one Season\'s (`sportLeagueSeasonId`), one sport league\'s across its Seasons (`sportLeagueId`), or a sport\'s events a contest can be made on now (`sport`), soonest first. Exactly one is named, so the list never reads every event: 400 SPORT_EVENT_FILTER_REQUIRED otherwise. A root admin may read any of the three. Any other signed-in user, for contest setup, may list one Season\'s events or a sport\'s events a contest can be made on, only of sport leagues switched on; naming a sport league\'s whole list answers 403 ROOT_ADMIN_ACCESS_REQUIRED (#1348). '
        + 'Each event carries its loaded field '
        + 'size, contest-setup readiness and tier count; a root admin\'s list also carries each event\'s adminCounts. '
        + 'DRAFT events (not yet released for contests) are listed for a root admin only.',
      operationId: 'listEvents',
      querystring: schemaRef('SportEventListQuery'),
      response: { 200: schemaRef('SportEventListResponse'), ...errors(400, 401, 403) },
    },
    handler: handler.listEvents,
  });

  fastify.get('/:eventId', {
    access: { roles: [AccessRole.SIGNED_IN] },
    schema: {
      tags: TAGS,
      summary: 'Get a sport event',
      description: '404 EVENT_NOT_FOUND for a DRAFT event unless the caller is a root admin, whose read alone carries adminCounts.',
      operationId: 'getEvent',
      params: EVENT_PARAMS,
      response: { 200: schemaRef('SportEventResponse'), ...errors(401, 404) },
    },
    handler: handler.getEvent,
  });

  fastify.post('/', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Create a test event on a test slot',
      description:
        'A test event (QA only, #2004), DRAFT, on a free test slot of its league\'s current Season: the sync makes every other event. '
        + 'Its league, Season and dates are the slot\'s, with its league\'s tiers, and its rounds are the body\'s `rounds` in one slot or one in each of several. '
        + '404 SEASON_SLOT_NOT_FOUND; 422 SEASON_SLOT_NOT_TEST for a slot the sync keeps, SEASON_SLOT_NOT_CURRENT outside the current Season, EVENT_ROUNDS_FROM_SLOTS for `rounds` with several slots; 409 SEASON_SLOT_TAKEN when it has an event, SEASON_SLOT_LOCK_PASSED when its lock has passed (a freed test slot an earlier event played). '
        + 'Root admin only.',
      operationId: 'createEvent',
      body: schemaRef('CreateSportEventRequest'),
      response: { 201: schemaRef('SportEventResponse'), ...errors(401, 403, 404, 409, 422) },
    },
    handler: handler.createEvent,
  });

  fastify.patch('/:eventId', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Update a sport event',
      description: 'Edits an event\'s details and its automatic lifecycle hold, linked to a provider or not. Its dates are not editable: every event plays Season slots, and its dates are its slots\', which the sync writes (#2004, #2625); a startDate, endDate or tellMembers sent is not part of the request and is ignored. '
        + 'On an event its league\'s sync keeps, a changed name, venue or location is a root admin\'s correction of the feed\'s (#3285, #3710): an AdminOverride on the event records it with the note, and the events sync holds the feed\'s differing value out until it agrees or the override is removed. A venue or location the feed sends none of is a fill, which the feed\'s first one replaces. The name is offered only where the feed sets it (nameSetBy FEED). A name, venue or location sent as the event holds it is left alone and needs no note. A hand-made test event\'s name, venue and location are written as sent; a test event loaded as documents takes corrections as a synced event does (#3290). '
        + '422 ADMIN_OVERRIDE_NOTE_REQUIRED for a change of a synced event\'s name, venue or location without a note; 409 EVENT_NAME_SET_BY_COMPETITION or EVENT_NAME_SET_BY_SLOT_DEFINITION for a name the model sets; 409 ADMIN_OVERRIDE_REMOVE_TO_CLEAR for a cleared venue or location of a synced event. Root admin only.',
      operationId: 'updateEvent',
      params: EVENT_PARAMS,
      body: schemaRef('UpdateSportEventRequest'),
      response: { 200: schemaRef('SportEventResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.updateEvent,
  });

  fastify.delete('/:eventId', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Delete a sport event',
      description: 'Deletes the event with its rounds, tiers and field. 409 EVENT_HAS_CONTESTS while any contest runs on it. Root admin only.',
      operationId: 'deleteEvent',
      params: EVENT_PARAMS,
      response: { ...NO_CONTENT, ...errors(401, 403, 404, 409) },
    },
    handler: handler.deleteEvent,
  });

  fastify.post('/:eventId/release', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Release a draft sport event for contests',
      description: 'DRAFT → SCHEDULED. Commissioners can then see the event and build contests on it, and its tiers and prices are locked for good. '
        + 'Refused unless the field is loaded, every active participant has a tier and every tier has an active participant. An event released after its first slot started serves only its slots still to start, and its status then follows its slots (#2049). '
        + 'An event whose sport plays a bracket also needs its bracket complete (every side of every match named or filled by an earlier winner, every active field member in it, nobody withdrawn left in it), and its seeds lock at release. '
        + 'The answer is what the release did (#3300), as the event\'s root admin read offered it in releaseConsequence; the event as it stands after is read through getEvent. Root admin only.',
      operationId: 'releaseEvent',
      params: EVENT_PARAMS,
      response: {
        200: schemaRef('ReleaseEventResponse'),
        ...errors(401, 403, 404),
        409: { ...schemaRef('ErrorEnvelope'), description: 'SPORT_EVENT_NOT_DRAFT: the event has already been released.' },
        422: { ...schemaRef('ErrorEnvelope'), description: 'SPORT_EVENT_NOT_READY: the field is not loaded, an active participant has no tier, a tier has no active participant, prices are not assigned or miss an active participant, a bracket event\'s bracket is incomplete, or, inside its sport league\'s automatic release window before its next slot to start, a slot that pairs by seed has an active participant with no seed (#2049). The rounds, provider-link and contest-setup ready checks hold only the automatic release (#1823). A late release is allowed: the event serves only its slots still to start.' },
      },
    },
    handler: handler.releaseEvent,
  });

  // --- Rounds --------------------------------------------------------------------------

  fastify.get('/:eventId/rounds', {
    access: { roles: [AccessRole.SIGNED_IN] },
    schema: {
      tags: TAGS,
      summary: 'List a sport event\'s rounds',
      description: 'Every round by number, each with where it stands (status, result count, completion time) read off the results recorded in it, in a fixed number of reads.',
      operationId: 'listEventRounds',
      params: EVENT_PARAMS,
      response: { 200: schemaRef('SportEventRoundListResponse'), ...errors(401, 404) },
    },
    handler: handler.listEventRounds,
  });

  fastify.patch('/:eventId/rounds', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Reschedule a sport event\'s rounds',
      description: 'Moves existing rounds, all or none; 404 ROUND_NOT_FOUND for a round the event lacks. Root admin only.',
      operationId: 'updateEventRounds',
      params: EVENT_PARAMS,
      body: schemaRef('UpdateSportEventRoundsRequest'),
      response: { 200: schemaRef('SportEventRoundListResponse'), ...errors(401, 403, 404) },
    },
    handler: handler.updateEventRounds,
  });

  // --- The contests on the event (#1889) ---------------------------------------------

  fastify.get('/:eventId/contests', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: TAGS,
      summary: 'List the contests on a sport event',
      description: 'Every customer contest run on the event, across every league, newest first and never paged, with its league, contest template, status and entry count. The root admin\'s Event page reads it; one read however many contests. Root admin only: 403 ROOT_ADMIN_ACCESS_REQUIRED otherwise. 404 EVENT_NOT_FOUND for an unknown event.',
      operationId: 'listEventContests',
      params: EVENT_PARAMS,
      response: { 200: schemaRef('SportEventContestListResponse'), ...errors(401, 403, 404, 429) },
    },
    handler: handler.listEventContests,
  });

  fastify.get('/:eventId/overview', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: TAGS,
      summary: 'Get an event\'s syncs, health, issues, release and tier order',
      description: 'The root admin\'s Event page header and sync rows (#1889), by the League page\'s rules applied to one event: its field and scores syncs from its own latest runs, '
        + 'its sync health, its issues (SYNC, RELEASE), its release mode and date, the value its active field is ordered by for tiers and prices, '
        + 'and each field row\'s feed id and when a sync last saw it. A fixed number of reads however large the field. Root admin only: 403 ROOT_ADMIN_ACCESS_REQUIRED otherwise. '
        + '404 EVENT_NOT_FOUND for an unknown event.',
      operationId: 'getEventOverview',
      params: EVENT_PARAMS,
      response: { 200: schemaRef('SportEventOverviewResponse'), ...errors(401, 403, 404, 429) },
    },
    handler: handler.getEventOverview,
  });

  // --- The field (SportEventParticipant) -----------------------------------------------

  fastify.get('/:eventId/player-field', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: TAGS,
      summary: 'List a sport event\'s player rows',
      description: 'The players of the event\'s field teams (#2025), written by the field sync in a sport league with an active Clutch Card template: each with its team row and its position in the event\'s Season. '
        + 'Active and withdrawn, by team name then player name, never paged; empty for an event with no player rows. The field read (listEventParticipants) and every field check, count, tier and price leave them out. '
        + 'With seasonSlotId, each row carries its tier in that slot\'s player set (#2054), the set a Clutch Card picks from. '
        + 'A fixed number of reads however large the field. Root admin only: 403 ROOT_ADMIN_ACCESS_REQUIRED otherwise. 404 EVENT_NOT_FOUND for an unknown event.',
      operationId: 'listEventPlayerField',
      params: EVENT_PARAMS,
      querystring: schemaRef('SportEventPlayerFieldQuery'),
      response: { 200: schemaRef('SportEventPlayerFieldListResponse'), ...errors(401, 403, 404, 429) },
    },
    handler: handler.listEventPlayerField,
  });

  fastify.get('/:eventId/participants', {
    access: { roles: [AccessRole.SIGNED_IN] },
    schema: {
      tags: TAGS,
      summary: 'List a sport event\'s field',
      description: 'Every participant on the field with its canonical participant, valuation, standing and rounds, in seed order.',
      operationId: 'listEventParticipants',
      params: EVENT_PARAMS,
      response: { 200: schemaRef('SportEventParticipantListResponse'), ...errors(401, 404) },
    },
    handler: handler.listEventParticipants,
  });

  fastify.get('/:eventId/field-candidates', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: TAGS,
      summary: 'List who can be added to a sport event\'s field',
      description: 'Its sport league\'s active participants not on the field yet, best rank first: for a test event only the league\'s test participants, the only ones its field takes, else the roster. 404 EVENT_NOT_FOUND. Root admin only.',
      operationId: 'listEventFieldCandidates',
      params: EVENT_PARAMS,
      response: { 200: schemaRef('ParticipantListResponse'), ...errors(401, 403, 404) },
    },
    handler: handler.listEventFieldCandidates,
  });

  fastify.post('/:eventId/participants', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Add participants to a sport event\'s field',
      description: 'Any participants; ones already on the field are skipped. 422 TEST_PARTICIPANT_NOT_ON_TEST_SLOT for a test participant on an event the sync keeps: one joins only a test slot\'s event. 409 FIELD_PARTICIPANT_NOT_PICKABLE for a player the event\'s Season roster holds at a position no field picks (#3715); nothing is added. Root admin only.',
      operationId: 'addEventParticipants',
      params: EVENT_PARAMS,
      body: schemaRef('AddSportEventParticipantsRequest'),
      response: { 200: schemaRef('AddSportEventParticipantsResponse'), ...errors(401, 403, 404, 409, 422) },
    },
    handler: handler.addEventParticipants,
  });

  fastify.patch('/:eventId/participants', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Update a sport event\'s field',
      description: 'Patches field rows, their manual prices and their moves into another tier, all or none. Root admin only. A row\'s status is not set here: setEventParticipantStatus moves it, one row at a time, and answers what the move does (#3300); a save that sends it is refused with 400. 409 SPORT_EVENT_TIERS_LOCKED when a released event\'s price or tier would change: its tiers and prices are locked. '
        + '409 SPORT_EVENT_SEEDS_LOCKED when a released bracket event\'s seed would change: the upset bonus reads the seeds as they stood at release. '
        + 'On a synced event a ranking, seed or odds entered is a root admin\'s fill (#3286): an AdminOverride on the row records it, and the feed\'s first value replaces it. It needs a note (422 ADMIN_OVERRIDE_NOTE_REQUIRED without one); 409 FIELD_ROW_VALUE_FROM_FEED when the feed states the value; 409 ADMIN_OVERRIDE_REMOVE_TO_CLEAR for an empty value (remove the override instead). '
        + '409 SPORT_EVENT_SEEDS_FROM_SEATS when a seated event\'s seed would change: its seeds come only from its Season bracket seats (10h.2c.5). '
        + '409 FIELD_ROW_NOT_IN_FIELD when the save sets a price or moves a tier for a row out of the field (inField false): it keeps the tier and price it held when it left, which picks on it were bought at, and there is nothing to place (#3708). '
        + '422 UNKNOWN_TIER_KEY for a tierKey the event has no tier for.',
      operationId: 'updateEventParticipants',
      params: EVENT_PARAMS,
      body: schemaRef('UpdateSportEventParticipantsRequest'),
      response: { 200: schemaRef('SportEventParticipantListResponse'), ...errors(401, 403, 404, 409, 422) },
    },
    handler: handler.updateEventParticipants,
  });

  fastify.post('/:eventId/participants/refresh', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Reload a sport event\'s field from its provider',
      description: 'Queues a provider sync of the field and returns at once; reload the field once the sync runs complete. 409 EVENT_NOT_LINKED for an event with no provider; 422 EVENT_SYNC_KIND_UNAVAILABLE for a postponed or cancelled event, which no field sync runs on (#2238), or a completed event past its league\'s correction window, whose Season facts a sync must not rewrite (#2357). Root admin only.',
      operationId: 'refreshEventParticipants',
      params: EVENT_PARAMS,
      response: { 202: schemaRef('ProviderManualSyncSubmissionResponse'), ...errors(401, 403, 404, 409, 422) },
    },
    handler: handler.refreshEventParticipants,
  });

  fastify.get('/:eventId/participants/:sportEventParticipantId/status-moves', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'List a field row\'s status moves, each with what it will do',
      description: 'The statuses a root admin may move one row of the event\'s field to (setEventParticipantStatus), each with its consequence, for the confirm (#3300): '
        + 'the contests on the event whose next board shows the row\'s new status (boardsShowingIt) and the leagues they are in, and whether it can be undone. '
        + 'One per status the row\'s status may move to. setEventParticipantStatus answers the same consequence for the move it made, worked out by the same function. Counts only, two reads however many contests are on the event. Changes nothing. '
        + '404 EVENT_PARTICIPANT_NOT_FOUND for a row not on the event\'s field, an unknown event included (the row is checked against the event id; the event is not read first). Root admin only.',
      operationId: 'listEventParticipantStatusMoves',
      params: {
        type: 'object',
        required: ['eventId', 'sportEventParticipantId'],
        properties: { eventId: uuid, sportEventParticipantId: uuid },
      },
      response: { 200: schemaRef('FieldRowStatusMovesResponse'), ...errors(400, 401, 403, 404) },
    },
    handler: handler.listEventParticipantStatusMoves,
  });

  fastify.post('/:eventId/participants/:sportEventParticipantId/status', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Set a field row\'s status',
      description: 'A root admin moves one row of the event\'s field to a status by hand (#3300): withdraws it, returns it to the field, or marks it eliminated or disqualified. '
        + 'The event\'s contests\' boards show the new status from their next read (boards are computed on read); on a draft, a team\'s player rows follow it. On a synced event the move is a root admin\'s correction (#3286): an AdminOverride on the row holds the feed\'s differing status out until the feed agrees or the override is removed (removeAdminOverride); it needs a note (422 ADMIN_OVERRIDE_NOTE_REQUIRED without one). While a correction stands, a move to the status removing it would write (the feed\'s status it holds out, else a row\'s unstated status) is refused 409 ADMIN_OVERRIDE_REMOVE_TO_RESTORE: the way back is removeAdminOverride (#3510). '
        + 'The answer is what the move did, the consequence listEventParticipantStatusMoves offered for it; null when the row already has the status, which changes nothing. The field as it stands after is read through listEventParticipants. '
        + '404 EVENT_PARTICIPANT_NOT_FOUND for a row not on the event\'s field, an unknown event included (the row is checked against the event id; the event is not read first). Root admin only.',
      operationId: 'setEventParticipantStatus',
      params: {
        type: 'object',
        required: ['eventId', 'sportEventParticipantId'],
        properties: { eventId: uuid, sportEventParticipantId: uuid },
      },
      body: schemaRef('SetFieldRowStatusRequest'),
      response: { 200: schemaRef('SetFieldRowStatusResponse'), ...errors(400, 401, 403, 404, 422) },
    },
    handler: handler.setEventParticipantStatus,
  });

  fastify.get('/:eventId/participants/:sportEventParticipantId/place', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Read what a field row\'s place entry offers',
      description: 'The row\'s place in its event now, whether a root admin may enter it (enterEventParticipantPlace), and the override that holds it (#3284). '
        + 'A place may be entered only where the event\'s place is fed: a stroke play event a feed syncs, whose feed states each golfer\'s place. A place worked out from results (a race, a bracket, any test event) is not offered: the result it is worked out from is corrected instead. A row with no standing yet is not offered either. Changes nothing. '
        + '404 EVENT_PARTICIPANT_NOT_FOUND for a row not on the event\'s field, an unknown event included. Root admin only.',
      operationId: 'getEventParticipantPlace',
      params: {
        type: 'object',
        required: ['eventId', 'sportEventParticipantId'],
        properties: { eventId: uuid, sportEventParticipantId: uuid },
      },
      response: { 200: schemaRef('FieldRowPlaceResponse'), ...errors(400, 401, 403, 404) },
    },
    handler: handler.getEventParticipantPlace,
  });

  fastify.put('/:eventId/participants/:sportEventParticipantId/place', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Enter a field row\'s place',
      description: 'A root admin\'s place for one row of the event\'s field, where getEventParticipantPlace offers it (#3284): saved as the position, shown "T3" when tied, with one AdminOverride on the row opened in the same request with the admin\'s note. '
        + 'A correction over the feed\'s stated place, or a fill where the feed has stated none. The score sync leaves the place standing, raising FEED_DISAGREES_WITH_OVERRIDE while the feed states another, until the feed states the same place (the override closes) or the admin removes it (removeAdminOverride), which writes the feed\'s place it held out or asks the feed for the event. '
        + 'The row keeps its status and totals; the event\'s boards show the entry from their next read. An event\'s place settles no contest, so the entry changes nothing settled. '
        + '404 EVENT_PARTICIPANT_NOT_FOUND for a row not on the event\'s field. 422 EVENT_PLACE_WORKED_OUT where the event\'s place is worked out from results (a race, a bracket, any test event): correct the result instead. 409 EVENT_PLACE_NO_STANDING for a row with no standing yet. '
        + '409 ADMIN_OVERRIDE_SAME_AS_FEED for the place the row already holds. 409 ADMIN_OVERRIDE_REMOVE_TO_RESTORE for the feed\'s place a standing correction holds out: the way back is removeAdminOverride. Root admin only.',
      operationId: 'enterEventParticipantPlace',
      params: {
        type: 'object',
        required: ['eventId', 'sportEventParticipantId'],
        properties: { eventId: uuid, sportEventParticipantId: uuid },
      },
      body: schemaRef('EnterFieldRowPlaceRequest'),
      response: { 200: schemaRef('EnterFieldRowPlaceResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.enterEventParticipantPlace,
  });

  fastify.delete('/:eventId/participants/:sportEventParticipantId', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Remove a participant from a sport event\'s field',
      description: 'Removes the field row with its root admin overrides (#3499). 409 EVENT_PARTICIPANT_HAS_PICKS once a contest entry has picked it — withdraw it instead. 409 EVENT_PARTICIPANT_IN_BRACKET while a bracket match names it. Root admin only.',
      operationId: 'removeEventParticipant',
      params: {
        type: 'object',
        required: ['eventId', 'sportEventParticipantId'],
        properties: { eventId: uuid, sportEventParticipantId: uuid },
      },
      response: { ...NO_CONTENT, ...errors(401, 403, 404, 409) },
    },
    handler: handler.removeEventParticipant,
  });

  // --- A slot's tiers and valuations (#2044): every slot a tiered or budget contest may start at
  // holds its own set (chooseTierSetSlots), keyed by the Season slot the event is played in; the
  // event's tier-set slot is the first of them. Each answers 404 SPORT_EVENT_SLOT_NOT_FOUND for a
  // Season slot the event is not played in.

  const SLOT_SET = 'The set of the slot the event plays in this Season slot (#2044): a slot holds one when a contest of a tiered or budget template may start there (each slot a one-slot or from-slot template lists, the first a whole-event template lists), or it is the event\'s first slot and no such template lists any.';
  const SLOT_LOCK = '409 SPORT_EVENT_TIERS_LOCKED once the set is locked: the event\'s tier-set slot (its first slot holding a set) at release, any other slot once it starts. 409 SLOT_HOLDS_NO_TIER_SET for a slot holding no set.';

  fastify.get('/:eventId/slots/:seasonSlotId/participants', {
    access: { roles: [AccessRole.SIGNED_IN] },
    schema: {
      tags: TAGS,
      summary: 'List a sport event\'s field with a slot\'s valuations',
      description: `The field as listEventParticipants reads it, each row's valuation in the slot's set. ${SLOT_SET}`,
      operationId: 'listEventSlotParticipants',
      params: SLOT_PARAMS,
      response: { 200: schemaRef('SportEventParticipantListResponse'), ...errors(401, 404) },
    },
    handler: handler.listEventSlotParticipants,
  });

  fastify.get('/:eventId/slots/:seasonSlotId/tiers', {
    access: { roles: [AccessRole.SIGNED_IN] },
    schema: {
      tags: TAGS,
      summary: 'List a sport event slot\'s tiers',
      description: `${SLOT_SET} Who is in each tier is on each field row's valuation (listEventSlotParticipants).`,
      operationId: 'listEventSlotTiers',
      params: SLOT_PARAMS,
      response: { 200: schemaRef('SportEventTierListResponse'), ...errors(401, 404) },
    },
    handler: handler.listEventSlotTiers,
  });

  fastify.put('/:eventId/slots/:seasonSlotId/tiers', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Replace a sport event slot\'s tiers',
      description: `The slot's optional override of the tiers it copied from its sport league's tier profile. The field is placed in the new tiers at once, as auto-assign does (#3287): a participant placed by hand in a tier the new list keeps stays there; one placed by hand in a tier it drops has its override closed in the admin's name and is placed with the rest. previewEventSlotTiersReplace says which first. ${SLOT_SET} ${SLOT_LOCK} Root admin only.`,
      operationId: 'replaceEventSlotTiers',
      params: SLOT_PARAMS,
      body: schemaRef('ReplaceSportEventTiersRequest'),
      response: { 200: schemaRef('SportEventTierListResponse'), ...errors(401, 403, 404, 409, 422) },
    },
    handler: handler.replaceEventSlotTiers,
  });

  fastify.get('/:eventId/slots/:seasonSlotId/tiers/replace-preview', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Preview what replacing a sport event slot\'s tiers does to its hand placements',
      description: `Each participant a root admin placed by hand in a tier the new list drops (#3287): replaceEventSlotTiers closes those overrides and places the participants with the rest. A read: nothing is written, so a locked set may be read. 404 EVENT_NOT_FOUND or SPORT_EVENT_SLOT_NOT_FOUND. ${SLOT_SET} 409 SLOT_HOLDS_NO_TIER_SET for a slot holding no set. Root admin only.`,
      operationId: 'previewEventSlotTiersReplace',
      params: SLOT_PARAMS,
      querystring: schemaRef('SportEventTiersReplacePreviewQuery'),
      response: { 200: schemaRef('SportEventTiersReplacePreviewResponse'), ...errors(401, 403, 404, 409) },
    },
    handler: handler.previewEventSlotTiersReplace,
  });

  fastify.post('/:eventId/slots/:seasonSlotId/tiers/auto-assign', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Fill a sport event slot\'s tiers from its active field',
      description: `Fills the slot's tiers from the field still active when it starts: a later slot's set leaves out the participants who lost a decided match in an earlier slot. Returns the field with the slot's valuations. 409 FIELD_HAS_NO_ORDER when no active participant has a value for any source the league's tier profile lists: a field is never ordered by name. 422 TIER_SIZE_NOT_FOR_RANGES when a tier size is sent for a league whose tier profile is RANGES. ${SLOT_LOCK} Root admin only.`,
      operationId: 'autoAssignEventSlotTiers',
      params: SLOT_PARAMS,
      body: schemaRef('AutoAssignSportEventTiersRequest'),
      response: { 200: schemaRef('SportEventParticipantListResponse'), ...errors(401, 403, 404, 409, 422) },
    },
    handler: handler.autoAssignEventSlotTiers,
  });

  fastify.put('/:eventId/slots/:seasonSlotId/tiers/assignments', {
    ...write,
    noScreen: { decision: '#3081', why: 'It is the only writer of a hand-placed tier.', until: '#3109' },
    schema: {
      tags: TAGS,
      summary: 'Replace a sport event slot\'s tier assignments',
      description: `Saves the slot's whole set of tier assignments, all or none. Each participant it moves to another tier is placed by hand (#3287): a root admin override, with the save's note, holds it against the tiering calculation until it agrees or the override is removed. 422 ADMIN_OVERRIDE_NOTE_REQUIRED for a save that moves a participant on an event that is not a test event with no note. 409 FIELD_ROW_NOT_IN_FIELD for a save that moves a row out of the field (inField false) to another tier: it keeps the tier it held when it left (#3708); a row listed in the tier it holds is skipped. Returns the field with the slot's valuations. ${SLOT_LOCK} Root admin only.`,
      operationId: 'replaceEventSlotTierAssignments',
      params: SLOT_PARAMS,
      body: schemaRef('ReplaceSportEventTierAssignmentsRequest'),
      response: { 200: schemaRef('SportEventParticipantListResponse'), ...errors(401, 403, 404, 409, 422) },
    },
    handler: handler.replaceEventSlotTierAssignments,
  });

  fastify.post('/:eventId/slots/:seasonSlotId/prices/auto-assign', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Price a sport event slot\'s seeded field',
      description: `Prices the slot's active field on the budget curve with the values sent, in the order of the league's pricing profile's sources, and stores the values as the slot's pricing, with the profile they started from by id. Repeatable until the set locks. Returns the field with the slot's valuations. 422 PRICING_CONFIG_INVALID when the floor share is above the top share or the rounding unit is above the worst golfer's price (salaryCap × floorSharePercent / 100), which could round prices to $0. 409 FIELD_HAS_NO_ORDER when no active participant has a value for any source the league's pricing profile lists: a field is never ordered by name. 404 PLATFORM_PRICING_PROFILE_NOT_FOUND when no pricing profile has the id sent. ${SLOT_LOCK} Root admin only.`,
      operationId: 'autoAssignEventSlotPrices',
      params: SLOT_PARAMS,
      body: schemaRef('AutoAssignSportEventPricesRequest'),
      response: { 200: schemaRef('SportEventParticipantListResponse'), ...errors(401, 403, 404, 409, 422) },
    },
    handler: handler.autoAssignEventSlotPrices,
  });

  fastify.get('/:eventId/slots/:seasonSlotId/prices/preview', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Preview a sport event slot\'s prices',
      description: `What pricing the slot's active field with the values sent would charge its best and worst participant, on the curve autoAssignEventSlotPrices uses (#2107). A read: nothing is written, so a locked set may be previewed. 422 PRICING_CONFIG_INVALID for values the assignment would refuse. 404 EVENT_NOT_FOUND or SPORT_EVENT_SLOT_NOT_FOUND. ${SLOT_SET} 409 SLOT_HOLDS_NO_TIER_SET for a slot holding no set. Root admin only.`,
      operationId: 'previewEventSlotPrices',
      params: SLOT_PARAMS,
      querystring: schemaRef('SportEventPricePreviewQuery'),
      response: { 200: schemaRef('SportEventPricePreviewResponse'), ...errors(401, 403, 404, 409, 422) },
    },
    handler: handler.previewEventSlotPrices,
  });

  // --- Golf score corrections: the operations that write golf extension rows ---------------

  fastify.post('/:eventId/rounds/:roundNumber/golf-scores/preview', {
    ...write,
    changesNothing: true,
    schema: {
      tags: TAGS,
      summary: 'Preview a round of golf scores',
      description: 'Resolves each row against the event\'s field and reports what it would change. Writes nothing. 422 ROUND_BEYOND_SCHEDULE when the round is beyond the event\'s scheduled rounds. 422 EVENT_SCORING_FAMILY_MISMATCH when the event\'s sport is not scored by golf rounds (its scoring family is not stroke play). Root admin only.',
      operationId: 'previewEventGolfRoundScores',
      params: ROUND_PARAMS,
      body: schemaRef('GolfRoundScoreUploadRequest'),
      response: { 200: schemaRef('GolfRoundScorePreviewResponse'), ...errors(400, 401, 403, 404, 422) },
    },
    handler: handler.previewGolfRoundScores,
  });

  fastify.post('/:eventId/rounds/:roundNumber/golf-scores', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Apply a round of golf scores',
      description: `${TEST_EVENT_ONLY} ` + 'All or none; 422 ROUND_SCORE_ROWS_UNRESOLVED when any row does not resolve. 422 ROUND_THRU_BEYOND_HOLES when a row\'s holes completed are more than the round has (its slot\'s period count). 422 ROUND_BEYOND_SCHEDULE when the round is beyond the event\'s scheduled rounds. 422 EVENT_SCORING_FAMILY_MISMATCH when the event\'s sport is not scored by golf rounds (its scoring family is not stroke play). Refreshes standings. Returns the field. Root admin only.',
      operationId: 'applyEventGolfRoundScores',
      params: ROUND_PARAMS,
      body: schemaRef('GolfRoundScoreUploadRequest'),
      response: { 200: schemaRef('SportEventParticipantListResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.applyGolfRoundScores,
  });

  fastify.patch('/:eventId/rounds/:roundNumber/golf-scores/:sportEventParticipantId', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Correct one golfer\'s round',
      description: 'One golfer\'s round on a test or a synced event alike (#3284). Stores each value exactly as sent and derives none from another; omitted values keep what is stored. '
        + 'On a test event it is the admin\'s own result path, and `note` is null. On a synced event the round (strokes, to par, holes thru and status together) is a correction over the feed, or a fill where the feed sent none, which needs a `note` saying why: '
        + 'one override on the golfer\'s round, opened with the write. The score sync leaves the round standing, raising FEED_DISAGREES_WITH_OVERRIDE while the feed differs, until the feed agrees or the admin removes the override. '
        + '422 ADMIN_OVERRIDE_NOTE_REQUIRED for a synced event\'s round without a note; 409 ADMIN_OVERRIDE_SAME_AS_FEED for the round the golfer already holds. 409 ADMIN_OVERRIDE_REMOVE_TO_RESTORE for the feed\'s round a standing correction holds out: removing the correction writes it. 422 ROUND_VALUE_FEED_ONLY for `missedCut` or `completedAt` on a synced event: the feed states both. A round changed in a slot whose contests settled answers, in `entry`, the automatic Re-settle it is followed by and the one it left queued; 409 ADMIN_OVERRIDE_YEAR_CLOSED where every contest of that slot is in a championship year its league closed, writing nothing. 422 ROUND_THRU_BEYOND_HOLES when thru is more than the round\'s holes (its slot\'s period count). 422 ROUND_BEYOND_SCHEDULE when the round is beyond the event\'s scheduled rounds. 422 ROUND_VALUES_REQUIRED when the golfer has no stored round and the body omits strokes or scoreToPar; the server fills in neither. 422 EVENT_SCORING_FAMILY_MISMATCH when the event\'s sport is not scored by golf rounds (its scoring family is not stroke play). Refreshes standings. Root admin only.',
      operationId: 'updateEventParticipantGolfRoundScore',
      params: {
        type: 'object',
        required: ['eventId', 'roundNumber', 'sportEventParticipantId'],
        properties: { eventId: uuid, roundNumber: { type: 'integer', minimum: 1 }, sportEventParticipantId: uuid },
      },
      body: schemaRef('UpdateGolfRoundScoreRequest'),
      response: { 200: schemaRef('GolfRoundEntryResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.updateGolfRoundScore,
  });

  // --- Race results: the finishing order, which writes finish-position extension rows (#622) ---

  fastify.post('/:eventId/race-results/preview', {
    ...write,
    changesNothing: true,
    schema: {
      tags: TAGS,
      summary: 'Preview a race result',
      description: 'Resolves each row against the event\'s field and reports what applying it would change, with each row\'s error and the order\'s as a whole. Writes nothing. '
        + '422 EVENT_SCORING_FAMILY_MISMATCH when the event\'s sport is not scored by finishing place (its scoring family is not finish position). Root admin only.',
      operationId: 'previewEventRaceResults',
      params: EVENT_PARAMS,
      body: schemaRef('RaceResultUploadRequest'),
      response: { 200: schemaRef('RaceResultPreviewResponse'), ...errors(400, 401, 403, 404, 422) },
    },
    handler: handler.previewRaceResults,
  });

  fastify.put('/:eventId/race-results', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Apply a race result',
      description: `${TEST_EVENT_ONLY} ` + 'Stores each runner\'s result exactly as sent, all or none; runners not named keep theirs. The official flag is set on every result of the race. '
        + 'Writes each runner\'s standing: its place (a dead heat sharing one, shown "T2"), COMPLETE once it started, WITHDRAWN when it did not start. '
        + '422 RACE_RESULT_ROWS_INVALID when a row does not resolve to one runner or carries a row error; 422 RACE_RESULT_POSITIONS_INVALID when the places do not run 1, 2, 3 ... (a dead heat repeats a place and skips the next); '
        + '422 RACE_RESULT_FIELD_INCOMPLETE when an official result leaves an active runner without a result or a finisher without a place; 422 EVENT_SCORING_FAMILY_MISMATCH when the event\'s sport is not scored by finishing place. '
        + 'Returns the field. Root admin only.',
      operationId: 'applyEventRaceResults',
      params: EVENT_PARAMS,
      body: schemaRef('RaceResultUploadRequest'),
      response: { 200: schemaRef('SportEventParticipantListResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.applyRaceResults,
  });

  fastify.put('/:eventId/rounds/:roundNumber/race-results/:sportEventParticipantId', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Enter one runner\'s race result',
      description: 'One runner\'s result in the session played as the event\'s round (#3284): how its race ended and its place, entered whole and stored exactly as sent, on a test or a synced event alike. '
        + 'On a test event it is the admin\'s own result path, and `note` is null. On a synced event the result is a correction over the feed, or a fill where the feed has not placed the runner, which needs a `note` saying why: '
        + 'one override on the runner\'s result, opened with the write. The score sync leaves the result standing, raising FEED_DISAGREES_WITH_OVERRIDE while the feed differs, until the feed agrees or the admin removes the override. '
        + 'One runner at a time: no entry checks the whole finishing order, so a swap of two places is two entries. The race\'s official state is its Game\'s and is left as it stands. '
        + '422 ADMIN_OVERRIDE_NOTE_REQUIRED for a synced event\'s result without a note; 409 ADMIN_OVERRIDE_SAME_AS_FEED for the result the runner already holds; 409 ADMIN_OVERRIDE_REMOVE_TO_RESTORE for the feed\'s result a standing correction holds out: removing the correction writes it. '
        + 'A result changed in a slot whose contests settled answers, in `entry`, the automatic Re-settle it is followed by and the one it left queued; 409 ADMIN_OVERRIDE_YEAR_CLOSED where every contest of that slot is in a championship year its league closed, writing nothing. '
        + '422 RACE_RESULT_ROWS_INVALID for a place on a runner that did not finish. 404 EVENT_PARTICIPANT_NOT_FOUND for a runner with no result in that round. 422 EVENT_SCORING_FAMILY_MISMATCH when the event\'s sport is not scored by finishing place. Refreshes standings. Root admin only.',
      operationId: 'enterEventRaceResult',
      params: {
        type: 'object',
        required: ['eventId', 'roundNumber', 'sportEventParticipantId'],
        properties: { eventId: uuid, roundNumber: { type: 'integer', minimum: 1 }, sportEventParticipantId: uuid },
      },
      body: schemaRef('EnterRaceResultRequest'),
      response: { 200: schemaRef('RaceResultEntryResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.enterRaceResult,
  });

  fastify.put('/:eventId/games/:gameId/box-score', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Write a test Game\'s box score',
      description: `${TEST_EVENT_ONLY} ` + 'Writes each player\'s stat line for one Game of a test event (#2031), through the one box score writer the feed\'s lines go through: each player\'s stored stats in the Game become exactly the line sent, players not named keep theirs, and the Game\'s players are scored again. '
        + 'A line goes on the side its player plays, else the side the player\'s rows in the Game are already on, else its team\'s side. A change to a Game a settled contest picking players covers raises STATS_CHANGED_AFTER_SETTLEMENT for a root admin. '
        + 'All or none: 404 BOX_SCORE_GAME_NOT_FOUND for a Game not in the event; 422 BOX_SCORE_PLAYER_NOT_IN_LEAGUE for a player or team not in the event\'s league; 422 BOX_SCORE_TEAM_NOT_IN_GAME for a line whose team is not a side of the Game. Root admin only.',
      operationId: 'writeEventGameBoxScore',
      params: { type: 'object', required: ['eventId', 'gameId'], properties: { eventId: uuid, gameId: uuid } },
      body: schemaRef('GameBoxScoreRequest'),
      response: { 200: schemaRef('GameBoxScoreResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.writeGameBoxScore,
  });

  fastify.put('/:eventId/games/:gameId/players/:participantId/stats', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Enter a player\'s box score stats in a Game',
      description: 'A root admin\'s stats for one player in one Game, on a test or a real event alike (#3284): a list of stats with one note, written together through the one box score writer, and the Game\'s players scored again once. Each stat named takes the value sent; every other stat of the player\'s line keeps what is stored. '
        + 'On a test event they are the admin\'s own box score, and `note` is null. On a real event each stat is its own correction over the feed, or a fill of one the feed never sent, which needs a `note` saying why: one override per stat, opened with the write. '
        + 'The box score sync leaves each stat standing, raising FEED_DISAGREES_WITH_OVERRIDE while the feed differs, until the feed agrees or the admin removes the override, while the player\'s other stats follow the feed. '
        + 'The line goes on the side its player plays, else the side the player\'s rows in the Game are already on: 422 BOX_SCORE_PLAYER_NOT_IN_GAME for a player with no rows in the Game who is not a side of it, as the request names no team. '
        + '400 BAD_REQUEST for a stat named twice. 404 BOX_SCORE_GAME_NOT_FOUND for a Game not in the event. 422 BOX_SCORE_PLAYER_NOT_IN_LEAGUE for a player not in the event\'s league. 422 ADMIN_OVERRIDE_NOTE_REQUIRED for a real event\'s stats without a note; 409 ADMIN_OVERRIDE_SAME_AS_FEED for a stat the player already holds at that value; 409 ADMIN_OVERRIDE_REMOVE_TO_RESTORE for the feed\'s value a standing correction holds out: removing the correction writes it. '
        + 'A change in a slot whose contests settled answers, in `entry`, the automatic Re-settle it is followed by and the one it left queued; 409 ADMIN_OVERRIDE_YEAR_CLOSED where every contest of that slot is in a championship year its league closed, writing nothing. Root admin only.',
      operationId: 'enterEventGamePlayerStats',
      params: { type: 'object', required: ['eventId', 'gameId', 'participantId'], properties: { eventId: uuid, gameId: uuid, participantId: uuid } },
      body: schemaRef('PlayerGameStatsRequest'),
      response: { 200: schemaRef('PlayerGameStatsResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.enterGamePlayerStats,
  });

  // --- Bracket: an event's matches, for a sport that plays a bracket (#698) ---------------

  const BRACKET_NOT_A_BRACKET = 'SPORT_EVENT_NOT_BRACKET when the event\'s sport is not played as a bracket.';

  fastify.get('/:eventId/bracket', {
    access: { roles: [AccessRole.SIGNED_IN] },
    schema: {
      tags: TAGS,
      summary: 'Get a sport event\'s bracket',
      description: 'Every match of the event in match-number order, empty until the bracket is loaded. Any signed-in user may read a released event\'s bracket; a DRAFT event\'s is a root admin\'s only. '
        + `422 ${BRACKET_NOT_A_BRACKET}`,
      operationId: 'getEventBracket',
      params: EVENT_PARAMS,
      response: { 200: schemaRef('SportEventBracketResponse'), ...errors(401, 404, 422) },
    },
    handler: handler.getEventBracket,
  });

  fastify.get('/:eventId/squares-games', {
    access: { roles: [AccessRole.SIGNED_IN] },
    schema: {
      tags: TAGS,
      summary: 'List the games a squares contest can be played on',
      description: 'The event\'s Games a squares contest can be played on now: each a Game of a slot that takes squares, still to kick off, with no period score in, the final\'s first, then by kickoff. Create contest lists them, and creating a squares contest accepts only one of them. '
        + 'Any signed-in user may read a released event\'s; a DRAFT event\'s are a root admin\'s only. '
        + `422 ${BRACKET_NOT_A_BRACKET}`,
      operationId: 'listEventSquaresGames',
      params: EVENT_PARAMS,
      response: { 200: schemaRef('SquaresGameChoicesResponse'), ...errors(401, 404, 422) },
    },
    handler: handler.listEventSquaresGames,
  });

  fastify.put('/:eventId/bracket', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Load a sport event\'s bracket',
      description: `${TEST_EVENT_ONLY} ` + 'Replaces every match of the event with the matches sent, all or none. A side may be left empty while its team is not known; release needs the bracket complete. '
        + '409 SPORT_EVENT_BRACKET_LOCKED once the event is released. 422 BRACKET_INVALID, naming every problem, when a match number repeats within a round, a round is not the event\'s, a side names a field row the event lacks or one already named, '
        + 'a winner advances to a match that is missing or in an earlier round or to a side, games of one round feed each other in a circle, a winner advances to a side that names a team or that another match fills, or there is not exactly one final in the last round. '
        + `422 ${BRACKET_NOT_A_BRACKET} Returns the bracket. Root admin only.`,
      operationId: 'loadEventBracket',
      params: EVENT_PARAMS,
      body: schemaRef('LoadSportEventBracketRequest'),
      response: { 200: schemaRef('SportEventBracketResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.loadEventBracket,
  });

  fastify.get('/:eventId/slots/tiebreakers', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'List a sport event\'s slot tiebreaker games',
      description: 'Each slot the event covers, with its tiebreaker game (#2048): the one Game whose combined score every contest covering the slot guesses, '
        + 'chosen by the rule (the latest scheduled start, ties to the lower Game id) or by a root admin, and every Game played in the slot with whether it can be chosen now. '
        + 'A fixed number of reads however many slots and Games. 404 EVENT_NOT_FOUND. Root admin only.',
      operationId: 'listEventSlotTiebreakers',
      params: EVENT_PARAMS,
      response: { 200: schemaRef('SportEventSlotTiebreakersResponse'), ...errors(401, 403, 404) },
    },
    handler: handler.listEventSlotTiebreakers,
  });

  fastify.put('/:eventId/slots/:seasonSlotId/tiebreaker-game', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Choose a slot\'s tiebreaker game',
      description: 'A root admin chooses which of the slot\'s Games every contest covering it guesses the combined score of (#2048), on a synced or a test event alike. '
        + 'The choice and who made it are kept and logged, and the rule leaves it alone; once the slot locks the game is fixed, and a cancelled or moved game is replaced by the rule\'s choice with a finding. '
        + 'Choosing the game already chosen records the choice. 404 EVENT_NOT_FOUND, and SEASON_SLOT_NOT_FOUND for a slot the event does not cover. '
        + '422 TIEBREAKER_GAME_NOT_IN_SLOT for a Game played elsewhere, TIEBREAKER_GAME_NOT_ELIGIBLE for one cancelled, moved or with no start. '
        + '409 SEASON_SLOT_LOCK_PASSED once the slot\'s lock has passed, its game then fixed (#3078), and TIEBREAKER_GAME_STARTED once the slot\'s game, or the one asked for, has started. Root admin only.',
      operationId: 'chooseEventSlotTiebreakerGame',
      params: {
        type: 'object',
        required: ['eventId', 'seasonSlotId'],
        properties: { eventId: uuid, seasonSlotId: uuid },
      },
      body: schemaRef('ChooseSlotTiebreakerGameRequest'),
      response: { 200: schemaRef('SportEventSlotTiebreakerResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.chooseEventSlotTiebreakerGame,
  });

  fastify.get('/season-slots/:seasonSlotId/bracket-seats', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Get a Season slot\'s bracket seats',
      description: 'The bracket seats on one Season slot (#2053), whether or not an event plays it yet: each seat\'s seed group, seed, match and team, and every team of the Season, which the seats are set from. '
        + 'A league whose feed sends no seeds has its seats set here before its postseason event exists, '
        + 'and a bye seat can take a team before the team plays. Empty for a slot with no seats. A fixed number of reads however many seats and teams. 404 SEASON_SLOT_NOT_FOUND. Root admin only.',
      operationId: 'getSeasonSlotBracketSeats',
      params: {
        type: 'object',
        required: ['seasonSlotId'],
        properties: { seasonSlotId: uuid },
      },
      response: { 200: schemaRef('SeasonSlotBracketSeatsResponse'), ...errors(401, 403, 404) },
    },
    handler: handler.getSeasonSlotBracketSeats,
  });

  fastify.put('/season-slots/:seasonSlotId/bracket-seats', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Set a Season slot\'s bracket seats',
      description: 'A root admin sets seats on one Season slot from the published bracket (#2053), all or none, before or after an event plays it: each to one of the Season\'s `teams`, or empty. '
        + 'The same save may name seed groups of the slot\'s competition this Season (10h.2f, `seedGroupNames`, #3132), written first in the one transaction: a March Madness region\'s name from the committee\'s bracket ("East"), or a women\'s regional\'s host city. Only a group that takes a name each Season (`namedPerSeason`) takes one; a seated event\'s SEATS_FILLED ready check waits for every such name. A name can be corrected at any time, release included (send names without `seats`): every match read shows the new name at once, since nothing copies it. A null name clears it; groups left out keep theirs. '
        + 'Seats left out keep their team. The events sync places a series in the slot of the match its teams hold, so setting the first round\'s seats lets the postseason\'s event be made. '
        + 'Where an event plays the slot, its field rows are read with the seats\' seeds (a seat is a seed\'s one home) and its BRACKET_SEATS_EMPTY finding follows. The change and who made it are logged. '
        + '404 as the read. 409 SPORT_EVENT_BRACKET_LOCKED once the event playing the slot is released. 422 BRACKET_SEAT_NOT_IN_SLOT for a seat of another slot, BRACKET_SEAT_TEAM_NOT_IN_SEASON for a team that is not one of the Season\'s, '
        + 'BRACKET_SEAT_TEAM_NOT_IN_GROUP for a team outside the seat\'s conference, BRACKET_SEAT_TEAM_TAKEN for a team that would hold two of the competition\'s seats, BRACKET_SEAT_FED_BY_PLAY_IN for a team on a seat a play-in link fills, '
        + 'BRACKET_SEATS_SET_IN_FUTURE for a `teamsSetAt` after now, SEED_GROUP_LISTED_TWICE, SEED_GROUP_NOT_IN_COMPETITION, SEED_GROUP_NOT_NAMED_PER_SEASON for a group whose name holds every Season. A refused part leaves nothing written. Root admin only.',
      operationId: 'setSeasonSlotBracketSeats',
      params: {
        type: 'object',
        required: ['seasonSlotId'],
        properties: { seasonSlotId: uuid },
      },
      body: schemaRef('SetSeasonSlotBracketSeatsRequest'),
      response: { 200: schemaRef('SeasonSlotBracketSeatsResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.setSeasonSlotBracketSeats,
  });

  fastify.put('/season-slots/:seasonSlotId/play-in-links', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Set where a play-in slot\'s matches send their winners and losers',
      description: 'A root admin sets a PLAY_IN Season slot\'s links for its Season (10h.2f.2), replacing them all or none: where each play-in match\'s winner goes (a main-round seat, such as a First Four winner\'s round-of-64 seat, or a side of another play-in match) and where its loser goes (only another play-in match). '
        + 'Set with the seats from the published bracket. A seat a link fills holds no team of its own (422 BRACKET_SEAT_FED_BY_PLAY_IN on the seat PUT); its team arrives by the link. A link can be corrected until its match has a result: where an event plays the slot and its bracket is stored, each changed match\'s winner and loser columns are rewired in the same transaction. '
        + 'Where an event plays the slot, its BRACKET_SEATS_EMPTY finding follows: a main-round seat a play-in fills stops holding release once that play-in\'s teams are all seated. The change and who made it are logged. One statement per link and per match rewired. '
        + '404 SEASON_SLOT_NOT_FOUND. 409 SPORT_EVENT_BRACKET_LOCKED for a released event whose stored bracket has no match a new link fills. 422 PLAY_IN_DECIDED for a change to a match with a result, PLAY_IN_LINK_SLOT_NOT_PLAY_IN, PLAY_IN_LINK_TARGET_INVALID (not exactly one target, or a loser to a seat), '
        + 'PLAY_IN_LINK_LISTED_TWICE, PLAY_IN_LINK_MATCH_NOT_IN_SLOT, PLAY_IN_LINK_SEAT_NOT_MAIN_ROUND (not a main-round seat of the Season competition that starts in a match), PLAY_IN_LINK_SEAT_TAKEN (the seat holds a team), '
        + 'PLAY_IN_LINK_SIDE_NOT_OPEN (a seated side, or the source match\'s own), PLAY_IN_LINK_TARGET_TAKEN (two links fill one place, or another play-in slot\'s link fills the seat), PLAY_IN_LINK_CYCLE. Root admin only.',
      operationId: 'setSeasonSlotPlayInLinks',
      params: {
        type: 'object',
        required: ['seasonSlotId'],
        properties: { seasonSlotId: uuid },
      },
      body: schemaRef('SetSeasonSlotPlayInLinksRequest'),
      response: { 200: schemaRef('SeasonSlotBracketSeatsResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.setSeasonSlotPlayInLinks,
  });

  fastify.get('/season-slots/:seasonSlotId/seed-groups', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Get a Season slot\'s seed groups and their names this Season',
      description: 'Every seed group of the slot\'s competition (10h.2f), in bracket order: its code, its own name, whether it takes a name each Season, and that name. A fixed number of reads however many groups. 404 SEASON_SLOT_NOT_FOUND. Root admin only.',
      operationId: 'getSeasonSeedGroups',
      params: {
        type: 'object',
        required: ['seasonSlotId'],
        properties: { seasonSlotId: uuid },
      },
      response: { 200: schemaRef('SeasonSeedGroupListResponse'), ...errors(401, 403, 404) },
    },
    handler: handler.getSeasonSeedGroups,
  });

  fastify.put('/seasons/:sportLeagueSeasonId/teams', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Set a Season\'s teams',
      description: 'A root admin sets teams of a Season, each in one of its league\'s conferences and optionally a division of it (10h.2c.5), all or none: '
        + 'the teams a bracket seat can hold. The team sync writes them for a synced league, and its next run wins over this write there; this is how test data, which no sync fills, gets them before its seats are set. '
        + 'Teams left out keep their rows; a team listed again moves to the conference and division given. Answers every team of the Season, by name. The change and who made it are logged. '
        + 'A fixed number of statements however many teams, but one per team moved. 404 SPORT_LEAGUE_SEASON_NOT_FOUND. '
        + '422 SEASON_TEAM_LISTED_TWICE, SEASON_TEAM_NOT_IN_LEAGUE for a participant that is not one of the league\'s teams, SEASON_TEAM_CONFERENCE_NOT_IN_LEAGUE, SEASON_TEAM_DIVISION_NOT_IN_CONFERENCE. Root admin only.',
      operationId: 'setSeasonTeams',
      params: {
        type: 'object',
        required: ['sportLeagueSeasonId'],
        properties: { sportLeagueSeasonId: uuid },
      },
      body: schemaRef('SetSeasonTeamsRequest'),
      response: { 200: schemaRef('SeasonTeamListResponse'), ...errors(400, 401, 403, 404, 422) },
    },
    handler: handler.setSeasonTeams,
  });

  fastify.post('/season-slots/:seasonSlotId/bracket-seats/provider-seeds', {
    ...write,
    // Reads the provider before its own unit of work opens: nothing leaves the process inside one (#3005).
    config: { unitOfWork: 'own' },
    schema: {
      tags: TAGS,
      summary: 'Load a Season slot\'s bracket seats from the provider\'s seeds',
      description: 'A root admin loads one Season slot\'s seats from the playoff seeds the league\'s provider sends (#2182), with one read of the provider, through the same all-or-none write as the PUT, and answers the seats as the PUT does for review. '
        + 'Each seeded team takes the slot\'s seat with its seed in its group; a seat the provider seeds nowhere keeps its team. A seed whose team is not one of the Season\'s, or that fits no seat or more than one, is left for the admin to key in. Corrections go through the PUT. '
        + 'Nothing seeds a seat on its own: the provider is read only here. The change and who made it are logged. '
        + '404 SEASON_SLOT_NOT_FOUND, or PROVIDER_NOT_FOUND when the league\'s provider is not running here. 409 SPORT_EVENT_BRACKET_LOCKED once the event playing the slot is released. '
        + '422 PROVIDER_PLAYOFF_SEEDS_NOT_SENT when the league\'s provider sends no seeds (`providerSeeds` NOT_SENT), SPORT_LEAGUE_NOT_SYNCED for a league with no selected provider, SPORT_LEAGUE_SEASON_NOT_MAPPED for a Season the provider has no id for, '
        + 'PROVIDER_LEAGUE_REFUSED when the provider\'s plan refuses the read, PROVIDER_LEAGUE_UNKNOWN when the provider does not read the league. Root admin only.',
      operationId: 'loadSeasonSlotProviderSeeds',
      params: {
        type: 'object',
        required: ['seasonSlotId'],
        properties: { seasonSlotId: uuid },
      },
      response: { 200: schemaRef('SeasonSlotBracketSeatsResponse'), ...errors(401, 403, 404, 409, 422) },
    },
    handler: handler.loadSeasonSlotProviderSeeds,
  });

  fastify.get('/season-slots/:seasonSlotId/games', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Get a Season slot\'s confirmed games',
      description: 'The games a root admin confirmed on one Season slot (#2349), with every game of the Season\'s feed that names no place of its own (a bowl, a conference title game), read from the provider now: '
        + 'each with its start, its teams, the slot it is confirmed on, and whether this slot\'s window proposes it. A game with no code is placed only by confirmation, never by its date, so these are what a root admin chooses from. '
        + 'A slot its provider places by code or seat is not `confirmable` and lists no games. 404 SEASON_SLOT_NOT_FOUND; 422 SPORT_LEAGUE_SEASON_NOT_MAPPED when the provider has no id for the Season, '
        + 'and PROVIDER_LEAGUE_REFUSED or PROVIDER_LEAGUE_UNKNOWN as the events sync. Root admin only.',
      operationId: 'getSeasonSlotGames',
      params: {
        type: 'object',
        required: ['seasonSlotId'],
        properties: { seasonSlotId: uuid },
      },
      response: { 200: schemaRef('SeasonSlotGamesResponse'), ...errors(401, 403, 404, 422) },
    },
    handler: handler.getSeasonSlotGames,
  });

  fastify.get('/:eventId/unplaced-games', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Get an event\'s unplaced provider games',
      description: 'The games the event\'s provider lists that no match of its bracket holds (#3737), read from the provider at request time as the field sync reads them, with nothing written: '
        + 'each with its round, its two teams (the provider\'s id, and the name where the team is on the event\'s field) and why it is unplaced. These are what the event\'s GAMES_UNPLACED finding is about; '
        + 'the field sync raises it while this lists any game and resolves it once it lists none. A reseeded round the provider pairs as the reseed does is not listed, as the next field sync places it, and nor is a round still waiting on the round before. '
        + '404 SPORT_EVENT_NOT_FOUND; 422 SPORT_LEAGUE_NOT_SYNCED for an event no provider syncs the field of; 404 PROVIDER_NOT_FOUND when that provider does not run here; 422 PROVIDER_LEAGUE_REFUSED or PROVIDER_LEAGUE_UNKNOWN as the field sync. Root admin only.',
      operationId: 'getSportEventUnplacedGames',
      params: EVENT_PARAMS,
      response: { 200: schemaRef('SportEventUnplacedGamesResponse'), ...errors(401, 403, 404, 422) },
    },
    handler: handler.getSportEventUnplacedGames,
  });

  fastify.put('/season-slots/:seasonSlotId/games', {
    ...write,
    // Reads the provider before its own unit of work opens: nothing leaves the process inside one (#3005).
    config: { unitOfWork: 'own' },
    schema: {
      tags: TAGS,
      summary: 'Confirm a Season slot\'s games',
      description: 'A root admin confirms the games one Season slot holds (#2349), from the published bowl and title-game schedule, by hand or through the skill: the slot keeps exactly `gameIds`, and a listed game confirmed on another slot moves here. '
        + 'The next events sync (or Sync now) places exactly these games and makes or keeps the slot\'s event; its field sync then makes the event\'s Matches from them. The sync never moves a confirmed game: a playoff slot that later seats its teams raises a GAME_PLACEMENT_CONFLICT finding instead. '
        + 'The change and who made it are logged. 404 and 422 as the read. 409 SEASON_SLOT_TAKES_NO_CONFIRMED_GAMES for a slot its provider places by code or seat, SPORT_EVENT_GAMES_LOCKED once the event playing the slot is released, or when a listed game is confirmed on another slot whose event is released (nothing changes). '
        + '422 SEASON_SLOT_GAME_NOT_IN_FEED for an id that is not one of the Season\'s feed games with no place of its own. Root admin only.',
      operationId: 'setSeasonSlotGames',
      params: {
        type: 'object',
        required: ['seasonSlotId'],
        properties: { seasonSlotId: uuid },
      },
      body: schemaRef('SetSeasonSlotGamesRequest'),
      response: { 200: schemaRef('SeasonSlotGamesResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.setSeasonSlotGames,
  });

  fastify.patch('/season-slots/:seasonSlotId/window', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Set a Season slot\'s date window',
      description: 'A root admin sets the date window of one Season slot its league\'s selected provider places by date window (#2149, the Season read\'s `placedByWindow`), from the league\'s published schedule: '
        + 'from (inclusive), to (exclusive), and whether it is the published dates (CONFIRMED) or a best guess (TENTATIVE). The three parts are written together. '
        + 'The next events sync places the slot\'s games by it, and once it is CONFIRMED resolves the slot\'s SLOT_DATES_NEEDED finding; the write runs no sync. '
        + 'The change and who made it are logged. 404 SEASON_SLOT_NOT_FOUND; 409 SEASON_SLOT_TAKES_NO_WINDOW for a slot not placed by date window, and SEASON_SLOT_WINDOW_LOCKED once the slot has completed; '
        + '422 SEASON_SLOT_WINDOW_INVALID when it does not end after it starts, and SEASON_SLOT_WINDOW_OVERLAPS when it overlaps the window of another date-window slot of the same Season competition (the sync places a game in the first window holding it). Root admin only.',
      operationId: 'setSeasonSlotWindow',
      params: {
        type: 'object',
        required: ['seasonSlotId'],
        properties: { seasonSlotId: uuid },
      },
      body: schemaRef('SetSeasonSlotWindowRequest'),
      response: { 200: schemaRef('SeasonSlotWindowResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.setSeasonSlotWindow,
  });

  const SLOT_START_REFUSALS = '404 SEASON_SLOT_NOT_FOUND. 409 SEASON_SLOT_START_TEST_SLOT for a test slot, whose dates are set with it; 409 SEASON_SLOT_START_GAMES_PLACED once a Game is placed in it, whose kickoff is entered instead (enterGameKickoff); '
    + '409 SEASON_SLOT_START_NOT_SCHEDULED once it is under way, finished or cancelled; 409 SEASON_SLOT_START_FED when its feed sent its start with a time; 409 ADMIN_OVERRIDE_SAME_AS_FEED for the start it already has.';

  fastify.get('/season-slots/:seasonSlotId/start', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Preview entering a Season slot\'s start',
      description: 'What entering `startsAt` as the slot\'s start would do (#3498), for the confirm, by the same function the entry answers with: how many contests run on the slot\'s event and when the slot then locks, and whether that is at once. '
        + `Saves nothing. ${SLOT_START_REFUSALS} Root admin only.`,
      operationId: 'previewSeasonSlotStart',
      params: { type: 'object', required: ['seasonSlotId'], properties: { seasonSlotId: uuid } },
      querystring: { type: 'object', required: ['startsAt'], properties: { startsAt: { type: 'string', format: 'date-time', description: 'The start to preview, a time of day.' } } },
      response: { 200: schemaRef('SeasonSlotStartConsequenceDto'), ...errors(400, 401, 403, 404, 409) },
    },
    handler: handler.previewSeasonSlotStart,
  });

  fastify.put('/season-slots/:seasonSlotId/start', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Enter a Season slot\'s missing start',
      description: 'An admin\'s fill (#3498, #3281) for a synced Season slot whose feed has sent no start, or its day only, and which has no Game to carry a kickoff, such as a golf tournament before its first results: '
        + 'the START_TIME_MISSING finding\'s ENTER_SLOT_START action, with a `note` saying why. The start is written through the slot\'s one start writer, its locks follow in the same write, and an override on the slot records who entered it, when and why. '
        + 'The sync keeps the entered start where the feed sends none or a day only; the feed\'s first timed start, or a placed Game\'s timed kickoff, replaces it and closes the override, raising ADMIN_FILL_REPLACED when it differs. Entering it again replaces the entry. '
        + `${SLOT_START_REFUSALS} Returns the start and what it did. Root admin only.`,
      operationId: 'enterSeasonSlotStart',
      params: { type: 'object', required: ['seasonSlotId'], properties: { seasonSlotId: uuid } },
      body: schemaRef('EnterSeasonSlotStartRequest'),
      response: { 200: schemaRef('SeasonSlotStartResponse'), ...errors(400, 401, 403, 404, 409) },
    },
    handler: handler.enterSeasonSlotStart,
  });

  fastify.get('/:eventId/slots/:seasonSlotId/status-moves', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'List a slot\'s status moves, each with what it will do',
      description: 'The statuses a root admin may set one of the event\'s slots to now (setEventSlotStatus), each with its consequence, for the confirm (#3300): '
        + 'the contests it takes live or settles and the leagues they are in, those that go Final and whose leagues are emailed, the status the event takes, and whether it can be undone. '
        + 'The same statuses as the slot\'s allowedStatusMoves, in the same order; none once the slot is COMPLETED or CANCELLED. '
        + 'setEventSlotStatus answers the same consequence for the move it made, worked out by the same function. Counts only, a fixed number of reads however many contests cover the slot. Changes nothing, and grants nothing: the move checks again when it writes. '
        + '404 EVENT_NOT_FOUND, and SEASON_SLOT_NOT_FOUND for a slot the event does not cover. Root admin only.',
      operationId: 'listEventSlotStatusMoves',
      params: {
        type: 'object',
        required: ['eventId', 'seasonSlotId'],
        properties: { eventId: uuid, seasonSlotId: uuid },
      },
      response: { 200: schemaRef('SlotStatusMovesResponse'), ...errors(400, 401, 403, 404) },
    },
    handler: handler.listEventSlotStatusMoves,
  });

  fastify.post('/:eventId/slots/:seasonSlotId/status', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Set a slot\'s status',
      description: 'A root admin starts, completes or cancels one of the event\'s slots by hand (#2013), on a synced or a test event alike: to one of the slot\'s allowedStatusMoves. '
        + 'The slot keeps who set it and when. Its follow-ups are written with it, as when its Matches move it: the event\'s status refresh and its contests going live. '
        + 'The event then takes the status its slots give it in this request, its automatic lifecycle on or off (a draft stays a draft). The answer is what the move did, the consequence listEventSlotStatusMoves offered for it (#3300); the event as it stands after is read through getEvent. '
        + 'A slot set IN_PROGRESS goes back to SCHEDULED on the next refresh of its Matches if none has started, but the event and the contests it took live stay live; COMPLETED and CANCELLED are final. '
        + 'Setting the status it already has changes nothing. 404 EVENT_NOT_FOUND, and SEASON_SLOT_NOT_FOUND for a slot the event does not cover. '
        + '409 SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED for a status not in its allowedStatusMoves, or when the slot moved elsewhere while this ran. Root admin only.',
      operationId: 'setEventSlotStatus',
      params: {
        type: 'object',
        required: ['eventId', 'seasonSlotId'],
        properties: { eventId: uuid, seasonSlotId: uuid },
      },
      body: schemaRef('SetSeasonSlotStatusRequest'),
      response: { 200: schemaRef('SetSlotStatusResponse'), ...errors(400, 401, 403, 404, 409) },
    },
    handler: handler.setEventSlotStatus,
  });

  const RESETTLE_PARAMS = {
    type: 'object',
    required: ['eventId', 'seasonSlotId'],
    properties: { eventId: uuid, seasonSlotId: uuid },
  } as const;

  fastify.get('/:eventId/slots/:seasonSlotId/resettle', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Preview a slot\'s Re-settle',
      description: 'What a Re-settle of one of the event\'s slots will do (18.B, #3300), for the root admin\'s confirm: how many contests it settles again and how many '
        + 'stand because their league closed the championship year, with the leagues they are in, counted by the filter the Re-settle\'s job lists them by; '
        + 'and whether the slot can be re-settled. Counts only: no contest or league is named. Changes nothing. A fixed number of reads however many contests. '
        + '404 EVENT_NOT_FOUND, and SEASON_SLOT_NOT_FOUND for a slot the event does not cover. Root admin only.',
      operationId: 'previewEventSlotResettle',
      params: RESETTLE_PARAMS,
      response: { 200: schemaRef('SlotResettlePreviewResponse'), ...errors(401, 403, 404) },
    },
    handler: handler.previewEventSlotResettle,
  });

  fastify.post('/:eventId/slots/:seasonSlotId/resettle', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Re-settle a slot',
      description: 'A root admin re-settles one of the event\'s COMPLETED slots after a result in it was corrected (18.B): every contest covering it is settled again '
        + 'from its results as they now stand, completed ones included, its standings, totals and championship finishes rewritten through the one settlement path, '
        + 'and its league\'s commissioners are told "Results corrected". A contest in a championship year its league has closed is skipped (yearClosed). '
        + 'The Re-settle is recorded with the root admin and the contests it changes, and runs in background jobs; once every contest is settled again, '
        + 'the slot\'s open findings that Re-settle corrects resolve. The answer is what it does, as previewEventSlotResettle offered it: counts only. '
        + '404 EVENT_NOT_FOUND, and SEASON_SLOT_NOT_FOUND for a slot the event does not cover. 409 SEASON_SLOT_NOT_COMPLETED for a slot not COMPLETED, '
        + 'and CHAMPIONSHIP_YEAR_CLOSED when every contest covering it is in a closed year. Root admin only.',
      operationId: 'resettleEventSlot',
      params: RESETTLE_PARAMS,
      response: { 200: schemaRef('SlotResettleResponse'), ...errors(401, 403, 404, 409) },
    },
    handler: handler.resettleEventSlot,
  });

  fastify.patch('/:eventId/bracket/rounds/:roundNumber/matches/:matchNumber', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Edit one match of a sport event\'s bracket',
      description: `${TEST_EVENT_ONLY} ` + 'Values left out keep what is stored. The time and site can change at any point; the sides only until release (409 SPORT_EVENT_BRACKET_LOCKED). '
        + 'The spread is set through setMatchSpread. '
        + '422 BRACKET_INVALID when a side would name a field row the event lacks or one another match names, a side an earlier match\'s winner fills, or both sides one team. '
        + `404 BRACKET_MATCH_NOT_FOUND for a round and match number the bracket lacks. 422 ${BRACKET_NOT_A_BRACKET} Root admin only.`,
      operationId: 'updateEventBracketMatch',
      params: {
        type: 'object',
        required: ['eventId', 'roundNumber', 'matchNumber'],
        properties: { eventId: uuid, roundNumber: { type: 'integer', minimum: 1 }, matchNumber: { type: 'integer', minimum: 1 } },
      },
      body: schemaRef('UpdateSportEventRoundMatchRequest'),
      response: { 200: schemaRef('SportEventRoundMatchResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.updateEventBracketMatch,
  });

  fastify.put('/:eventId/bracket/rounds/:roundNumber/matches/:matchNumber/spread', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Set or clear a game\'s spread',
      description: 'A game\'s points spread on side 1 (#720, #3673), the one route that writes it, the same on every event (loaded from documents, synced, or built by hand) and in every league. '
        + 'No feed of ours sends a spread, so the value sent is the value: a plain entry, with no override and no note. A pool scored against the spread reads it. '
        + 'It can change freely until release; after release only while no entry has picked the game (409 MATCH_SPREAD_LOCKED), and never cleared (422 MATCH_SPREAD_REQUIRED). The same spread sent again changes nothing. '
        + '400 BAD_REQUEST for a spread that is not a half point between -99.5 and 99.5. 404 EVENT_NOT_FOUND. '
        + `404 BRACKET_MATCH_NOT_FOUND for a round and match number the event lacks. 422 ${BRACKET_NOT_A_BRACKET} Returns the match. Root admin only.`,
      operationId: 'setMatchSpread',
      params: {
        type: 'object',
        required: ['eventId', 'roundNumber', 'matchNumber'],
        properties: { eventId: uuid, roundNumber: { type: 'integer', minimum: 1 }, matchNumber: { type: 'integer', minimum: 1 } },
      },
      body: schemaRef('SetMatchSpreadRequest'),
      response: { 200: schemaRef('SportEventRoundMatchResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.setMatchSpread,
  });

  const MATCH_PARAMS = {
    type: 'object',
    required: ['eventId', 'roundNumber', 'matchNumber'],
    properties: { eventId: uuid, roundNumber: { type: 'integer', minimum: 1 }, matchNumber: { type: 'integer', minimum: 1 } },
  } as const;
  const MATCH_RESULT_LOCKED = '409 SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED once the match its winner advanced to has a result or a period score.';

  fastify.put('/:eventId/bracket/rounds/:roundNumber/matches/:matchNumber/result', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Enter a match\'s result',
      description: `${TEST_EVENT_ONLY} ` + 'Completes the match with its winner and scores, puts the winner on the side of the match it advances to, and rewrites every team\'s event standing from the bracket (the champion 1, a team that lost ELIMINATED). A week of games that forms no bracket ranks no team: a team is COMPLETE once its game is played or cancelled. A game of such a week can end in a tie (#792): a null winnerSideNumber with each side\'s score level. '
        + 'Re-sending a match\'s result changes it. 409 SPORT_EVENT_NOT_RELEASED for a draft. 404 BRACKET_MATCH_NOT_FOUND. 409 MATCH_CANCELLED for a cancelled game. 422 MATCH_SIDES_NOT_SET while a side waits for an earlier winner. '
        + 'A bracket match level after extra time, in a sport settled by shoot-out, takes both shoot-out scores and the winner\'s is the higher; they are kept apart from the match score. '
        + 'A match that ended early says how (ending): after a RETIREMENT or DEFAULT the winner\'s score may be the lower, and a WALKOVER has no scores; its winner wins in full. '
        + '422 MATCH_RESULT_INVALID for one score without the other, a winner without the higher score in a match played to its end, a tie without level scores, a tie in a bracket match, shoot-out scores on a match that is not a level bracket match of such a sport, a tie or shoot-out that ended early, or a walkover with scores or period scores. '
        + `${MATCH_RESULT_LOCKED} 422 ${BRACKET_NOT_A_BRACKET} Returns the bracket. Root admin only.`,
      operationId: 'recordEventMatchResult',
      params: MATCH_PARAMS,
      body: schemaRef('RecordSportEventRoundMatchResultRequest'),
      response: { 200: schemaRef('SportEventBracketResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.recordEventMatchResult,
  });

  fastify.put('/:eventId/bracket/rounds/:roundNumber/matches/:matchNumber/games/:gameNumber', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Write a test series\' Game',
      description: `${TEST_EVENT_ONLY} ` + 'Creates or corrects one Game of a test event\'s best-of series or two-legged tie (#2031): its time, its status and each side\'s score and home or away, all as sent, through the feed\'s own Game write. A decided Game is decided for the boards and contests that wait on it, as a fed one is. '
        + 'The series\' result stays the match result route\'s and is never worked out from its Games. 404 BRACKET_MATCH_NOT_FOUND. '
        + '422 TEST_SERIES_GAME_INVALID for a single-game match (its Game 1 is the result route\'s), a game number past the slot\'s series length, a Game whose one before it is not there yet, a completion time sent with any status but COMPLETED or missing with it, a side that is not the match\'s, or a new time for a Game already made. Root admin only.',
      operationId: 'writeTestSeriesGame',
      params: {
        type: 'object',
        required: ['eventId', 'roundNumber', 'matchNumber', 'gameNumber'],
        properties: { eventId: uuid, roundNumber: { type: 'integer', minimum: 1 }, matchNumber: { type: 'integer', minimum: 1 }, gameNumber: { type: 'integer', minimum: 1 } },
      },
      body: schemaRef('TestSeriesGameRequest'),
      response: { 200: schemaRef('TestSeriesGameResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.writeTestSeriesGame,
  });

  fastify.put('/:eventId/games/:gameId/sides/:sideNumber/line', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Save one side\'s line in a game: its periods, its final score, or both',
      description: 'One side\'s periods of play and final score in one Game (#3284), saved together with one note, each left out keeping what is stored. The periods are the side\'s own points in each period, '
        + 'and replace the side\'s whole set; the final goes where the feed\'s goes (a decided single game\'s through its result, with every check of a result, the winner the one its scores name). '
        + 'Nothing is worked out from another value: a final the periods do not add up to is saved as sent. On a test event it is the admin\'s own result path, and `note` is null. '
        + 'On a synced event each value sent is a correction over the feed (or a fill where the feed sent none), which needs a `note` saying why: the side\'s set of periods and its final each take their own override on the side, '
        + 'opened with the values in one unit of work. The scores sync leaves each value standing, raising FEED_DISAGREES_WITH_OVERRIDE while the feed differs, until the feed agrees or the admin removes the override. '
        + 'A change to a decided Game whose slot has settled raises RESULT_CHANGED_AFTER_SETTLEMENT, as the feed\'s does. '
        + '400 BAD_REQUEST for a line that sends neither value. 404 EVENT_NOT_FOUND. 409 SPORT_EVENT_NOT_RELEASED for a draft that plays a bracket (a draft of rounds of games takes it, as it takes the feed\'s). 409 SPORT_EVENT_TAKES_NO_SCORES for a cancelled event; a completed event takes it past its correction window too, since that window bounds the feed, not a root admin (#3798). 404 BRACKET_MATCH_NOT_FOUND for a Game not in the event, or a side it does not have. '
        + '422 MATCH_SIDES_NOT_SET while a side waits for its team. 409 MATCH_CANCELLED for a cancelled game. 422 MATCH_PERIOD_INVALID for periods on a game whose slot keeps no score by period, a walkover, '
        + 'a period of regulation past the slot\'s count, or a period sent twice. 409 GAME_NOT_UNDER_WAY for a final on a Game not yet played. 422 MATCH_RESULT_INVALID for a decided single game\'s final its result refuses, or a series Game\'s final that leaves the series more decided games than it can have. '
        + 'A series Game\'s final counts the series again: a series it decides, or whose winner it changes, takes that result in the same write; 409 SERIES_RESULT_REOPENS where a decided series would be left with no winner. '
        + '409 SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED for a final that changes the winner once the next match has a result or a period score. '
        + '422 ADMIN_OVERRIDE_NOTE_REQUIRED on a synced event with no note. 409 ADMIN_OVERRIDE_SAME_AS_FEED when a value sent is the one the side already holds, and nothing is written. '
        + '409 ADMIN_OVERRIDE_YEAR_CLOSED where the Game\'s settled slot reaches only contests of a championship year their league closed, writing nothing. '
        + `422 ${BRACKET_NOT_A_BRACKET} Returns the bracket, and in \`entry\` the automatic Re-settle the change is followed by and the one it left queued (null on a test event). Root admin only.`,
      operationId: 'saveGameSideLine',
      params: {
        type: 'object',
        required: ['eventId', 'gameId', 'sideNumber'],
        properties: { eventId: uuid, gameId: uuid, sideNumber: { type: 'integer', minimum: 1 } },
      },
      body: schemaRef('SaveGameSideLineRequest'),
      response: { 200: schemaRef('SaveGameSideLineResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.saveGameSideLine,
  });

  fastify.get('/:eventId/slots/:seasonSlotId/lock', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Read what a root admin may do with a Season slot\'s lock',
      description: 'The Season slot\'s lock (#3080, epic #3074), whether a root admin may set it by hand now and no later than when, and clear the one they set, with why not or what the clear would do, by the same rules setLock and clearLock refuse and answer by: what a confirm shows before the admin takes it. '
        + 'Until #3637 adds the time-asked read with its web caller, a set\'s consequence (whom its lock-moved email tells) is answered by the set itself, from the same call its notice uses; a clear\'s is answered here. '
        + 'A read: it changes nothing. 404 EVENT_NOT_FOUND; 404 LOCK_SLOT_NOT_FOUND for a slot the event does not play. Root admin only.',
      operationId: 'getSeasonSlotLockOptions',
      params: SLOT_PARAMS,
      response: { 200: schemaRef('AdminLockOptionsResponse'), ...errors(400, 401, 403, 404) },
    },
    handler: handler.getSeasonSlotLockOptions,
  });

  fastify.put('/:eventId/slots/:seasonSlotId/lock', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Set a Season slot\'s lock by hand',
      description: 'A root admin sets when entries close on one Season slot the event plays (#3080, epic #3074), for a week its league\'s lock profile does not fit (a Thanksgiving week\'s Wednesday game, a golf week\'s first tee time): Upcoming starts\' ADJUST_LOCK action. The slot\'s lock caps the week\'s entries; each Game keeps its own lock for its picks. '
        + 'A lock is moved by hand only while it has not passed (409 LOCK_PASSED), on a row that takes one (409 LOCK_NOT_TAKEN), to a time still ahead (422 LOCK_NOT_AHEAD) and no later than the lock its fed start gives (422 LOCK_AFTER_START): a fed start that gives an earlier lock wins, so nobody picks after it. '
        + 'A feed move never moves the hand-set lock later, nor does a date window\'s fallback. '
        + 'The event\'s other locks are worked out again with it, in the same write (a Game\'s lock moves its slot\'s); a lock that moved raises CONTEST_LOCKS_MOVED, so contests go live at it and each open or live contest whose close moved is emailed (the lock-moved notice). '
        + 'The move, who made it and the lock it replaced are logged. Answers its consequence; read the locks again through Upcoming starts. '
        + '404 EVENT_NOT_FOUND; 404 LOCK_SLOT_NOT_FOUND for a slot the event does not play. Root admin only.',
      operationId: 'setSeasonSlotLock',
      params: SLOT_PARAMS,
      body: schemaRef('SetLockRequest'),
      response: { 200: schemaRef('LockMoveResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.setSeasonSlotLock,
  });

  fastify.delete('/:eventId/slots/:seasonSlotId/lock', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Clear a Season slot\'s hand-set lock',
      description: 'A root admin clears the lock they set on the Season slot (#3080): it goes back to the lock its start, its Games or its window give, by the same rule as any refresh. '
        + 'Only while it has not passed (409 LOCK_PASSED), on a row that takes a lock (409 LOCK_NOT_TAKEN), with a lock set by hand to clear (409 LOCK_NOT_SET_BY_ADMIN), and with a lock to return to (409 LOCK_NOT_COMPUTED, so a row is never left with none). '
        + 'The event\'s other locks are worked out again with it, in the same write (a Game\'s lock moves its slot\'s); a lock that moved raises CONTEST_LOCKS_MOVED, so contests go live at it and each open or live contest whose close moved is emailed (the lock-moved notice). '
        + 'The move, who made it and the lock it replaced are logged. Answers its consequence; read the locks again through Upcoming starts. '
        + '404 EVENT_NOT_FOUND; 404 LOCK_SLOT_NOT_FOUND for a slot the event does not play. Root admin only.',
      operationId: 'clearSeasonSlotLock',
      params: SLOT_PARAMS,
      response: { 200: schemaRef('LockMoveResponse'), ...errors(401, 403, 404, 409) },
    },
    handler: handler.clearSeasonSlotLock,
  });

  fastify.get('/:eventId/games/:gameId/lock', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Read what a root admin may do with a Game\'s lock',
      description: 'The Game\'s lock (#3080, epic #3074), whether a root admin may set it by hand now and no later than when, and clear the one they set, with why not or what the clear would do, by the same rules setLock and clearLock refuse and answer by: what a confirm shows before the admin takes it. '
        + 'Until #3637 adds the time-asked read with its web caller, a set\'s consequence (whom its lock-moved email tells) is answered by the set itself, from the same call its notice uses; a clear\'s is answered here. '
        + 'A read: it changes nothing. 404 EVENT_NOT_FOUND; 404 LOCK_GAME_NOT_FOUND for a Game not in the event. Root admin only.',
      operationId: 'getGameLockOptions',
      params: GAME_PARAMS,
      response: { 200: schemaRef('AdminLockOptionsResponse'), ...errors(400, 401, 403, 404) },
    },
    handler: handler.getGameLockOptions,
  });

  fastify.put('/:eventId/games/:gameId/lock', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Set a Game\'s lock by hand',
      description: 'A root admin sets when picks close on one Game of the event (#3080, epic #3074), for a week its league\'s lock profile does not fit (a Thanksgiving week\'s Wednesday game, a golf week\'s first tee time): Upcoming starts\' ADJUST_LOCK action. Its slot\'s lock follows it as it follows any of its Games, so the slot\'s entries close no later than the Game\'s picks. '
        + 'A lock is moved by hand only while it has not passed (409 LOCK_PASSED), on a row that takes one (409 LOCK_NOT_TAKEN), to a time still ahead (422 LOCK_NOT_AHEAD) and no later than the lock its fed start gives (422 LOCK_AFTER_START): a fed start that gives an earlier lock wins, so nobody picks after it. '
        + 'A feed move never moves the hand-set lock later, nor does a date window\'s fallback. '
        + 'The event\'s other locks are worked out again with it, in the same write (a Game\'s lock moves its slot\'s); a lock that moved raises CONTEST_LOCKS_MOVED, so contests go live at it and each open or live contest whose close moved is emailed (the lock-moved notice). '
        + 'The move, who made it and the lock it replaced are logged. Answers its consequence; read the locks again through Upcoming starts. '
        + '404 EVENT_NOT_FOUND; 404 LOCK_GAME_NOT_FOUND for a Game not in the event. Root admin only.',
      operationId: 'setGameLock',
      params: GAME_PARAMS,
      body: schemaRef('SetLockRequest'),
      response: { 200: schemaRef('LockMoveResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.setGameLock,
  });

  fastify.delete('/:eventId/games/:gameId/lock', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Clear a Game\'s hand-set lock',
      description: 'A root admin clears the lock they set on the Game (#3080): it goes back to the lock its start, its Games or its window give, by the same rule as any refresh. '
        + 'Only while it has not passed (409 LOCK_PASSED), on a row that takes a lock (409 LOCK_NOT_TAKEN), with a lock set by hand to clear (409 LOCK_NOT_SET_BY_ADMIN), and with a lock to return to (409 LOCK_NOT_COMPUTED, so a row is never left with none). '
        + 'The event\'s other locks are worked out again with it, in the same write (a Game\'s lock moves its slot\'s); a lock that moved raises CONTEST_LOCKS_MOVED, so contests go live at it and each open or live contest whose close moved is emailed (the lock-moved notice). '
        + 'The move, who made it and the lock it replaced are logged. Answers its consequence; read the locks again through Upcoming starts. '
        + '404 EVENT_NOT_FOUND; 404 LOCK_GAME_NOT_FOUND for a Game not in the event. Root admin only.',
      operationId: 'clearGameLock',
      params: GAME_PARAMS,
      response: { 200: schemaRef('LockMoveResponse'), ...errors(401, 403, 404, 409) },
    },
    handler: handler.clearGameLock,
  });

  fastify.put('/:eventId/games/:gameId/kickoff', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Enter a synced game\'s missing kickoff',
      description: 'An admin\'s fill (#3066, #3281) for a synced Game whose feed has sent no kickoff, or its day only: the Upcoming starts row\'s ENTER_KICKOFF action, with a `note` saying why. '
        + 'The kickoff is written through its owner (Game 1\'s is its match\'s) and its slot is dated again, as after any Game write, and an override on the Game records who entered it, when and why. '
        + 'The sync keeps the entered kickoff where the feed sends none or a day only; the feed\'s first timed kickoff replaces it and closes the override, raising ADMIN_FILL_REPLACED when it differs. Entering it again replaces the entry. '
        + '404 EVENT_NOT_FOUND. 404 GAME_KICKOFF_GAME_NOT_FOUND for a Game not in the event. 409 GAME_KICKOFF_TEST_EVENT for a test event, whose kickoffs are set in its bracket. '
        + '409 GAME_KICKOFF_FED when the feed sent the Game\'s kickoff with its time. 409 ADMIN_OVERRIDE_SAME_AS_FEED for the kickoff the Game already has. Returns the bracket. Root admin only.',
      operationId: 'enterGameKickoff',
      params: { type: 'object', required: ['eventId', 'gameId'], properties: { eventId: uuid, gameId: uuid } },
      body: schemaRef('EnterGameKickoffRequest'),
      response: { 200: schemaRef('SportEventBracketResponse'), ...errors(400, 401, 403, 404, 409) },
    },
    handler: handler.enterGameKickoff,
  });

  fastify.put('/:eventId/games/:gameId/status', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Enter a game\'s status: call it off',
      description: 'A root admin\'s status for one single game (#3284): CANCELLED, the one status a root admin enters, for a game that will not be played, such as a postponed regular-season game. '
        + 'A cancelled game counts for no pick and no standing: a pick on it counts for nothing while it stays cancelled, and a squares contest on it ends Final with no scores. It is added to the week it moves to while that week is a draft. '
        + 'On a test event it is the admin\'s own path, and `note` is null. On a synced event it is a correction over the feed, which needs a `note` saying why, with an override on the Game opened in the same unit of work: '
        + 'the scores sync leaves the game cancelled, raising FEED_DISAGREES_WITH_OVERRIDE while the feed differs, until the feed also cancels it (closing the override) or the admin removes the override, which puts the game back on the schedule. '
        + 'Remove is no longer offered once the game\'s slot settled. Entering the status the game holds writes nothing on a test event. '
        + '404 EVENT_NOT_FOUND. 422 SPORT_EVENT_NOT_BRACKET. 409 SPORT_EVENT_NOT_RELEASED for a draft, whose games are edited freely. 409 SPORT_EVENT_TAKES_NO_SCORES for a cancelled event; a completed event takes it past its correction window too, since that window bounds the feed, not a root admin (#3798). 404 BRACKET_MATCH_NOT_FOUND for a Game not in the event. '
        + '422 GAME_STATUS_INVALID for any other status, or a Game of a series. 409 MATCH_ALREADY_PLAYED for a game with a result. 422 MATCH_IN_BRACKET for a game of a bracket, which cannot lose one. '
        + '422 ADMIN_OVERRIDE_NOTE_REQUIRED on a synced event with no note. 409 ADMIN_OVERRIDE_SAME_AS_FEED for the status the game already holds on a synced event. '
        + 'Returns the bracket, and in `entry` the standing picks and contests the cancellation reached, counted before it was written (null when nothing was written). Root admin only.',
      operationId: 'enterGameStatus',
      params: { type: 'object', required: ['eventId', 'gameId'], properties: { eventId: uuid, gameId: uuid } },
      body: schemaRef('EnterGameStatusRequest'),
      response: { 200: schemaRef('EnterGameStatusResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.enterGameStatus,
  });

  const ROUND_CALL_OFF_ERRORS = '404 EVENT_NOT_FOUND. 404 ROUND_NOT_FOUND for a round the event does not have. 422 ROUND_CALL_OFF_NOT_SUPPORTED when the event\'s kind of scoring has no called-off round. '
    + 'A head-to-head event: 422 SPORT_EVENT_NOT_BRACKET; 409 SPORT_EVENT_NOT_RELEASED for a draft; 409 SPORT_EVENT_TAKES_NO_SCORES past the event\'s correction window. ';

  fastify.get('/:eventId/rounds/:roundNumber/call-off', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Get whether a round can be called off',
      description: 'Whether a root admin can call off the event\'s round (#3700), and what it would reach, with nothing written: '
        + '`refusal`, the code callOffEventRound would refuse with (null when it can be made, and only then is it offered); `noteRequired`; and the Games it cancels and the contests on the event that then score without it. '
        + ROUND_CALL_OFF_ERRORS + 'Root admin only.',
      operationId: 'getEventRoundCallOff',
      params: ROUND_PARAMS,
      response: { 200: schemaRef('RoundCallOffResponse'), ...errors(401, 403, 404, 409, 422) },
    },
    handler: handler.getEventRoundCallOff,
  });

  fastify.post('/:eventId/rounds/:roundNumber/call-off', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Call off a round',
      description: 'A root admin calls off one round of the event (#3700): the round the feed states no more of, which a count of rounds cannot name. Each Game of the round not yet cancelled is cancelled, through the write the feed\'s own call-off of a round takes, '
        + 'so contest scoring and the event\'s standing leave the round out, and the next events sync counts it called off (EVENT_ROUNDS_MISMATCH resolves). A head-to-head round\'s Games are cancelled together in one write. '
        + 'On a test event no provider feeds it is the admin\'s own path, and `note` is null. On a synced event it is a correction over the feed, which needs a `note` saying why, with one override on each Game cancelled, opened together in the same unit of work: '
        + 'the scores sync leaves the Games cancelled, raising FEED_DISAGREES_WITH_OVERRIDE while the feed differs, until the feed also calls them off (closing each override) or the admin removes an override, which puts that Game back as the feed holds it. '
        + ROUND_CALL_OFF_ERRORS
        + '422 ROUND_HOLDS_NO_GAMES for a head-to-head round with no Games, which has nothing to call off. 422 MATCH_IN_BRACKET when a match of the round sends its winner on: a knockout cannot lose a round. 422 ROUND_CALL_OFF_NOT_SUPPORTED for a round of series, whose call-off is not supported yet. 409 MATCH_ALREADY_PLAYED while a game of it is played or under way. '
        + '422 ADMIN_OVERRIDE_NOTE_REQUIRED on a synced event with no note. 409 ADMIN_OVERRIDE_SAME_AS_FEED for a round already called off. 409 ADMIN_OVERRIDE_REMOVE_TO_RESTORE when a Game\'s standing correction is the one its removal calls off. '
        + 'Returns what the call-off reached, counted before it was written, as getEventRoundCallOff offered it. Root admin only.',
      operationId: 'callOffEventRound',
      params: ROUND_PARAMS,
      body: schemaRef('CallOffEventRoundRequest'),
      response: { 200: schemaRef('CallOffEventRoundResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.callOffEventRound,
  });

  const ROUND_REFUSALS = '422 BRACKET_NOT_RESEEDED when the event\'s league does not reseed or the round is not one placed by seed. 409 SPORT_EVENT_NOT_RELEASED for a draft. '
    + '409 BRACKET_ROUND_NOT_FINISHED while a match of the round before has no result; 409 BRACKET_ROUND_ALREADY_PLAYED once a match of the round has started or has a period score.';

  fastify.get('/:eventId/bracket/rounds/:roundNumber/reseed', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Propose a reseeded round\'s matchups',
      description: 'For a league that reseeds (the NFL after Wild Card weekend): in each region the best seed left hosts the worst and the second best the second worst; a bye or a linked winner keeps its place. Saves nothing. '
        + `${ROUND_REFUSALS} 422 BRACKET_INVALID when the teams left do not fit the round. 422 ${BRACKET_NOT_A_BRACKET} Root admin only.`,
      operationId: 'proposeEventRoundMatchups',
      params: ROUND_PARAMS,
      response: { 200: schemaRef('SportEventRoundMatchupsResponse'), ...errors(401, 403, 404, 409, 422) },
    },
    handler: handler.proposeEventRoundMatchups,
  });

  fastify.put('/:eventId/bracket/rounds/:roundNumber/matchups', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Set a reseeded round\'s matchups',
      description: `${TEST_EVENT_ONLY} ` + 'Places both sides of every match of the round, all or none; it can be set again until the round starts. '
        + `${ROUND_REFUSALS} 422 BRACKET_INVALID, naming every problem, when a match is left out or set twice, a team is not one left in the round or plays twice, a team leaves its region, or a bye or linked winner is moved. `
        + `422 ${BRACKET_NOT_A_BRACKET} Returns the bracket. Root admin only.`,
      operationId: 'setEventRoundMatchups',
      params: ROUND_PARAMS,
      body: schemaRef('SetSportEventRoundMatchupsRequest'),
      response: { 200: schemaRef('SportEventBracketResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.setEventRoundMatchups,
  });

}
