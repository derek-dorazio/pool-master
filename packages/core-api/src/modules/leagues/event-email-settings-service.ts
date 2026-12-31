/**
 * How a league's commissioners hear about upcoming events (#851): which sport leagues, and either
 * "Coming up soon" (C1) and "Ready for contests" (C2) for each event or a weekly digest instead.
 * Which sport leagues are the league's favorites (#2709): its favorites only while it has any, else
 * every sport league. A league setting, set by its commissioners; a new league has no favorites
 * and hears one email per event.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { LeagueFavoriteSportLeagueRepository, LeagueRepository, SportLeagueRepository } from '@poolmaster/shared/db';
import { EventEmailDelivery, PlanFeature, type League } from '@poolmaster/shared/domain';
import type { UpdateLeagueEventEmailSettingsRequest } from '@poolmaster/shared/dto';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import { PlanFeatureNotIncludedError } from '../plans/plan-feature-error';
import { LeagueNotFoundError, LeagueOperationError } from './service';
import { isLeagueReadOnly } from './league-read-only';

export interface LeagueEventEmailSettingsServiceDeps {
  leagues: Pick<LeagueRepository, 'findById'>;
  favorites: Pick<LeagueFavoriteSportLeagueRepository, 'findByLeague' | 'saveEventEmailSettings'>;
  sportLeagues: Pick<SportLeagueRepository, 'findExistingIds'>;
  planEntitlements: Pick<PlanEntitlementsService, 'forLeagueRow'>;
  logger?: FastifyBaseLogger;
}

/** Owns how a league's commissioners hear about upcoming events. */
export class LeagueEventEmailSettingsService {
  constructor(private readonly deps: LeagueEventEmailSettingsServiceDeps) {}

  /**
   * The league's favorite sport league ids, in the platform's sport league order, for its settings
   * and the favorites form. Don't use for: Create contest's menu (`CreateContestMenuReader.menuOf`,
   * which gives the favorites with the leagues it uses).
   */
  async favoritesOf(leagueId: string): Promise<string[]> {
    return this.deps.favorites.findByLeague(leagueId);
  }

  /**
   * Replaces the league's favorite sport leagues and delivery. Each id must be a sport league;
   * repeats count once. The weekly digest stands in for "Coming up soon", so turning it on needs
   * that email in the league's plan; one email per event, or a digest the league already has, is
   * saved on every plan.
   */
  async update(leagueId: string, updates: UpdateLeagueEventEmailSettingsRequest): Promise<League> {
    const league = await this.deps.leagues.findById(leagueId);
    if (!league) throw new LeagueNotFoundError(leagueId);
    if (isLeagueReadOnly(league)) {
      throw new LeagueOperationError(
        'Inactive leagues are read-only outside lifecycle actions',
        'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE',
      );
    }
    if (
      updates.eventEmailDelivery === EventEmailDelivery.WEEKLY_DIGEST
      && league.eventEmailDelivery !== EventEmailDelivery.WEEKLY_DIGEST
      && !this.deps.planEntitlements.forLeagueRow(league).features.has(PlanFeature.EMAIL_EVENT_COMING_UP)
    ) {
      this.deps.logger?.warn({
        action: 'league.updateEventEmailSettings.notInPlan',
        data: { leagueId, feature: PlanFeature.EMAIL_EVENT_COMING_UP },
      }, 'Refused the weekly digest on a plan without its emails');
      throw new PlanFeatureNotIncludedError(PlanFeature.EMAIL_EVENT_COMING_UP);
    }
    const favorites = [...new Set(updates.favoriteSportLeagueIds)];
    const known = new Set(await this.deps.sportLeagues.findExistingIds(favorites));
    const unknown = favorites.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      this.deps.logger?.warn({
        action: 'league.updateEventEmailSettings.unknownSportLeague',
        data: { leagueId, unknown },
      }, 'Rejected event email settings naming an unknown sport league');
      throw new LeagueOperationError(`Not a sport league: ${unknown.join(', ')}`, 'SPORT_LEAGUE_NOT_FOUND');
    }
    await this.deps.favorites.saveEventEmailSettings(leagueId, { favoriteSportLeagueIds: favorites, eventEmailDelivery: updates.eventEmailDelivery });
    const updated = await this.deps.leagues.findById(leagueId);
    if (!updated) throw new LeagueNotFoundError(leagueId);
    this.deps.logger?.info({
      action: 'league.updateEventEmailSettings.success',
      data: { leagueId, favoriteCount: favorites.length, eventEmailDelivery: updates.eventEmailDelivery },
    }, 'Updated league event email settings');
    return updated;
  }
}
