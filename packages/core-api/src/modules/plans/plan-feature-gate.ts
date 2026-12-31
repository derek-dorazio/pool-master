/**
 * The plan feature gate (#948): the `preHandler` that refuses a route whose plan features the
 * league's plan lacks, with 403 PLAN_FEATURE_NOT_INCLUDED, or LEAGUE_FEATURE_SWITCHED_OFF for one its
 * commissioners switched off, and in `details` the missing feature and, for a viewer who may change
 * the league, the step that gets it (#4312).
 * It asks the plan entitlements service about features, never about a plan.
 *
 * A lower plan hides a view; it never deletes what is behind it, so moving back up shows it again
 * (the #581 plan, *Moving to a lower plan*). Root admins do not bypass it: the
 * plan belongs to the league, not to who is looking, so a root admin testing a lower plan sees
 * what its members see. It runs after the route's membership gate, which settles who may ask.
 */

import type { FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import type { LeagueChampionshipYearRepository, LeagueMembershipRepository, LeagueRepository } from '@poolmaster/shared/db';
import { PlanFeature, RefusalOffer } from '@poolmaster/shared/domain';
import { sendError } from '../../core/error-handler';
import { LeagueNotFoundError } from '../leagues/service';
import { managesLeague } from '../leagues/league-manager';
import { isLeagueReadOnly } from '../leagues/league-read-only';
import { leagueFromPath } from '../leagues/permissions';
import type { PlanEntitlementsService } from './plan-entitlements-service';
import { PlanFeatureNotIncludedError } from './plan-feature-error';

/** Sends 403 PLAN_FEATURE_NOT_INCLUDED with the missing feature in `details`, never naming a plan. */
function sendPlanFeatureNotIncluded(reply: FastifyReply, error: PlanFeatureNotIncludedError) {
  return sendError(reply, 403, error.code, error.message, error.details);
}

/**
 * The championship year a request reads, when it reads one: a closed year (#2021), one the
 * league has finished, also needs PAST_YEARS. Undefined reads the current year.
 */
export interface PlanFeatureYearGate {
  /** The year from the request itself, or read from the row it names (a cup's Season, #961); null or none when it names no year that can be closed. */
  yearOf: (request: FastifyRequest) => number | undefined | Promise<number | null>;
  closedYears: Pick<LeagueChampionshipYearRepository, 'isClosed'>;
}

/** What the gate reads: the league's entitlements, and who may change the league, for what it offers. */
export interface PlanFeatureGateReads {
  planEntitlements: Pick<PlanEntitlementsService, 'forLeague'>;
  leagues: Pick<LeagueRepository, 'findById'>;
  leagueMemberships: Pick<LeagueMembershipRepository, 'findByLeagueAndUser'>;
}

/**
 * Whether the viewer may change the league's plan and settings, so a refusal offers them the way
 * there: they manage it (`managesLeague`) and it takes changes (`isLeagueReadOnly`). Asked only once
 * a request is refused.
 */
async function mayChangeLeague(reads: Pick<PlanFeatureGateReads, 'leagues' | 'leagueMemberships'>, leagueId: string, viewer: FastifyRequest['authUser']): Promise<boolean> {
  if (!viewer) return false;
  const league = await reads.leagues.findById(leagueId);
  if (league === null || isLeagueReadOnly(league)) return false;
  return managesLeague(viewer, await reads.leagueMemberships.findByLeagueAndUser(leagueId, viewer.userId));
}

export interface PlanFeatureGateOptions {
  year?: PlanFeatureYearGate;
}

/** How a route's OpenAPI description says what the gate refuses, for the features it needs. */
export function describePlanFeatureGate(features: readonly PlanFeature[], pastYears = false): string {
  const needed = [...features, ...(pastYears ? ['PAST_YEARS for a championship year the league has closed'] : [])].join(', ');
  return `403 PLAN_FEATURE_NOT_INCLUDED, its \`details\` a \`PlanFeatureRefusalDetails\` naming the feature missing and, to a viewer who may change the plan, offering SEE_PLANS, unless the league's plan has ${needed} (root admins too).`;
}

/** The features a request needs: the route's own, and PAST_YEARS for a closed year. */
export function featuresNeeded(features: readonly PlanFeature[], readsClosedYear: boolean): PlanFeature[] {
  return readsClosedYear ? [...features, PlanFeature.PAST_YEARS] : [...features];
}

/**
 * Refuses the request unless the plan of the league named by `:id` has every one of `features`.
 * A league that does not exist answers 404 LEAGUE_NOT_FOUND.
 */
export function requirePlanFeatures(
  reads: PlanFeatureGateReads,
  features: readonly PlanFeature[],
  options: PlanFeatureGateOptions = {},
): preHandlerAsyncHookHandler {
  return async function checkPlanFeatures(request, reply): Promise<void> {
    const logger = request.contextLogger;
    const leagueId = await leagueFromPath(request, reply);
    if (leagueId === null) {
      return;
    }
    let has: ReadonlySet<PlanFeature>;
    let switchedOff: ReadonlySet<PlanFeature>;
    try {
      ({ features: has, switchedOff } = await reads.planEntitlements.forLeague(leagueId));
    } catch (error) {
      if (error instanceof LeagueNotFoundError) {
        await sendError(reply, 404, 'LEAGUE_NOT_FOUND', error.message);
        return;
      }
      throw error;
    }
    const year = await options.year?.yearOf(request);
    const readsClosedYear = typeof year === 'number' && options.year !== undefined && await options.year.closedYears.isClosed({ leagueId, championshipYear: year });
    const missing = featuresNeeded(features, readsClosedYear).find((feature) => !has.has(feature));
    if (missing === undefined) {
      return;
    }
    const mayChange = await mayChangeLeague(reads, leagueId, request.authUser);
    if (switchedOff.has(missing)) {
      logger.info({
        action: 'planFeature.gate.switchedOff',
        data: { leagueId, feature: missing, userId: request.authUser?.userId ?? null },
      }, 'Refused a feature the league\'s commissioners switched off');
      await sendError(reply, 403, 'LEAGUE_FEATURE_SWITCHED_OFF', 'This league\'s commissioners turned this off.', {
        feature: missing,
        offers: mayChange ? RefusalOffer.OPEN_CHAMPIONSHIP_SETTINGS : null,
      });
      return;
    }
    logger.info({
      action: 'planFeature.gate.denied',
      data: { leagueId, feature: missing, userId: request.authUser?.userId ?? null },
    }, 'Refused a feature the league\'s plan does not include');
    await sendPlanFeatureNotIncluded(reply, new PlanFeatureNotIncludedError(missing, mayChange ? RefusalOffer.SEE_PLANS : null));
  };
}
