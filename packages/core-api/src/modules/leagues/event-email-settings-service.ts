/**
 * How a league's commissioners hear about upcoming events (#851): which sport leagues, and either
 * "Coming up soon" (C1) and "Ready for contests" (C2) for each event or a weekly digest instead.
 * Which sport leagues are the league's favorites (#2709): its favorites only while it has any, else
 * every sport league. A league setting, set by its commissioners; a new league has no favorites
 * and hears one email per event.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { LeagueFavoriteSportLeagueRepository, LeagueRepository, SportLeagueRepository } from '@poolmaster/shared/db';
import { CodedError, EventEmailDelivery, PlanFeature, type League, isLeagueReadOnly } from '@poolmaster/shared/domain';
import type { UpdateLeagueEventEmailSettingsRequest } from '@poolmaster/shared/dto';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import { planFeatureNotIncludedError } from '../plans/plan-feature-error';
import { leagueNotFoundError } from './service';

export interface LeagueEventEmailSettingsServiceDeps {
  leagues: Pick<LeagueRepository, 'findById'>;
  favorites: Pick<LeagueFavoriteSportLeagueRepository, 'findByLeague' | 'saveEventEmailSettings'>;
  sportLeagues: Pick<SportLeagueRepository, 'findExistingIds'>;
  planEntitlements: Pick<PlanEntitlementsService, 'forLeagueRow'>;
  logger?: FastifyBaseLogger;
}

/** What a save of the event email settings leaves: every value its form holds. */
export interface SavedEventEmailSettings {
  league: League;
  favoriteSportLeagueIds: string[];
}

/** Owns how a league's commissioners hear about upcoming events. */
export class LeagueEventEmailSettingsService {
  constructor(private readonly deps: LeagueEventEmailSettingsServiceDeps) {}

  /**
   * Replaces the league's favorite sport leagues and delivery. Each id must be a sport league;
   * repeats count once. A favorite whose sport league is turned off is not on the form, so it is
   * kept whatever is sent (#4267). The weekly digest stands in for "Coming up soon", so turning it on needs
   * that email in the league's plan; one email per event, or a digest the league already has, is
   * saved on every plan. Answers the league and its favorites as saved, in the platform's order.
   */
  async update(leagueId: string, updates: UpdateLeagueEventEmailSettingsRequest): Promise<SavedEventEmailSettings> {
    const league = await this.deps.leagues.findById(leagueId);
    if (!league) throw leagueNotFoundError(leagueId);
    if (isLeagueReadOnly(league)) {
      throw new CodedError('LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE', 'Inactive leagues are read-only outside lifecycle actions');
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
      throw planFeatureNotIncludedError(PlanFeature.EMAIL_EVENT_COMING_UP);
    }
    const favorites = [...new Set(updates.favoriteSportLeagueIds)];
    const known = new Set(await this.deps.sportLeagues.findExistingIds(favorites));
    const unknown = favorites.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      this.deps.logger?.warn({
        action: 'league.updateEventEmailSettings.unknownSportLeague',
        data: { leagueId, unknown },
      }, 'Rejected event email settings naming an unknown sport league');
      throw new CodedError('SPORT_LEAGUE_NOT_FOUND', `Not a sport league: ${unknown.join(', ')}`);
    }
    await this.deps.favorites.saveEventEmailSettings(leagueId, { favoriteSportLeagueIds: favorites, eventEmailDelivery: updates.eventEmailDelivery });
    const updated = await this.deps.leagues.findById(leagueId);
    if (!updated) throw leagueNotFoundError(leagueId);
    this.deps.logger?.info({
      action: 'league.updateEventEmailSettings.success',
      data: { leagueId, favoriteCount: favorites.length, eventEmailDelivery: updates.eventEmailDelivery },
    }, 'Updated league event email settings');
    return { league: updated, favoriteSportLeagueIds: await this.deps.favorites.findByLeague(leagueId) };
  }
}
