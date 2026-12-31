/**
 * A league's championship and cups switches (#2667): a commissioner turns the league championship
 * or the league's cups and trophy shelf off, and on again. OFF hides the part and sends nothing
 * about it; the cups are still crowned and the year still closes, so turning it on loses nothing.
 * What a switch takes away is PlanEntitlementsService's to work out; this only saves them.
 */

import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type { LeagueFeatureSwitches, LeagueFeatureSwitchRepository, LeagueRepository } from '@poolmaster/shared/db';
import { PlanFeature, type League } from '@poolmaster/shared/domain';
import { PlanFeatureNotIncludedError } from '../plans/plan-feature-error';
import { LeagueNotFoundError, LeagueOperationError } from './service';
import { isLeagueReadOnly } from './league-read-only';

export interface LeagueFeatureSwitchServiceDeps {
  leagues: Pick<LeagueRepository, 'findById'>;
  switches: LeagueFeatureSwitchRepository;
  logger?: FastifyBaseLogger;
  now: Clock;
}

/** Owns a league's championship and cups switches. */
export class LeagueFeatureSwitchService {
  private readonly now: Clock;

  constructor(private readonly deps: LeagueFeatureSwitchServiceDeps) {
    this.now = deps.now;
  }

  /**
   * Saves both switches of an active league, and the setup guide's step the first time; answers the
   * league. `planFeatures` are its plan's features, switched off or not (`featuresInPlan`): a part
   * the plan leaves out must keep its switch as it stands.
   */
  async update(leagueId: string, switches: LeagueFeatureSwitches, planFeatures: ReadonlySet<PlanFeature>): Promise<League> {
    const league = await this.deps.leagues.findById(leagueId);
    if (!league) throw new LeagueNotFoundError(leagueId);
    if (isLeagueReadOnly(league)) {
      this.deps.logger?.warn({ action: 'league.featureSwitches.inactive', data: { leagueId } }, 'Refused a switch change on an inactive league');
      throw new LeagueOperationError('Inactive leagues are read-only outside lifecycle actions', 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE');
    }
    const lockedChange = switches.championshipSwitch !== league.championshipSwitch && !planFeatures.has(PlanFeature.CHAMPIONSHIP)
      ? PlanFeature.CHAMPIONSHIP
      : switches.cupsSwitch !== league.cupsSwitch && !planFeatures.has(PlanFeature.CUP_STANDINGS) ? PlanFeature.CUP_STANDINGS : null;
    if (lockedChange !== null) {
      this.deps.logger?.warn({ action: 'league.featureSwitches.notInPlan', data: { leagueId, feature: lockedChange } }, 'Refused a switch change on a part the league\'s plan lacks');
      throw new PlanFeatureNotIncludedError(lockedChange);
    }
    await this.deps.switches.save(leagueId, { championshipSwitch: switches.championshipSwitch, cupsSwitch: switches.cupsSwitch }, this.now());
    const updated = await this.deps.leagues.findById(leagueId);
    if (!updated) throw new LeagueNotFoundError(leagueId);
    this.deps.logger?.info({ action: 'league.featureSwitches.saved', data: { leagueId, championshipSwitch: switches.championshipSwitch, cupsSwitch: switches.cupsSwitch } }, 'Saved the league championship and cups switches');
    return updated;
  }
}
