/**
 * Contest route handlers — contest CRUD within a league.
 */

import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  CONTEST_CONFIGURATION_REQUIRED,
  CreateContestRequestSchema,
  UpdateContestEntryRequestSchema,
  type ContestListResponse,
  type ContestEntryStandingQuery,
  type ContestLeaderboardQuery,
  type PredictionLeaderboardQuery,
  type WeeklyLeaderboardQuery,
  type MyContestEntryListResponse,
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
  toMyContestEntryListResponse,
} from '../../mappers/contests.mapper';
import { sendLeaderboard } from './leaderboard-etag';
import { toBoardReadResponse } from '../../mappers/contest-board.mapper';
import { createRequestContextLogger } from '../../core/logger';
import { sendError, sendValidationIssues } from '../../core/error-handler';
import { LEAGUE_PLANS } from '@poolmaster/shared/domain';
import { toLeaguePlanUsageResponse } from '../../mappers/plans.mapper';
import { planChangePreviews } from '../plans/plan-change-preview';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import type { ContestEntryStandingService } from './entry-standing';
import type { ContestDetail, ContestService, ContestViewer } from './service';
import type { EntryReminderOffer, EntryReminderSends } from '../notifications/entry-reminder-sends';
import {
  type ContestManagementService,
} from '../contest-management/service';
import {
  ContestEntryAccessError,
  ContestEntryNotFoundError,
  ContestNotFoundError,
  ContestOperationError,
} from './service';
import { ContestEntryOperationError, EntryGuessRefusedError, EntryNameTakenError } from './entry-operation-error';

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

/** A commissioner's offer of the contest's entry reminder (#4109); null for a viewer who does not manage it, for whom nothing is read. */
function entryReminderOfferOf(entryReminderSends: Pick<EntryReminderSends, 'offerOf'>, detail: ContestDetail): Promise<EntryReminderOffer | null> {
  return detail.canManage ? entryReminderSends.offerOf(detail.contest, detail.entriesOpen) : Promise.resolve(null);
}

/** The contest route handlers; each calls `ContestService`, and the contest page `EntryReminderSends` for its commissioner's offer, and holds no rule of its own. */
export function createContestHandlers(contestService: ContestService, entryReminderSends: Pick<EntryReminderSends, 'offerOf'>) {
  return {
    listCurrentContests,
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

  async function listCurrentContests(
    request: FastifyRequest<{ Params: { id: string } }>,
    _reply: FastifyReply,
  ): Promise<ContestListResponse> {
    const logger = createRequestContextLogger(request);
    logger.debug({ leagueId: request.params.id }, 'contest list route start');
    const list = await contestService.listCurrentContests(request.params.id, readContestViewer(request));
    logger.info({ leagueId: request.params.id, contestCount: list.contests.length }, 'contest list route completed');
    return toContestListResponse(list);
  }

  async function listMyEntries(
    request: FastifyRequest<{ Params: { id: string } }>,
    _reply: FastifyReply,
  ): Promise<MyContestEntryListResponse> {
    const logger = createRequestContextLogger(request);
    const userId = request.authUser?.userId as string;
    logger.debug({ leagueId: request.params.id, userId }, 'my contest entries route start');
    const mine = await contestService.listMyLeagueEntries(request.params.id, userId);
    logger.info({ leagueId: request.params.id, userId, entryCount: mine.entries.length }, 'my contest entries route completed');
    return toMyContestEntryListResponse(mine);
  }

  async function getContest(
    request: FastifyRequest<{ Params: { contestId: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    const logger = createRequestContextLogger(request);
    logger.debug({ contestId: request.params.contestId }, 'contest get route start');
    const detail = await contestService.getContestDetail(request.params.contestId, readContestViewer(request));
    if (!detail) {
      logger.warn({ contestId: request.params.contestId }, 'contest get route missing contest');
      return sendError(reply, 404, 'CONTEST_NOT_FOUND', 'Contest not found');
    }
    logger.info({
      contestId: request.params.contestId,
      myEntryCount: detail.myEntryIds.length,
    }, 'contest get route completed');
    // A commissioner's offer of the entry reminder (#4109): a member's page asks nothing about it.
    return reply.send(toContestResponse(detail, await entryReminderOfferOf(entryReminderSends, detail)));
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
    }, 'contest leaderboard route completed');
    return sendLeaderboard(request, reply, leaderboard, toBoardReadResponse);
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
    return sendLeaderboard(request, reply, leaderboard, toBoardReadResponse);
  }

  async function getPickEmLeaderboard(
    request: FastifyRequest<{ Params: { contestId: string }; Querystring: WeeklyLeaderboardQuery }>,
    reply: FastifyReply,
  ) {
    const logger = createRequestContextLogger(request);
    const userId = request.authUser?.userId as string;
    logger.debug({ contestId: request.params.contestId, userId }, 'pick\'em leaderboard route start');
    let leaderboard: Awaited<ReturnType<typeof contestService.getPickEmLeaderboard>>;
    try {
      leaderboard = await contestService.getPickEmLeaderboard(request.params.contestId, userId, { mine: request.query.mine, search: request.query.search });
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
    logger.info({ contestId: request.params.contestId, userId, etag: leaderboard.etag, entryCount: leaderboard.board.entries.length }, 'pick\'em leaderboard route completed');
    return sendLeaderboard(request, reply, leaderboard, toBoardReadResponse);
  }

  async function getSurvivorLeaderboard(
    request: FastifyRequest<{ Params: { contestId: string }; Querystring: WeeklyLeaderboardQuery }>,
    reply: FastifyReply,
  ) {
    const logger = createRequestContextLogger(request);
    const userId = request.authUser?.userId as string;
    logger.debug({ contestId: request.params.contestId, userId }, 'survivor leaderboard route start');
    let leaderboard: Awaited<ReturnType<typeof contestService.getSurvivorLeaderboard>>;
    try {
      leaderboard = await contestService.getSurvivorLeaderboard(request.params.contestId, userId, { mine: request.query.mine, search: request.query.search });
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
    logger.info({ contestId: request.params.contestId, userId, etag: leaderboard.etag, entryCount: leaderboard.board.entries.length }, 'survivor leaderboard route completed');
    return sendLeaderboard(request, reply, leaderboard, toBoardReadResponse);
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
        return sendError(reply, 400, err.code, err.message);
      }
      if (err instanceof EntryNameTakenError) {
        logger.warn({ contestId: request.params.contestId, entryId: request.params.entryId, userId, code: err.code }, 'contest update entry route refused the name');
        return sendError(reply, 400, err.code, err.message, err.details);
      }
      if (err instanceof EntryGuessRefusedError) {
        logger.warn({ contestId: request.params.contestId, entryId: request.params.entryId, userId, code: err.code }, 'contest update entry route refused the tiebreaker');
        return sendError(reply, err.code === 'CONTEST_TIEBREAKER_OUT_OF_RANGE' ? 422 : 400, err.code, err.message, err.details);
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
  entryReminderSends: Pick<EntryReminderSends, 'offerOf'>,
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
      const created = await contestService.getCreatedContestDetail(contestId, readContestViewer(request));
      if (!created) {
        throw new ContestNotFoundError(contestId);
      }
      logger.info({ contestId, leagueId: request.params.id }, 'contest create route completed');
      reply.code(201);
      return toContestResponse(created, await entryReminderOfferOf(entryReminderSends, created));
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
    const plans = LEAGUE_PLANS.map((plan) => planEntitlements.forPlan(plan));
    const planChanges = planChangePreviews(
      current,
      plans,
      usage,
      { isRootAdmin: request.authUser?.isRootAdmin === true },
    );
    logger.debug({ leagueId, years: years.length, openContests: openContests.length, planChanges: planChanges.length }, 'league plan usage route completed');
    return toLeaguePlanUsageResponse(usage, planChanges, plans);
  };
}
