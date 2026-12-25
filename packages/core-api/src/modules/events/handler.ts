import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Clock } from '../../core/clock';
import type {
  AutoAssignSportEventPricesRequest,
  SportEventPricePreviewQuery,
  SportEventTiersReplacePreviewQuery,
  SportEventTiersReplacePreviewResponse,
  SportEventPricePreviewResponse,
  AutoAssignSportEventTiersRequest,
  ReplaceSportEventTierAssignmentsRequest,
  ReplaceSportEventTiersRequest,
  SportEventListQuery,
  SportEventListResponse,
  SportEventParticipantListResponse,
  SportEventParticipantResponse,
  GolfRoundEntryResponse,
  RaceResultEntryResponse,
  EnterFieldRowPlaceRequest,
  EnterFieldRowPlaceResponse,
  FieldRowPlaceResponse,
  SportEventResponse,
  SportEventContestListResponse,
  SportEventRoundListResponse,
  SportEventTierListResponse,
  SetFieldRowStatusRequest,
  UpdateSportEventParticipantsRequest,
  UpdateSportEventRequest,
  UpdateSportEventRoundsRequest,
} from '@poolmaster/shared/dto/events.dto';
import type { UpdateGolfRoundScoreRequest } from '@poolmaster/shared/dto/golf-scores.dto';
import type { EnterRaceResultRequest } from '@poolmaster/shared/dto/race-results.dto';
import type { PlayerGameStatsRequest, PlayerGameStatsResponse } from '@poolmaster/shared/dto/game-box-score.dto';
import type {
  EnterGameKickoffRequest,
  EnterGameStatusRequest,
  EnterGameStatusResponse,
  SaveGameSideLineRequest,
  SaveGameSideLineResponse,
  SportEventBracketResponse,
  SportEventRoundMatchResponse,
  SportEventRoundMatchupsResponse,
  SquaresGameChoicesResponse,
  SetMatchSpreadRequest,
} from '@poolmaster/shared/dto/bracket.dto';
import type { CallOffEventRoundRequest, CallOffEventRoundResponse, RoundCallOffResponse } from '@poolmaster/shared/dto/round-call-off.dto';
import { ProviderSyncKind, gameKickoffOf, matchPlaceOf, type MatchPlace } from '@poolmaster/shared/domain';
import {
  mapSportEventRoundMatchToDto,
  mapSportEventParticipantToDto,
  mapSportEventContestsToResponse,
  mapSportEventRoundToDto,
  mapSportEventTierToDto,
  mapSportEventToDto,
  toProviderManualSyncSubmissionResponse,
} from '../../mappers';
import type { IngestionService } from '../ingestion/ingestion-service';
import { SportEventError } from './errors';
import type { SportEventServices } from './wiring';
import type { LockTimeService } from './lock-time-service';
import type { SlotTiebreakerService } from './slot-tiebreaker-service';
import type { AdminSlotStatusService } from './admin-slot-status-service';
import type { AdminLockOptionsResponse, LockMoveResponse, SetLockRequest, ChooseSlotTiebreakerGameRequest, FieldRowStatusMovesResponse, SetFieldRowStatusResponse, SeasonSeedGroupListResponse, SeasonSlotBracketSeatsResponse, SeasonSlotGamesResponse, SportEventUnplacedGamesResponse, SeasonSlotWindowResponse, SetSeasonSlotBracketSeatsRequest, SetSeasonSlotGamesRequest, SetSeasonSlotPlayInLinksRequest, SetSeasonSlotStatusRequest, SetSeasonSlotWindowRequest, ReleaseEventResponse, SetSlotStatusResponse, SlotResettlePreviewResponse, SlotResettleResponse, SlotStatusMovesResponse, SportEventSlotTiebreakerResponse, SportEventSlotTiebreakersResponse, SeasonSlotStartConsequenceDto, SeasonSlotStartResponse, EnterSeasonSlotStartRequest, WeekPollFillConsequenceDto, WeekPollResponse, EnterWeekPollRequest } from '@poolmaster/shared/dto';
import { toSportEventSlotTiebreakerDto } from '../../mappers/slot-tiebreaker.mapper';
import { toGameCancelledEntryDto, toRoundCalledOffEntryDto, toSettledResultEntryDto } from '../../mappers/admin-overrides.mapper';
import { toSeasonSeedGroupListResponse, toSeasonSlotBracketSeatsDto } from '../../mappers/bracket-seats.mapper';
import { toAdminLockOptionsResponse, toLockMoveResponse, toEventReleaseConsequenceDto, toFieldRowStatusConsequenceDto, toSlotResettleConsequenceDto, toSlotStatusMoveConsequenceDto, toSlotStatusMovesResponse } from '../../mappers/admin-consequence.mapper';
import type { SlotResettleService } from './slot-resettle-service';
import type { JobStarter } from '../background-jobs/background-job-queue';
import { toSeasonSlotGamesDto } from '../../mappers/season-slot-games.mapper';
import type { SeasonSlotGamesService } from './season-slot-games-service';
import type { UnplacedGamesRead } from './unplaced-games-read';
import { toUnplacedGameDto } from '../../mappers/unplaced-games.mapper';
import type { SeasonSlotWindowService } from './season-slot-window-service';
import type { EventFieldCache } from './event-field-cache';
import type { SportLeaguePageService } from '../sport-catalog/sport-league-page';
import type { SportEventOverviewResponse, SportEventPlayerFieldListResponse, SportEventPlayerFieldQuery } from '@poolmaster/shared/dto/sport-catalog.dto';
import { mapSportEventOverviewToDto, mapSportEventPlayerFieldRowToDto, mapUpcomingSportEventToDto, toSeasonSlotStartConsequenceDto, toSeasonSlotStartResponse, toSeasonSlotWindowResponse, toWeekPollFillConsequenceDto, toWeekPollResponse } from '../../mappers/sport-catalog.mapper';

type EventParams = { Params: { eventId: string } };
/** An event and one Season slot it is played in, whose tier set a slot route reads or writes (#2044). */
type SlotParams = { Params: { eventId: string; seasonSlotId: string } };

/** Only a root admin sees drafts (#431) and reads an event's admin counts (#1198). */
function isRootAdmin(request: FastifyRequest): boolean {
  return request.authUser?.isRootAdmin === true;
}

/** The signed-in root admin's user id, on a route whose access is `ROOT_ADMIN`; throws when none is signed in. */
function rootAdminUserId(request: FastifyRequest): string {
  const userId = request.authUser?.userId;
  if (userId === undefined) throw new Error('A root admin route ran without a signed-in user.');
  return userId;
}

/**
 * The one event list a caller other than a root admin may read (#1348, #3142): a sport's events
 * that can still take a contest, what Create contest chooses from. A sport league's across every
 * Season is the root admin's catalog alone.
 */
function isMemberEventList(query: SportEventListQuery): boolean {
  return query.sport !== undefined;
}

export interface EventHandlerDeps {
  services: SportEventServices;
  ingestion: IngestionService;
  /** The Event page's header and sync rows (#1889), by the League page's rules. */
  eventOverviews: Pick<SportLeaguePageService, 'getEventOverview' | 'listEventPlayerField' | 'listUpcomingEvents'>;
  /** Each slot's tiebreaker game (#2048): the Slots tab reads it and a root admin chooses it. */
  slotTiebreakers: Pick<SlotTiebreakerService, 'listSlotTiebreakers' | 'chooseTiebreakerGame'>;
  /** A root admin sets a slot's status by hand (#2013): the one manual way an event's status moves. */
  slotStatuses: Pick<AdminSlotStatusService, 'setSlotStatus' | 'statusMoves'>;
  /** A root admin confirms the games a Season slot holds (#2349): a game with no code is placed only so. */
  slotGames: Pick<SeasonSlotGamesService, 'slotGames' | 'setSlotGames'>;
  unplacedGames: Pick<UnplacedGamesRead, 'unplacedGames'>;
  /** A root admin sets a Season slot's date window (#2149), from the published schedule. */
  slotWindows: Pick<SeasonSlotWindowService, 'setWindow'>;
  /** A root admin sets a Season slot's or Game's lock by hand (#3080). */
  lockTimes: Pick<LockTimeService, 'adminLockOptions' | 'setAdminLock' | 'clearAdminLock'>;
  /** A root admin re-settles a Season slot whose results were corrected after it completed (18.B). */
  slotResettles: Pick<SlotResettleService, 'preview' | 'resettleJob'>;
  /** Starts the Re-settle's job (#3152); the service only builds it. */
  jobs: Pick<JobStarter, 'enqueueAll'>;
  /** The moment an answer's readiness and sync kinds are read as of (#3082). */
  now: Clock;
  /** The app's one event field cache (#1163): a slot write forgets its event's field. */
  fieldCache: EventFieldCache;
}

/**
 * The SportEvent operation set and its children's (#236). Every service error carries its
 * contract code and status and reaches the caller through the global error handler; only
 * the provider-sync errors, which carry neither, are mapped here.
 */
export function createEventHandlers({ services, ingestion, eventOverviews, slotTiebreakers, slotStatuses, slotGames, unplacedGames, slotWindows, slotResettles, lockTimes, jobs, now, fieldCache }: EventHandlerDeps) {
  const { sportEvents, rounds, field, tiers, sideLineEntries, golfRoundEntries, raceResultEntries, placeEntries, kickoffEntries, gameStatusEntries, roundCallOffs, seasonSlotStarts, weekPollFills, bracket, contests } = services;

  /** The event a read names: a draft is a 404 to anyone but a root admin (#431). */
  async function requireVisibleEvent(request: FastifyRequest<EventParams>): Promise<void> {
    if (isRootAdmin(request)) await sportEvents.requireEvent(request.params.eventId);
    else await sportEvents.requireReleasedEvent(request.params.eventId);
  }

  /** 404 EVENT_NOT_FOUND for an unknown event, in one read. */
  async function requireEvent(eventId: string): Promise<void> {
    await sportEvents.requireEvent(eventId);
  }

  /** The field read now: what a write to it answers with. */
  /** The field read now; each row's valuation in the set of the slot played in `seasonSlotId`, else the tier-set slot's (#2044). */
  async function fieldResponse(eventId: string, seasonSlotId?: string): Promise<SportEventParticipantListResponse> {
    return { participants: (await field.listEventParticipants(eventId, seasonSlotId)).map(mapSportEventParticipantToDto) };
  }

  /** One field row read now: what a write to that row answers with, rather than the whole field (#1163). */
  async function fieldRowResponse(eventId: string, sportEventParticipantId: string): Promise<SportEventParticipantResponse> {
    return { participant: mapSportEventParticipantToDto(await field.getEventParticipant(eventId, sportEventParticipantId)) };
  }

  return {
    listEvents: async (request: FastifyRequest<{ Querystring: SportEventListQuery }>): Promise<SportEventListResponse> => {
      const logger = request.contextLogger;
      // A DRAFT event is the admin's work in progress: only a root admin sees it (#431), and only
      // a root admin's list counts its readiness (#1198).
      const rootAdmin = isRootAdmin(request);
      if (!rootAdmin && !isMemberEventList(request.query)) {
        logger.warn({ action: 'events.route.list.forbidden', data: { ...request.query } }, 'Rejected an unbounded sport event list from a caller without the root-admin claim');
        throw new SportEventError('Only a root admin may list events beyond those open for contests.', 'ROOT_ADMIN_ACCESS_REQUIRED', 403);
      }
      const { query } = request;
      const asOf = now();
      const events = (rootAdmin ? await sportEvents.listEventsForAdmin(query) : await sportEvents.listReleasedEvents(query)).map((summary) => mapSportEventToDto(summary, asOf));
      // A sport's list also names what is coming up but not yet open (#3458), for Create contest.
      const upcoming = query.sport === undefined ? [] : (await eventOverviews.listUpcomingEvents(query.sport)).map(mapUpcomingSportEventToDto);
      logger.info({
        action: 'events.route.list.success',
        data: { count: events.length, contestEligibleCount: events.filter((event) => event.contestEligible).length, upcomingCount: upcoming.length },
      }, 'Listed sport events');
      return { events, upcoming };
    },

    getEvent: async (request: FastifyRequest<EventParams>): Promise<SportEventResponse> => {
      // As in listEvents: a draft is a 404 to anyone but a root admin, whose read alone counts readiness.
      const summary = isRootAdmin(request)
        ? await sportEvents.requireAdminSummaryWithReleaseChecks(request.params.eventId)
        : await sportEvents.requireReleasedSummary(request.params.eventId);
      return { event: mapSportEventToDto(summary, now()) };
    },

    updateEvent: async (request: FastifyRequest<EventParams & { Body: UpdateSportEventRequest }>): Promise<SportEventResponse> => {
      const { note, ...updates } = request.body;
      const updated = await sportEvents.updateEvent(request.params.eventId, updates, { userId: request.authUser?.userId ?? '', note: note ?? null });
      return { event: mapSportEventToDto(updated, now()) };
    },

    deleteEvent: async (request: FastifyRequest<EventParams>, reply: FastifyReply) => {
      await sportEvents.deleteEvent(request.params.eventId);
      return reply.status(204).send();
    },

    /** "Release for contests" (#431): the one way out of DRAFT, after its readiness checks. */
    releaseEvent: async (request: FastifyRequest<EventParams>): Promise<ReleaseEventResponse> => {
      const { sportEventId, consequence } = await sportEvents.releaseEvent(request.params.eventId);
      return { eventId: sportEventId, consequence: toEventReleaseConsequenceDto(consequence) };
    },

    /**
     * Queues a provider sync of the event's field. 409 EVENT_NOT_LINKED for an event with no provider
     * link, 422 EVENT_SYNC_KIND_UNAVAILABLE for a cancelled event (#2238).
     */
    // The Sync now reads the event and refuses one it cannot sync (#2009): unknown, unlinked, or
    // in a status no field sync runs in.
    refreshEventParticipants: async (request: FastifyRequest<EventParams>, reply: FastifyReply) => {
      const result = await ingestion.syncSportEvent(
        request.params.eventId,
        [ProviderSyncKind.FIELD],
        request.authUser?.userId ?? '',
        request.authUser?.email ?? '',
      );
      return reply.status(202).send(toProviderManualSyncSubmissionResponse(result));
    },

    listEventRounds: async (request: FastifyRequest<EventParams>): Promise<SportEventRoundListResponse> => {
      await requireEvent(request.params.eventId);
      return { rounds: (await rounds.listRoundViews(request.params.eventId)).map(mapSportEventRoundToDto) };
    },

    getEventOverview: async (request: FastifyRequest<EventParams>): Promise<SportEventOverviewResponse> => {
      const overview = await eventOverviews.getEventOverview(request.params.eventId);
      if (overview === null) throw new SportEventError(`Sport event ${request.params.eventId} was not found.`, 'EVENT_NOT_FOUND', 404);
      return { overview: mapSportEventOverviewToDto(overview) };
    },

    listEventPlayerField: async (request: FastifyRequest<EventParams & { Querystring: SportEventPlayerFieldQuery }>): Promise<SportEventPlayerFieldListResponse> => {
      const players = await eventOverviews.listEventPlayerField(request.params.eventId, request.query.seasonSlotId);
      if (players === null) throw new SportEventError(`Sport event ${request.params.eventId} was not found.`, 'EVENT_NOT_FOUND', 404);
      return { players: players.map(mapSportEventPlayerFieldRowToDto) };
    },

    listEventContests: async (request: FastifyRequest<EventParams>): Promise<SportEventContestListResponse> => {
      return mapSportEventContestsToResponse(await contests.listContests(request.params.eventId));
    },

    updateEventRounds: async (
      request: FastifyRequest<EventParams & { Body: UpdateSportEventRoundsRequest }>,
    ): Promise<SportEventRoundListResponse> => {
      await rounds.reschedule(request.params.eventId, request.body.rounds.map((round) => ({
        roundNumber: round.roundNumber,
        scheduledDate: new Date(round.scheduledDate),
        ...(round.scheduledEndAt !== undefined && {
          scheduledEndAt: round.scheduledEndAt === null ? null : new Date(round.scheduledEndAt),
        }),
      })));
      return { rounds: (await rounds.listRoundViews(request.params.eventId)).map(mapSportEventRoundToDto) };
    },

    // Every contest's pick screens poll it: the field read in the last 30 seconds answers (#1163).
    listEventParticipants: async (request: FastifyRequest<EventParams>): Promise<SportEventParticipantListResponse> => {
      return { participants: (await field.listCachedEventParticipants(request.params.eventId)).map(mapSportEventParticipantToDto) };
    },

    updateEventParticipants: async (
      request: FastifyRequest<EventParams & { Body: UpdateSportEventParticipantsRequest }>,
    ): Promise<SportEventParticipantListResponse> => {
      const updated = await field.updateParticipants(request.params.eventId, request.body.participants, { userId: rootAdminUserId(request), note: request.body.note });
      return { participants: updated.map(mapSportEventParticipantToDto) };
    },

    /** The status moves a root admin may make of one field row, each with what it will do (#3300), for the confirm. */
    listEventParticipantStatusMoves: async (
      request: FastifyRequest<{ Params: { eventId: string; sportEventParticipantId: string } }>,
    ): Promise<FieldRowStatusMovesResponse> => {
      const { eventId, sportEventParticipantId } = request.params;
      const { noteRequired, moves } = await field.statusMoves(eventId, sportEventParticipantId);
      return { sportEventParticipantId, noteRequired, moves: moves.map(toFieldRowStatusConsequenceDto) };
    },

    /** A root admin moves one field row's status by hand (#3300); answers what the move did, and the field is read through its own route. */
    setEventParticipantStatus: async (
      request: FastifyRequest<{ Params: { eventId: string; sportEventParticipantId: string }; Body: SetFieldRowStatusRequest }>,
    ): Promise<SetFieldRowStatusResponse> => {
      const { eventId, sportEventParticipantId } = request.params;
      const consequence = await field.setStatus(eventId, sportEventParticipantId, request.body.toStatus, { userId: rootAdminUserId(request), note: request.body.note });
      return { sportEventParticipantId, consequence: consequence === null ? null : toFieldRowStatusConsequenceDto(consequence) };
    },

    /** What a field row's place entry offers now (#3284): its place, whether it may be entered, and the override that holds it. */
    getEventParticipantPlace: async (
      request: FastifyRequest<{ Params: { eventId: string; sportEventParticipantId: string } }>,
    ): Promise<FieldRowPlaceResponse> => {
      const { eventId, sportEventParticipantId } = request.params;
      return { sportEventParticipantId, ...(await placeEntries.offer(eventId, sportEventParticipantId)) };
    },

    /** A root admin enters a field row's place where the event's place is fed (#3284). */
    enterEventParticipantPlace: async (
      request: FastifyRequest<{ Params: { eventId: string; sportEventParticipantId: string }; Body: EnterFieldRowPlaceRequest }>,
    ): Promise<EnterFieldRowPlaceResponse> => {
      const { eventId, sportEventParticipantId } = request.params;
      const { note, position, tied } = request.body;
      return { sportEventParticipantId, ...(await placeEntries.enter(eventId, sportEventParticipantId, { position, tied }, { userId: rootAdminUserId(request), note })) };
    },

    removeEventParticipant: async (
      request: FastifyRequest<{ Params: { eventId: string; sportEventParticipantId: string } }>,
      reply: FastifyReply,
    ) => {
      await field.removeParticipant(request.params.eventId, request.params.sportEventParticipantId);
      return reply.status(204).send();
    },

    // The tier and price reads and writes, on the set of the slot played in a Season slot (#2044).
    listEventSlotParticipants: async (request: FastifyRequest<SlotParams>): Promise<SportEventParticipantListResponse> => {
      const { eventId, seasonSlotId } = request.params;
      await requireEvent(eventId);
      await tiers.listTiers(eventId, { seasonSlotId });
      return fieldResponse(eventId, seasonSlotId);
    },

    listEventSlotTiers: async (request: FastifyRequest<SlotParams>): Promise<SportEventTierListResponse> => {
      const { eventId, seasonSlotId } = request.params;
      await requireEvent(eventId);
      return { tiers: (await tiers.listTiers(eventId, { seasonSlotId })).map(mapSportEventTierToDto) };
    },

    replaceEventSlotTiers: async (
      request: FastifyRequest<SlotParams & { Body: ReplaceSportEventTiersRequest }>,
    ): Promise<SportEventTierListResponse> => {
      const { eventId, seasonSlotId } = request.params;
      await requireEvent(eventId);
      await tiers.replaceTiers({ sportEventId: eventId, seasonSlotId, tiers: request.body.tiers, admin: { userId: rootAdminUserId(request) } });
      return { tiers: (await tiers.listTiers(eventId, { seasonSlotId })).map(mapSportEventTierToDto) };
    },

    previewEventSlotTiersReplace: async (
      request: FastifyRequest<SlotParams & { Querystring: SportEventTiersReplacePreviewQuery }>,
    ): Promise<SportEventTiersReplacePreviewResponse> => {
      const { eventId, seasonSlotId } = request.params;
      const droppedHandPlacements = await tiers.replaceTiersConsequence({ sportEventId: eventId, seasonSlotId, tierKeys: request.query.tierKeys });
      return { droppedHandPlacements: droppedHandPlacements.map(({ sportEventParticipantId, tierKey }) => ({ sportEventParticipantId, tierKey })) };
    },

    autoAssignEventSlotTiers: async (
      request: FastifyRequest<SlotParams & { Body: AutoAssignSportEventTiersRequest }>,
    ): Promise<SportEventParticipantListResponse> => {
      const { eventId, seasonSlotId } = request.params;
      await requireEvent(eventId);
      await tiers.autoAssignTiers({ sportEventId: eventId, seasonSlotId, ...request.body });
      return fieldResponse(eventId, seasonSlotId);
    },

    replaceEventSlotTierAssignments: async (
      request: FastifyRequest<SlotParams & { Body: ReplaceSportEventTierAssignmentsRequest }>,
    ): Promise<SportEventParticipantListResponse> => {
      const { eventId, seasonSlotId } = request.params;
      await requireEvent(eventId);
      await tiers.replaceTierAssignments({ sportEventId: eventId, seasonSlotId, assignments: request.body.assignments, admin: { userId: rootAdminUserId(request), note: request.body.note } });
      return fieldResponse(eventId, seasonSlotId);
    },

    autoAssignEventSlotPrices: async (
      request: FastifyRequest<SlotParams & { Body: AutoAssignSportEventPricesRequest }>,
    ): Promise<SportEventParticipantListResponse> => {
      const { eventId, seasonSlotId } = request.params;
      await requireEvent(eventId);
      await tiers.autoAssignPrices({ sportEventId: eventId, seasonSlotId, pricing: request.body });
      return fieldResponse(eventId, seasonSlotId);
    },

    previewEventSlotPrices: async (
      request: FastifyRequest<SlotParams & { Querystring: SportEventPricePreviewQuery }>,
    ): Promise<SportEventPricePreviewResponse> => {
      const { eventId, seasonSlotId } = request.params;
      return tiers.previewPrices({ sportEventId: eventId, seasonSlotId, pricing: request.query });
    },

    enterGamePlayerStats: async (
      request: FastifyRequest<{ Params: { eventId: string; gameId: string; participantId: string }; Body: PlayerGameStatsRequest }>,
    ): Promise<PlayerGameStatsResponse> => {
      const { eventId, gameId, participantId } = request.params;
      const { entry, stats } = await services.boxScoreStatEntries.enter({ sportEventId: eventId, gameId, participantId }, request.body.stats, { userId: rootAdminUserId(request), note: request.body.note });
      return { participantId, gameId, stats, entry: entry === null ? null : toSettledResultEntryDto(entry) };
    },

    updateGolfRoundScore: async (
      request: FastifyRequest<{ Params: { eventId: string; roundNumber: number; sportEventParticipantId: string }; Body: UpdateGolfRoundScoreRequest }>,
    ): Promise<GolfRoundEntryResponse> => {
      const { eventId, roundNumber, sportEventParticipantId } = request.params;
      const { note, ...patch } = request.body;
      const entry = await golfRoundEntries.enter(eventId, roundNumber, sportEventParticipantId, patch, { userId: rootAdminUserId(request), note });
      return { ...(await fieldRowResponse(eventId, sportEventParticipantId)), entry: entry === null ? null : toSettledResultEntryDto(entry) };
    },

    enterRaceResult: async (
      request: FastifyRequest<{ Params: { eventId: string; roundNumber: number; sportEventParticipantId: string }; Body: EnterRaceResultRequest }>,
    ): Promise<RaceResultEntryResponse> => {
      const { eventId, roundNumber, sportEventParticipantId } = request.params;
      const { note, status, position } = request.body;
      const entry = await raceResultEntries.enter(eventId, roundNumber, sportEventParticipantId, { status, position }, { userId: rootAdminUserId(request), note });
      return { ...(await fieldRowResponse(eventId, sportEventParticipantId)), entry: entry === null ? null : toSettledResultEntryDto(entry) };
    },

    getEventBracket: async (request: FastifyRequest<EventParams>): Promise<SportEventBracketResponse> => {
      // As in getEvent: a draft's bracket is a 404 to anyone but a root admin.
      await requireVisibleEvent(request);
      return { matches: (await bracket.listBracket(request.params.eventId)).map(mapSportEventRoundMatchToDto) };
    },

    listEventSquaresGames: async (request: FastifyRequest<EventParams>): Promise<SquaresGameChoicesResponse> => {
      // As in getEventBracket: a draft's games are a 404 to anyone but a root admin.
      await requireVisibleEvent(request);
      const choices = await bracket.listSquaresGameChoices(request.params.eventId);
      return {
        games: choices.map(({ game, match }) => ({
          sportEventRoundMatchGameId: game.id,
          gameNumber: game.gameNumber,
          scheduledDate: gameKickoffOf(game, match)?.toISOString() ?? null,
          match: mapSportEventRoundMatchToDto(match),
        })),
        defaultSportEventRoundMatchGameId: choices.at(0)?.game.id ?? null,
      };
    },

    listEventSlotTiebreakers: async (request: FastifyRequest<{ Params: { eventId: string } }>): Promise<SportEventSlotTiebreakersResponse> => {
      await requireEvent(request.params.eventId);
      return { slots: (await slotTiebreakers.listSlotTiebreakers(request.params.eventId)).map(toSportEventSlotTiebreakerDto) };
    },

    chooseEventSlotTiebreakerGame: async (
      request: FastifyRequest<{ Params: { eventId: string; seasonSlotId: string }; Body: ChooseSlotTiebreakerGameRequest }>,
    ): Promise<SportEventSlotTiebreakerResponse> => {
      await requireEvent(request.params.eventId);
      const slot = await slotTiebreakers.chooseTiebreakerGame(request.params.eventId, request.params.seasonSlotId, request.body.gameId, rootAdminUserId(request));
      return { slot: toSportEventSlotTiebreakerDto(slot) };
    },

    /** A Season slot's bracket seats (#2053), with the Season's teams each group's seats can take. */
    getSeasonSlotBracketSeats: async (request: FastifyRequest<{ Params: { seasonSlotId: string } }>): Promise<SeasonSlotBracketSeatsResponse> => {
      return { slot: toSeasonSlotBracketSeatsDto(await services.seats.seasonSlotSeats(request.params.seasonSlotId)) };
    },

    /**
     * A root admin sets a Season slot's bracket seats from the published bracket (#2053), before or
     * after its event exists, and names its seed groups this Season (10h.2f) in the same save
     * (#3132): the names first, then the seats, in the route's one unit of work.
     */
    setSeasonSlotBracketSeats: async (
      request: FastifyRequest<{ Params: { seasonSlotId: string }; Body: SetSeasonSlotBracketSeatsRequest }>,
    ): Promise<SeasonSlotBracketSeatsResponse> => {
      const { seasonSlotId } = request.params;
      const { seats, seedGroupNames, teamsSetAt } = request.body;
      if (seedGroupNames !== undefined) await services.seats.setSeasonSeedGroupNames(seasonSlotId, seedGroupNames, rootAdminUserId(request));
      const slot = seats === undefined
        ? await services.seats.seasonSlotSeats(seasonSlotId)
        : await services.seats.setSeasonSlotSeats(
          seasonSlotId,
          seats.map((seat) => ({ seatId: seat.seatId, participantId: seat.participantId, seedGroupId: seat.seedGroupId ?? null })),
          rootAdminUserId(request),
          teamsSetAt === undefined ? undefined : new Date(teamsSetAt),
        );
      // The route names no event, so the field this container last read of the slot's event is forgotten here (#1163).
      if (slot.sportEventId !== null) fieldCache.forget(slot.sportEventId);
      return { slot: toSeasonSlotBracketSeatsDto(slot) };
    },

    /** A root admin sets where a play-in slot's matches send their winners and losers this Season (10h.2f.2). */
    setSeasonSlotPlayInLinks: async (
      request: FastifyRequest<{ Params: { seasonSlotId: string }; Body: SetSeasonSlotPlayInLinksRequest }>,
    ): Promise<SeasonSlotBracketSeatsResponse> => {
      const slot = await services.seats.setPlayInLinks(request.params.seasonSlotId, request.body.links, rootAdminUserId(request));
      // A link changes which seats hold release and the First Four's seeds, so the event's field is read afresh (#1163).
      if (slot.sportEventId !== null) fieldCache.forget(slot.sportEventId);
      return { slot: toSeasonSlotBracketSeatsDto(slot) };
    },

    /** A Season slot's seed groups and their names this Season (10h.2f). */
    getSeasonSeedGroups: async (request: FastifyRequest<{ Params: { seasonSlotId: string } }>): Promise<SeasonSeedGroupListResponse> =>
      toSeasonSeedGroupListResponse(await services.seats.seasonSeedGroups(request.params.seasonSlotId)),

    /** A root admin loads a Season slot's bracket seats from the league's provider's seeds (#2182, 10h.2c.4), then reviews them. */
    loadSeasonSlotProviderSeeds: async (request: FastifyRequest<{ Params: { seasonSlotId: string } }>): Promise<SeasonSlotBracketSeatsResponse> => {
      const slot = await services.seats.loadProviderSeeds(request.params.seasonSlotId, rootAdminUserId(request));
      // The route names no event, so the field this container last read of the slot's event is forgotten here (#1163).
      if (slot.sportEventId !== null) fieldCache.forget(slot.sportEventId);
      return { slot: toSeasonSlotBracketSeatsDto(slot) };
    },

    /** A Season slot's confirmed games, and the Season's feed games it can take, read from the provider now (#2349). */
    getSeasonSlotGames: async (request: FastifyRequest<{ Params: { seasonSlotId: string } }>): Promise<SeasonSlotGamesResponse> => {
      return { slot: toSeasonSlotGamesDto(await slotGames.slotGames(request.params.seasonSlotId)) };
    },

    /** The provider games an event's bracket holds no match for, and why, read from the provider now (#3737). */
    getSportEventUnplacedGames: async (request: FastifyRequest<{ Params: { eventId: string } }>): Promise<SportEventUnplacedGamesResponse> => {
      return { games: (await unplacedGames.unplacedGames(request.params.eventId)).map(toUnplacedGameDto) };
    },

    /** A root admin confirms the games a Season slot holds (#2349); the events sync then places exactly these. */
    setSeasonSlotGames: async (
      request: FastifyRequest<{ Params: { seasonSlotId: string }; Body: SetSeasonSlotGamesRequest }>,
    ): Promise<SeasonSlotGamesResponse> => {
      return { slot: toSeasonSlotGamesDto(await slotGames.setSlotGames(request.params.seasonSlotId, request.body.gameIds, rootAdminUserId(request))) };
    },

    /** A root admin sets a Season slot's date window (#2149); the next events sync places by it. */
    setSeasonSlotWindow: async (
      request: FastifyRequest<{ Params: { seasonSlotId: string }; Body: SetSeasonSlotWindowRequest }>,
    ): Promise<SeasonSlotWindowResponse> => {
      const { startsAt, endsAt, status } = request.body;
      const window = await slotWindows.setWindow(request.params.seasonSlotId, { startsAt: new Date(startsAt), endsAt: new Date(endsAt), status }, rootAdminUserId(request));
      return toSeasonSlotWindowResponse(request.params.seasonSlotId, window);
    },

    /** What entering this start for the slot would do (#3498), for the confirm: refused as the entry would be. */
    previewSeasonSlotStart: async (
      request: FastifyRequest<{ Params: { seasonSlotId: string }; Querystring: { startsAt: string } }>,
    ): Promise<SeasonSlotStartConsequenceDto> => toSeasonSlotStartConsequenceDto(
      await seasonSlotStarts.preview(request.params.seasonSlotId, new Date(request.query.startsAt)),
    ),

    /** A root admin enters a Season slot's start its feed has not sent (#3498). */
    enterSeasonSlotStart: async (
      request: FastifyRequest<{ Params: { seasonSlotId: string }; Body: EnterSeasonSlotStartRequest }>,
    ): Promise<SeasonSlotStartResponse> => toSeasonSlotStartResponse(
      await seasonSlotStarts.enter(request.params.seasonSlotId, new Date(request.body.startsAt), { kind: 'ADMIN', userId: rootAdminUserId(request), note: request.body.note }),
    ),

    /** What entering a poll for the week would do (#3898), for the form and its confirm: refused as an entry would be, but for its ranks. */
    previewWeekPoll: async (
      request: FastifyRequest<{ Params: { seasonSlotId: string } }>,
    ): Promise<WeekPollFillConsequenceDto> => toWeekPollFillConsequenceDto(await weekPollFills.preview(request.params.seasonSlotId)),

    /** A root admin enters a week's poll its feed has not sent (#3898). */
    enterWeekPoll: async (
      request: FastifyRequest<{ Params: { seasonSlotId: string }; Body: EnterWeekPollRequest }>,
    ): Promise<WeekPollResponse> => toWeekPollResponse(
      await weekPollFills.enter(request.params.seasonSlotId, request.body.ranks, { kind: 'ADMIN', userId: rootAdminUserId(request), note: request.body.note }),
    ),

    /** The moves a root admin may make of one of the event's slots, each with what it will do (#3300), for the confirm. */
    listEventSlotStatusMoves: async (
      request: FastifyRequest<{ Params: { eventId: string; seasonSlotId: string } }>,
    ): Promise<SlotStatusMovesResponse> => toSlotStatusMovesResponse(
      request.params.seasonSlotId,
      await slotStatuses.statusMoves(request.params.eventId, request.params.seasonSlotId),
    ),

    /** A root admin starts, completes or cancels one of the event's slots (#2013); answers what the move did (#3300), and the event is read through its own route. */
    setEventSlotStatus: async (
      request: FastifyRequest<{ Params: { eventId: string; seasonSlotId: string }; Body: SetSeasonSlotStatusRequest }>,
    ): Promise<SetSlotStatusResponse> => {
      const { consequence } = await slotStatuses.setSlotStatus({
        sportEventId: request.params.eventId,
        seasonSlotId: request.params.seasonSlotId,
        toStatus: request.body.toStatus,
        actorUserId: rootAdminUserId(request),
      });
      return { seasonSlotId: request.params.seasonSlotId, consequence: consequence === null ? null : toSlotStatusMoveConsequenceDto(consequence) };
    },

    /** What a Re-settle of one of the event's slots will do (18.B, #3300), for the root admin's confirm. */
    previewEventSlotResettle: async (
      request: FastifyRequest<{ Params: { eventId: string; seasonSlotId: string } }>,
    ): Promise<SlotResettlePreviewResponse> => {
      await requireEvent(request.params.eventId);
      const { canResettle, consequence } = await slotResettles.preview(request.params.eventId, request.params.seasonSlotId);
      return { seasonSlotId: request.params.seasonSlotId, canResettle, consequence: toSlotResettleConsequenceDto(consequence) };
    },

    /** A root admin re-settles one of the event's slots (18.B); answers what it does (#3300). */
    resettleEventSlot: async (
      request: FastifyRequest<{ Params: { eventId: string; seasonSlotId: string } }>,
    ): Promise<SlotResettleResponse> => {
      await requireEvent(request.params.eventId);
      const { consequence, job } = await slotResettles.resettleJob({
        sportEventId: request.params.eventId,
        seasonSlotId: request.params.seasonSlotId,
        actorUserId: rootAdminUserId(request),
      });
      await jobs.enqueueAll([job]);
      return { seasonSlotId: request.params.seasonSlotId, consequence: toSlotResettleConsequenceDto(consequence) };
    },

    setMatchSpread: async (
      request: FastifyRequest<{ Params: { eventId: string } & MatchPlace; Body: SetMatchSpreadRequest }>,
    ): Promise<SportEventRoundMatchResponse> => {
      const match = await bracket.setSpread(request.params.eventId, matchPlaceOf(request.params), request.body.spread);
      return { match: mapSportEventRoundMatchToDto(match) };
    },

    saveGameSideLine: async (
      request: FastifyRequest<{ Params: { eventId: string; gameId: string; sideNumber: number }; Body: SaveGameSideLineRequest }>,
    ): Promise<SaveGameSideLineResponse> => {
      const { eventId, gameId, sideNumber } = request.params;
      const { periodScores, final, note } = request.body;
      const { matches, entry } = await sideLineEntries.enter(eventId, gameId, sideNumber, { ...(periodScores !== undefined && { periodScores }), ...(final !== undefined && { final }) }, { userId: rootAdminUserId(request), note });
      return { matches: matches.map(mapSportEventRoundMatchToDto), entry: entry === null ? null : toSettledResultEntryDto(entry) };
    },

    getSeasonSlotLockOptions: async (
      request: FastifyRequest<{ Params: { eventId: string; seasonSlotId: string } }>,
    ): Promise<AdminLockOptionsResponse> => {
      const { eventId, seasonSlotId } = request.params;
      return toAdminLockOptionsResponse(await lockTimes.adminLockOptions(eventId, { seasonSlotId }));
    },

    setSeasonSlotLock: async (
      request: FastifyRequest<{ Params: { eventId: string; seasonSlotId: string }; Body: SetLockRequest }>,
    ): Promise<LockMoveResponse> => {
      const { eventId, seasonSlotId } = request.params;
      return toLockMoveResponse(eventId, await lockTimes.setAdminLock(eventId, { seasonSlotId }, new Date(request.body.locksAt), { userId: rootAdminUserId(request) }));
    },

    clearSeasonSlotLock: async (
      request: FastifyRequest<{ Params: { eventId: string; seasonSlotId: string } }>,
    ): Promise<LockMoveResponse> => {
      const { eventId, seasonSlotId } = request.params;
      return toLockMoveResponse(eventId, await lockTimes.clearAdminLock(eventId, { seasonSlotId }, { userId: rootAdminUserId(request) }));
    },

    getGameLockOptions: async (
      request: FastifyRequest<{ Params: { eventId: string; gameId: string } }>,
    ): Promise<AdminLockOptionsResponse> => {
      const { eventId, gameId } = request.params;
      return toAdminLockOptionsResponse(await lockTimes.adminLockOptions(eventId, { gameId }));
    },

    setGameLock: async (
      request: FastifyRequest<{ Params: { eventId: string; gameId: string }; Body: SetLockRequest }>,
    ): Promise<LockMoveResponse> => {
      const { eventId, gameId } = request.params;
      return toLockMoveResponse(eventId, await lockTimes.setAdminLock(eventId, { gameId }, new Date(request.body.locksAt), { userId: rootAdminUserId(request) }));
    },

    clearGameLock: async (
      request: FastifyRequest<{ Params: { eventId: string; gameId: string } }>,
    ): Promise<LockMoveResponse> => {
      const { eventId, gameId } = request.params;
      return toLockMoveResponse(eventId, await lockTimes.clearAdminLock(eventId, { gameId }, { userId: rootAdminUserId(request) }));
    },

    enterGameKickoff: async (
      request: FastifyRequest<{ Params: { eventId: string; gameId: string }; Body: EnterGameKickoffRequest }>,
    ): Promise<SportEventBracketResponse> => {
      const { eventId, gameId } = request.params;
      const matches = await kickoffEntries.enter(eventId, gameId, new Date(request.body.kickoff), { kind: 'ADMIN', userId: rootAdminUserId(request), note: request.body.note });
      return { matches: matches.map(mapSportEventRoundMatchToDto) };
    },

    enterGameStatus: async (
      request: FastifyRequest<{ Params: { eventId: string; gameId: string }; Body: EnterGameStatusRequest }>,
    ): Promise<EnterGameStatusResponse> => {
      const { eventId, gameId } = request.params;
      const { matches, entry } = await gameStatusEntries.enter(eventId, gameId, request.body.status, { userId: rootAdminUserId(request), note: request.body.note });
      return { matches: matches.map(mapSportEventRoundMatchToDto), entry: entry === null ? null : toGameCancelledEntryDto(entry) };
    },

    getEventRoundCallOff: async (
      request: FastifyRequest<{ Params: { eventId: string; roundNumber: number } }>,
    ): Promise<RoundCallOffResponse> => {
      const read = await roundCallOffs.read(request.params.eventId, request.params.roundNumber);
      return { roundNumber: read.roundNumber, refusal: read.refusal, noteRequired: read.noteRequired, consequence: toRoundCalledOffEntryDto(read.consequence) };
    },

    callOffEventRound: async (
      request: FastifyRequest<{ Params: { eventId: string; roundNumber: number }; Body: CallOffEventRoundRequest }>,
    ): Promise<CallOffEventRoundResponse> => {
      const { eventId, roundNumber } = request.params;
      const entry = await roundCallOffs.callOff(eventId, roundNumber, { userId: rootAdminUserId(request), note: request.body.note });
      return { roundNumber, entry: toRoundCalledOffEntryDto(entry) };
    },

    proposeEventRoundMatchups: async (
      request: FastifyRequest<{ Params: { eventId: string; roundNumber: number } }>,
    ): Promise<SportEventRoundMatchupsResponse> => {
      return { matches: (await bracket.proposeRoundMatchups(request.params.eventId, request.params.roundNumber)).map(({ matchNumber, sides }) => ({ matchNumber, sides: [...sides] })) };
    },


  };
}
