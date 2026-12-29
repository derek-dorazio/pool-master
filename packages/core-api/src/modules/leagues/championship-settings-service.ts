/**
 * The one save of a league's championship settings (#4123): whether the league championship and
 * the league's cups show (`LeagueFeatureSwitchService`), and what they are called, score and count
 * (`LeagueService.updateCupSettings`). Each keeps its own rules; this only runs the two together.
 */

import type { League } from '@poolmaster/shared/domain';
import type { LeagueFeatureSwitches } from '@poolmaster/shared/db';
import { featuresInPlan, type PlanEntitlementsService } from '../plans/plan-entitlements-service';
import type { LeagueFeatureSwitchService } from './feature-switch-service';
import type { LeagueService, UpdateLeagueCupSettingsInput } from './service';

export interface LeagueChampionshipSettingsServiceDeps {
  switches: Pick<LeagueFeatureSwitchService, 'update'>;
  leagues: Pick<LeagueService, 'updateCupSettings'>;
  planEntitlements: Pick<PlanEntitlementsService, 'forLeague'>;
}

/** Saves everything the Championship settings page holds, or none of it. */
export class LeagueChampionshipSettingsService {
  constructor(private readonly deps: LeagueChampionshipSettingsServiceDeps) {}

  /**
   * Saves the switches, then the cup settings, in the route's one unit of work, so a refused part
   * leaves the league as it was; answers the league as saved. A setting the league's plan leaves
   * out must be sent as it stands: a change to it is refused with PLAN_FEATURE_NOT_INCLUDED.
   */
  async save(leagueId: string, settings: LeagueFeatureSwitches & UpdateLeagueCupSettingsInput): Promise<League> {
    // The plan's features, a switched-off part's among them: a commissioner turns it on again here.
    const planFeatures = featuresInPlan(await this.deps.planEntitlements.forLeague(leagueId));
    await this.deps.switches.update(leagueId, settings, planFeatures);
    return this.deps.leagues.updateCupSettings(leagueId, settings, planFeatures);
  }
}
