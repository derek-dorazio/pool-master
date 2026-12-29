/**
 * Contest route handlers — contest CRUD within a league.
 */

import type { FastifyReply, FastifyRequest } from 'fastify';
import { inCurrentContestOrder } from './current-contest-order';
import {
  CONTEST_CONFIGURATION_REQUIRED,
  CreateContestRequestSchema,
  UpdateContestEntryRequestSchema,
  type ContestListResponse,
  type ContestEntryStandingQuery,
  type ContestLeaderboardQuery,
  type PredictionLeaderboardQuery,
  type MyContestEntriesResponse,
  type LeaguePlanUsageResponse,
} from '@poolmaster/shared/dto';
import type { z } from 'zod';
import {
  toContestListResponse,
  toContestEntryDetailResponse,
  toContestEntryListResponse,
  toContestEntryResponse,
  toContestResponse,
  toContestStatusResponse,
  toContestLeaderboardReadResponse,
  toMyContestEntriesResponse,
} from '../../mappers/contests.mapper';
import { sendLeaderboard } from './leaderboard-etag';
import { toBracketLeaderboardReadResponse } from '../../mappers/bracket-leaderboard.mapper';
import { toPickEmLeaderboardReadResponse } from '../../mappers/pick-em-leaderboard.mapper';
import { toSurvivorLeaderboardReadResponse } from '../../mappers/survivor-leaderboard.mapper';
import { createRequestContextLogger } from '../../core/logger';
import { sendError, sendValidationIssues } from '../../core/error-handler';
import { LEAGUE_PLANS } from '@poolmaster/shared/domain';
import { toLeaguePlanUsageResponse } from '../../mappers/plans.mapper';
import { planChangePreviews } from '../plans/plan-change-preview';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import type { ContestEntryStandingService } from './entry-standing';
import type { ContestService, ContestViewer } from './service';
import type { EntryReminderSends } from '../notifications/entry-reminder-sends';
import {
  type ContestManagementService,
} from '../contest-management/service';
import {
  ContestEntryAccessError,
  ContestEntryNotFoundError,
  ContestEntryOperationError,
  ContestNotFoundError,
  ContestOperationError,
} from './service';

/** The signed-in reader of a contest read. Both reads sit behind a membership gate, so there is one. */
function readContestViewer(request: FastifyRequest): ContestViewer {
  return {
    userId: request.authUser?.userId as string,
    isRootAdmin: request.authUser?.isRootAdmin === true,
  };
}

/** The handler of an entry's row opened on its contest's leaderboard (#4096). */
export function createGetContestEntryStandingHandler(entryStandings: ContestEntryStandingService) {
  return async function getContestEntryStanding(
    request: FastifyRequest<{ Params: { contestId: string; entryId: string }; Querystring: ContestEntryStandingQuery }>,
    reply: FastifyReply,
  ) {
    const logger = createRequestContextLogger(request);
    const { contestId, entryId } = request.params;
    const { contestSeasonSlotId } = request.query;
    const viewerUserId = request.authUser?.userId as string;
    try {
      const standing = await entryStandings.getEntryStanding({ contestId, entryId, contestSeasonSlotId, viewerUserId });
      logger.info({ contestId, entryId, contestSeasonSlotId, viewerUserId }, 'contest entry standing route completed');
      return standing;
    } catch (err) {
      if (err instanceof ContestNotFoundError) return sendError(reply, 404, 'CONTEST_NOT_FOUND', err.message);
      if (err instanceof ContestEntryNotFoundError) return sendError(reply, 404, 'CONTEST_ENTRY_NOT_FOUND', err.message);
      if (err instanceof ContestOperationError) {
        logger.warn({ contestId, entryId, contestSeasonSlotId, viewerUserId, code: err.code }, 'contest entry standing route rejected');
        return sendError(reply, err.code === 'CONTEST_SLOT_NOT_IN_CONTEST' ? 404 : 400, err.code, err.message);
      }
      throw err;
    }
  };
}

/** The contest route handlers; each calls `ContestService`, and the contest page `EntryReminderSends` for its commissioner's offer, and holds no rule of its own. */
export function createContestHandlers(contestService: ContestService, entryReminderSends: Pick<EntryReminderSends, 'offerOf'>) {
  return {
    listContests,
    listMyEntries,
    getContest,
    getContestStatus,
    listEntries,
    getEntry,
    getLeaderboard,
    getBracketLeaderboard,
    getPickEmLeaderboard,
    getSurvivorLeaderboard,
    createMyEntry,
    withdrawEntry,
    updateEntry,
    deleteContest,
  };

  async function listContests(
    request: FastifyRequest<{ Params: { id: string } }>,
    _reply: FastifyReply,
  ): Promise<ContestListResponse> {
    const logger = createRequestContextLogger(request);
    logger.debug({ leagueId: request.params.id }, 'contest list route start');
    const contests = await contestService.listByLeague(request.params.id, readContestViewer(request));
    const contestIds = contests.map((contest) => contest.id);
    const eventsRead = contestService.findEventsForContests(contests);
    const [entryCounts, allEntryCounts, eventsById, entryCaps, progress] = await Promise.all([
      contestService.countEntriesByContest(contestIds),
      contestService.countAllEntriesByContest(contestIds),
      eventsRead,
      contestService.findEntryCaps(contests),
      contestService.findLiveProgress(contests),
    ]);
    logger.info({
      leagueId: request.params.id,
      contestCount: contests.length,
      entryCount: Array.from(entryCounts.values()).reduce((sum, count) => sum + count, 0),
    }, 'contest list route completed');
    const currentSlotIds = contestService.findCurrentSlotIds(contests);
    // Which contests take entries now (#2881), read once: each contest says so, and canEnter starts from it.
    const open = await contestService.filterEntriesOpen(contests, eventsById);
    const [times, openPickSlotIds, canEnter] = await Promise.all([
      contestService.findContestTimes(contests, eventsById),
      contestService.findOpenPickSlots(contests, eventsById),
      contestService.findCanEnter(contests, request.authUser?.userId, { allEntryCounts, entryCaps }, open),
    ]);
    const entriesOpen = new Set(open.map((contest) => contest.id));
    // The one order every screen lists them.
    return toContestListResponse(inCurrentContestOrder(contests, times), { allEntryCounts, entryCaps, entryCounts, progress, currentSlotIds, openPickSlotIds, times, canEnter, entriesOpen }, eventsById);
  }

  async function listMyEntries(
    request: FastifyRequest<{ Params: { id: string } }>,
    _reply: FastifyReply,
  ): Promise<MyContestEntriesResponse> {
    const logger = createRequestContextLogger(request);
    const userId = request.authUser?.userId as string;
    logger.debug({ leagueId: request.params.id, userId }, 'my contest entries route start');
    const mine = await contestService.listMyLeagueEntries(request.params.id, userId);
    logger.info({ leagueId: request.params.id, userId, contestCount: mine.contests.length, entryCount: mine.contests.reduce((count, contest) => count + contest.entries.length, 0) }, 'my contest entries route completed');
    return toMyContestEntriesResponse(mine);
  }

  async function getContest(
    request: FastifyRequest<{ Params: { contestId: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    const logger = createRequestContextLogger(request);
    logger.debug({ contestId: request.params.contestId }, 'contest get route start');
    const contest = await contestService.getContest(request.params.contestId, readContestViewer(request));
    if (!contest) {
      logger.warn({ contestId: request.params.contestId }, 'contest get route missing contest');
      return sendError(reply, 404, 'CONTEST_NOT_FOUND', 'Contest not found');
    }
    // Every entry, drafts included, is counted only for the cap rule: `isFull` and `canEnter`.
    const [eventsById, entryCaps, allEntryCounts, myEntryIds, tierSetSeasonSlots] = await Promise.all([
      contestService.findEventsForContests([contest]),
      contestService.findEntryCaps([contest]),
      contestService.countAllEntriesByContest([contest.id]),
      contestService.findMyEntryIds(contest, request.authUser?.userId as string),
      contestService.findTierSetSeasonSlots(contest),
    ]);
    logger.info({
      contestId: request.params.contestId,
      myEntryCount: myEntryIds.length,
    }, 'contest get route completed');
    const currentSlotId = contestService.findCurrentSlotIds([contest]).get(contest.id) ?? null;
    // The lock and first start are read from the slots and Games, never stored on the contest (#2015, #3079).
    const [times, picking, { entriesOpen, canEnter, canWithdraw, canEditPicks }, canManage] = await Promise.all([
      contestService.findContestTimes([contest], eventsById),
      contestService.findSlotPickWindows(contest, eventsById),
      contestService.findEntryChoices(contest, request.authUser?.userId, { allEntryCounts, entryCaps }, myEntryIds, eventsById),
      contestService.canManageContests(contest.leagueId, readContestViewer(request)),
    ]);
    // A commissioner's offer of the entry reminder (#4109): a member's page asks nothing about it.
    const entryReminder = canManage ? await entryReminderSends.offerOf(contest, entriesOpen) : null;
    // The slot taking picks now (#2641), by the same windows the covered slots carry.
    const openPickSlotId = contestService.openPickSlotOf(contest, picking.pickWindows);
    return reply.send(toContestResponse(contest, eventsById, { entriesPerContest: entryCaps.get(contest.id) ?? null, allEntryCount: allEntryCounts.get(contest.id), currentSlotId, openPickSlotId, times: times.get(contest.id) ?? null, entriesOpen, canEnter, canWithdraw, canEditPicks, canManage, entryReminder }, { myEntryIds, tierSetSeasonSlots, ...picking }));
  }

  async function getContestStatus(
    request: FastifyRequest<{ Params: { contestId: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    const logger = createRequestContextLogger(request);
    const { contestId } = request.params;
    logger.debug({ contestId }, 'contest status route start');
    const check = await contestService.getContestStatus(contestId, readContestViewer(request));
    if (!check) {
      logger.warn({ contestId }, 'contest status route missing contest');
      return sendError(reply, 404, 'CONTEST_NOT_FOUND', 'Contest not found');
    }
    logger.info({ contestId, status: check.status }, 'contest status route completed');
    return reply.send(toContestStatusResponse(check));
  }

  async function listEntries(
    request: FastifyRequest<{ Params: { contestId: string } }>,
    reply: FastifyReply,
  ) {
    const logger = createRequestContextLogger(request);
    const userId = request.authUser?.userId as string;
    logger.debug({ contestId: request.params.contestId, userId }, 'contest entries list route start');
    try {
      const result = await contestService.listEntries(request.params.contestId, userId);
      logger.info({
        contestId: request.params.contestId,
        userId,
        entryCount: result.entries.length,
      }, 'contest entries list route completed');
      return toContestEntryListResponse(result);
    } catch (err) {
      if (err instanceof ContestNotFoundError) {
        logger.warn({ contestId: request.params.contestId, userId }, 'contest entries list route missing contest');
        return sendError(reply, 404, 'CONTEST_NOT_FOUND', err.message);
      }
      if (err instanceof ContestEntryOperationError) {
        logger.warn({ contestId: request.params.contestId, userId, code: err.code }, 'contest entries list route rejected');
        return sendError(reply, 400, err.code, err.message);
      }
      logger.error({ contestId: request.params.contestId, userId, err }, 'contest entries list route failed');
      throw err;
    }
  }

  async function getEntry(
    request: FastifyRequest<{ Params: { contestId: string; entryId: string } }>,
    reply: FastifyReply,
  ) {
    const logger = createRequestContextLogger(request);
    const userId = request.authUser?.userId as string;
    try {
      const result = await contestService.getEntryDetail(
        request.params.contestId,
        request.params.entryId,
        userId,
      );
      logger.info({
        contestId: request.params.contestId,
        entryId: request.params.entryId,
        userId,
      }, 'contest entry detail route completed');
      return toContestEntryDetailResponse(
          request.params.contestId,
          result.entry,
        );
    } catch (err) {
      if (err instanceof ContestNotFoundError || err instanceof ContestEntryNotFoundError) {
        logger.warn({ contestId: request.params.contestId, entryId: request.params.entryId, userId }, 'contest entry detail route missing entry');
        return sendError(reply, 404, 'CONTEST_ENTRY_NOT_FOUND', err.message);
      }
      if (err instanceof ContestEntryOperationError) {
        logger.warn({ contestId: request.params.contestId, entryId: request.params.entryId, userId, code: err.code }, 'contest entry detail route rejected');
        return sendError(reply, 400, err.code, err.message);
      }
      logger.error({ contestId: request.params.contestId, entryId: request.params.entryId, userId, err }, 'contest entry detail route failed');
      throw err;
    }
  }

  async function getLeaderboard(
    request: FastifyRequest<{ Params: { contestId: string }; Querystring: ContestLeaderboardQuery }>,
    reply: FastifyReply,
  ) {
    const logger = createRequestContextLogger(request);
    const userId = request.authUser?.userId as string;
    logger.debug({ contestId: request.params.contestId, userId, mine: request.query.mine === true, searched: Boolean(request.query.search) }, 'contest leaderboard route start');
    let leaderboard: Awaited<ReturnType<typeof contestService.getLeaderboard>>;
    try {
      leaderboard = await contestService.getLeaderboard(
        request.params.contestId,
        userId,
        request.query.sportEventId,
        { mine: request.query.mine, search: request.query.search },
      );
    } catch (err) {
      if (err instanceof ContestNotFoundError) {
        logger.warn({ contestId: request.params.contestId, userId }, 'contest leaderboard route missing contest');
        return sendError(reply, 404, 'CONTEST_NOT_FOUND', err.message);
      }
      if (err instanceof ContestOperationError || err instanceof ContestEntryOperationError) {
        logger.warn({
          contestId: request.params.contestId,
          userId,
          code: err.code,
        }, 'contest leaderboard route rejected');
        return sendError(reply, 400, err.code, err.message);
      }
      logger.error({ contestId: request.params.contestId, userId, err }, 'contest leaderboard route failed');
      throw err;
    }
    logger.info({
      contestId: request.params.contestId,
      userId,
      etag: leaderboard.etag,
      entryCount: leaderboard.board.entries.length,
      participantCount: leaderboard.board.participants.length,
    }, 'contest leaderboard route completed');
    return sendLeaderboard(request, reply, leaderboard, toContestLeaderboardReadResponse);
  }

  async function getBracketLeaderboard(
    request: FastifyRequest<{ Params: { contestId: string }; Querystring: PredictionLeaderboardQuery }>,
    reply: FastifyReply,
  ) {
    const logger = createRequestContextLogger(request);
    const userId = request.authUser?.userId as string;
    logger.debug({ contestId: request.params.contestId, userId }, 'bracket leaderboard route start');
    let leaderboard: Awaited<ReturnType<typeof contestService.getBracketLeaderboard>>;
    try {
      leaderboard = await contestService.getBracketLeaderboard(request.params.contestId, userId, { mine: request.query.mine });
    } catch (err) {
      if (err instanceof ContestNotFoundError) {
        logger.warn({ contestId: request.params.contestId, userId }, 'bracket leaderboard route missing contest');
        return sendError(reply, 404, 'CONTEST_NOT_FOUND', err.message);
      }
      if (err instanceof ContestOperationError) {
        logger.warn({ contestId: request.params.contestId, userId, code: err.code }, 'bracket leaderboard route rejected');
        return sendError(reply, 400, err.code, err.message);
      }
      logger.error({ contestId: request.params.contestId, userId, err }, 'bracket leaderboard route failed');
      throw err;
    }
    logger.info({ contestId: request.params.contestId, userId, etag: leaderboard.etag, entryCount: leaderboard.board.entries.length }, 'bracket leaderboard route completed');
    return sendLeaderboard(request, reply, leaderboard, toBracketLeaderboardReadResponse);
  }

  async function getPickEmLeaderboard(
    request: FastifyRequest<{ Params: { contestId: string }; Querystring: PredictionLeaderboardQuery }>,
    reply: FastifyReply,
  ) {
    const logger = createRequestContextLogger(request);
    const userId = request.authUser?.userId as string;
    logger.debug({ contestId: request.params.contestId, userId }, 'pick\'em leaderboard route start');
    let leaderboard: Awaited<ReturnType<typeof contestService.getPickEmLeaderboard>>;
    try {
      leaderboard = await contestService.getPickEmLeaderboard(request.params.contestId, userId, { mine: request.query.mine });
    } catch (err) {
      if (err instanceof ContestNotFoundError) {
        logger.warn({ contestId: request.params.contestId, userId }, 'pick\'em leaderboard route missing contest');
        return sendError(reply, 404, 'CONTEST_NOT_FOUND', err.message);
      }
      if (err instanceof ContestOperationError) {
        logger.warn({ contestId: request.params.contestId, userId, code: err.code }, 'pick\'em leaderboard route rejected');
        return sendError(reply, 400, err.code, err.message);
      }
      logger.error({ contestId: request.params.contestId, userId, err }, 'pick\'em leaderboard route failed');
      throw err;
    }
    logger.info({ contestId: request.params.contestId, userId, etag: leaderboard.etag, entryCount: leaderboard.board.entries.length, weekCount: leaderboard.board.weeks.length }, 'pick\'em leaderboard route completed');
    return sendLeaderboard(request, reply, leaderboard, toPickEmLeaderboardReadResponse);
  }

  async function getSurvivorLeaderboard(
    request: FastifyRequest<{ Params: { contestId: string }; Querystring: PredictionLeaderboardQuery }>,
    reply: FastifyReply,
  ) {
    const logger = createRequestContextLogger(request);
    const userId = request.authUser?.userId as string;
    logger.debug({ contestId: request.params.contestId, userId }, 'survivor leaderboard route start');
    let leaderboard: Awaited<ReturnType<typeof contestService.getSurvivorLeaderboard>>;
    try {
      leaderboard = await contestService.getSurvivorLeaderboard(request.params.contestId, userId, { mine: request.query.mine });
    } catch (err) {
      if (err instanceof ContestNotFoundError) {
        logger.warn({ contestId: request.params.contestId, userId }, 'survivor leaderboard route missing contest');
        return sendError(reply, 404, 'CONTEST_NOT_FOUND', err.message);
      }
      if (err instanceof ContestOperationError) {
        logger.warn({ contestId: request.params.contestId, userId, code: err.code }, 'survivor leaderboard route rejected');
        return sendError(reply, 400, err.code, err.message);
      }
      logger.error({ contestId: request.params.contestId, userId, err }, 'survivor leaderboard route failed');
      throw err;
    }
    logger.info({ contestId: request.params.contestId, userId, etag: leaderboard.etag, entryCount: leaderboard.board.entries.length, weekCount: leaderboard.board.weeks.length }, 'survivor leaderboard route completed');
    return sendLeaderboard(request, reply, leaderboard, toSurvivorLeaderboardReadResponse);
  }

  async function createMyEntry(
    request: FastifyRequest<{ Params: { contestId: string } }>,
    reply: FastifyReply,
  ) {
    const logger = createRequestContextLogger(request);
    const userId = request.authUser?.userId as string;
    logger.debug({ contestId: request.params.contestId, userId }, 'contest create entry route start');
    try {
      const entry = await contestService.createEntry(request.params.contestId, userId);
      logger.info({
        contestId: request.params.contestId,
        userId,
        entryId: entry.id,
      }, 'contest create entry route completed');
      reply.code(201);
      return toContestEntryResponse(request.params.contestId, entry);
    } catch (err) {
      if (err instanceof ContestNotFoundError || err instanceof ContestEntryNotFoundError) {
        logger.warn({ contestId: request.params.contestId, userId }, 'contest create entry route missing contest');
        return sendError(reply, 404, 'CONTEST_NOT_FOUND', err.message);
      }
      if (err instanceof ContestEntryAccessError) {
        logger.warn({ contestId: request.params.contestId, userId, code: err.code }, 'contest create entry route forbidden');
        return sendError(reply, 403, err.code, err.message);
      }
      if (err instanceof ContestEntryOperationError) {
        logger.warn({ contestId: request.params.contestId, userId, code: err.code }, 'contest create entry route rejected');
        const statusCode = err.code === 'SQUAD_NOT_FOUND' ? 404 : err.code === 'CONTEST_ENTRY_LIMIT_REACHED' || err.code === 'CONTEST_FULL' ? 409 : 400;
        return sendError(reply, statusCode, err.code, err.message);
      }
      logger.error({ contestId: request.params.contestId, userId, err }, 'contest create entry route failed');
      throw err;
    }
  }

  async function withdrawEntry(
    request: FastifyRequest<{ Params: { contestId: string; entryId: string } }>,
    reply: FastifyReply,
  ) {
    const logger = createRequestContextLogger(request);
    const userId = request.authUser?.userId as string;
    const { contestId, entryId } = request.params;
    logger.debug({ contestId, entryId, userId }, 'contest withdraw entry route start');
    try {
      await contestService.withdrawEntry(contestId, entryId, userId);
      logger.info({ contestId, entryId, userId }, 'contest withdraw entry route completed');
      return {
        contestId: request.params.contestId,
        deleted: true as const,
      };
    } catch (err) {
      if (err instanceof ContestNotFoundError || err instanceof ContestEntryNotFoundError) {
        logger.warn({ contestId: request.params.contestId, userId }, 'contest delete entry route missing contest or entry');
        return sendError(reply, 404, 'CONTEST_ENTRY_NOT_FOUND', err.message);
      }
      if (err instanceof ContestEntryAccessError) {
        logger.warn({ contestId: request.params.contestId, userId, code: err.code }, 'contest delete entry route forbidden');
        return sendError(reply, 403, err.code, err.message);
      }
      if (err instanceof ContestEntryOperationError) {
        logger.warn({ contestId: request.params.contestId, userId, code: err.code }, 'contest delete entry route rejected');
        return sendError(reply, 400, err.code, err.message);
      }
      logger.error({ contestId: request.params.contestId, userId, err }, 'contest delete entry route failed');
      throw err;
    }
  }

  async function updateEntry(
    request: FastifyRequest<{
      Params: { contestId: string; entryId: string };
      Body: z.infer<typeof UpdateContestEntryRequestSchema>;
    }>,
    reply: FastifyReply,
  ) {
    const logger = createRequestContextLogger(request);
    const userId = request.authUser?.userId as string;
    logger.debug({ contestId: request.params.contestId, entryId: request.params.entryId, userId }, 'contest update entry route start');
    // Fastify has validated the fields against the published schema; the one failure left for zod
    // is the refine, an update naming no field: an invalid request, never a 500.
    const parsed = UpdateContestEntryRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      logger.warn({ contestId: request.params.contestId, entryId: request.params.entryId, userId }, 'contest update entry route names no field');
      return sendError(reply, 400, 'FST_ERR_VALIDATION', parsed.error.issues.at(0)?.message ?? 'Invalid contest entry update.');
    }
    const body = parsed.data;
    try {
      const entry = await contestService.updateEntry(
        request.params.contestId,
        request.params.entryId,
        userId,
        {
          name: body.name,
          tiebreakerValue: body.tiebreakerValue,
        },
      );
      logger.info({ contestId: request.params.contestId, entryId: request.params.entryId, userId }, 'contest update entry route completed');
      return toContestEntryResponse(request.params.contestId, entry);
    } catch (err) {
      if (err instanceof ContestNotFoundError || err instanceof ContestEntryNotFoundError) {
        logger.warn({ contestId: request.params.contestId, entryId: request.params.entryId, userId }, 'contest update entry route missing contest or entry');
        return sendError(reply, 404, 'CONTEST_ENTRY_NOT_FOUND', err.message);
      }
      if (err instanceof ContestEntryAccessError) {
        logger.warn({ contestId: request.params.contestId, entryId: request.params.entryId, userId, code: err.code }, 'contest update entry route forbidden');
        return sendError(reply, 403, err.code, err.message);
      }
      if (err instanceof ContestEntryOperationError) {
        logger.warn({ contestId: request.params.contestId, entryId: request.params.entryId, userId, code: err.code }, 'contest update entry route rejected');
        return sendError(reply, err.code === 'CONTEST_TIEBREAKER_OUT_OF_RANGE' ? 422 : 400, err.code, err.message);
      }
      logger.error({ contestId: request.params.contestId, entryId: request.params.entryId, userId, err }, 'contest update entry route failed');
      throw err;
    }
  }

  async function deleteContest(
    request: FastifyRequest<{ Params: { contestId: string } }>,
    reply: FastifyReply,
  ) {
    const logger = createRequestContextLogger(request);
    logger.debug({ contestId: request.params.contestId }, 'contest delete route start');
    try {
      await contestService.deleteContest(request.params.contestId);
    } catch (err) {
      if (err instanceof ContestNotFoundError) {
        logger.warn({ contestId: request.params.contestId }, 'contest delete route missing contest');
        return sendError(reply, 404, 'CONTEST_NOT_FOUND', err.message);
      }
      if (err instanceof ContestOperationError) {
        logger.warn({ contestId: request.params.contestId, code: err.code }, 'contest delete route rejected');
        return sendError(reply, 400, err.code, err.message);
      }
      logger.error({ contestId: request.params.contestId, err }, 'contest delete route failed');
      throw err;
    }
    logger.info({ contestId: request.params.contestId }, 'contest delete route completed');
    return reply.code(204).send();
  }
}

/**
 * `createContest` (#245) — the one creation path. The body's refine carries the rule OpenAPI
 * cannot state structurally: a template, a configuration, or both. Creation itself is the
 * contest-management service's; the response is the canonical contest read.
 */
export function createCreateContestHandler(
  contestService: ContestService,
  contestManagementService: ContestManagementService,
) {
  return async function createContest(
    request: FastifyRequest<{ Params: { id: string }; Body: unknown }>,
    reply: FastifyReply,
  ) {
    const logger = createRequestContextLogger(request);
    // Fastify has already validated the structure against the published schema, so the failures
    // left for zod are the refines it cannot carry: neither a template nor a configuration
    // (CONTEST_CONFIGURATION_REQUIRED), or finishing places out of order or scoring more as they
    // fall (FST_ERR_VALIDATION, its details naming the field).
    const parsed = CreateContestRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      const issue = parsed.error.issues.at(0);
      const isPairingRule = issue?.code === 'custom' && issue.params?.['code'] === CONTEST_CONFIGURATION_REQUIRED;
      logger.warn({ leagueId: request.params.id, isPairingRule }, 'contest create route rejected');
      return sendValidationIssues(
        reply,
        isPairingRule ? CONTEST_CONFIGURATION_REQUIRED : 'FST_ERR_VALIDATION',
        issue?.message ?? 'Invalid contest create request.',
        parsed.error,
      );
    }
    try {
      const contestId = await contestManagementService.createContest(
        { leagueId: request.params.id },
        parsed.data,
      );
      const created = await contestService.getContest(contestId);
      if (!created) {
        throw new ContestNotFoundError(contestId);
      }
      logger.info({ contestId, leagueId: request.params.id }, 'contest create route completed');
      const [eventsById, entryCaps] = await Promise.all([
        contestService.findEventsForContests([created]),
        contestService.findEntryCaps([created]),
      ]);
      reply.code(201);
      return toContestResponse(created, eventsById, { entriesPerContest: entryCaps.get(created.id) ?? null, currentSlotId: contestService.findCurrentSlotIds([created]).get(created.id) ?? null, times: (await contestService.findContestTimes([created], eventsById)).get(created.id) ?? null });
    } catch (error) {
      logger.error({ leagueId: request.params.id, err: error }, 'contest create route failed');
      throw error;
    }
  };
}

/**
 * `getLeaguePlanUsage` (#972): what the league uses of its plan's caps now, for the commissioner
 * Plan page: each open championship year's sports leagues, and every contest still taking entries with its entries;
 * and what moving to each other plan would do and whether this viewer may (#3134), so the page
 * only shows the answer.
 */
export function createGetLeaguePlanUsageHandler(
  contestService: ContestService,
  contestManagementService: ContestManagementService,
  planEntitlements: Pick<PlanEntitlementsService, 'forLeague' | 'forPlan'>,
) {
  return async function getLeaguePlanUsage(
    request: FastifyRequest<{ Params: { id: string } }>,
  ): Promise<LeaguePlanUsageResponse> {
    const logger = createRequestContextLogger(request);
    const leagueId = request.params.id;
    const [years, openContests, current] = await Promise.all([
      contestManagementService.listOpenYearSportLeagues(leagueId),
      contestService.listOpenContestUsage(leagueId),
      planEntitlements.forLeague(leagueId),
    ]);
    const usage = { years, openContests };
    const planChanges = planChangePreviews(
      current,
      LEAGUE_PLANS.map((plan) => planEntitlements.forPlan(plan)),
      usage,
      { isRootAdmin: request.authUser?.isRootAdmin === true },
    );
    logger.debug({ leagueId, years: years.length, openContests: openContests.length, planChanges: planChanges.length }, 'league plan usage route completed');
    return toLeaguePlanUsageResponse(usage, planChanges);
  };
}
