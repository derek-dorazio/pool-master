/**
 * A league's championship and cups switches (#2667): a commissioner turns the league championship
 * or the league's cups and trophy shelf off, and on again. OFF hides the part and sends nothing
 * about it; the cups are still crowned and the year still closes, so turning it on loses nothing.
 * What a switch takes away is PlanEntitlementsService's to work out; this only saves them.
 */

import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type { LeagueFeatureSwitchRepository, LeagueRepository } from '@poolmaster/shared/db';
import type { League } from '@poolmaster/shared/domain';
import type { UpdateLeagueFeatureSwitchesRequest } from '@poolmaster/shared/dto';
import { LeagueNotFoundError, LeagueOperationError } from './service';
import { isActiveLeague } from '@poolmaster/shared/domain';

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

  /** Saves both switches of an active league, and the setup guide's step the first time; answers the league. */
  async update(leagueId: string, switches: UpdateLeagueFeatureSwitchesRequest): Promise<League> {
    const league = await this.deps.leagues.findById(leagueId);
    if (!league) throw new LeagueNotFoundError(leagueId);
    if (!isActiveLeague(league)) {
      this.deps.logger?.warn({ action: 'league.featureSwitches.inactive', data: { leagueId } }, 'Refused a switch change on an inactive league');
      throw new LeagueOperationError('Inactive leagues are read-only outside lifecycle actions', 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE');
    }
    await this.deps.switches.save(leagueId, { championshipSwitch: switches.championshipSwitch, cupsSwitch: switches.cupsSwitch }, this.now());
    const updated = await this.deps.leagues.findById(leagueId);
    if (!updated) throw new LeagueNotFoundError(leagueId);
    this.deps.logger?.info({ action: 'league.featureSwitches.saved', data: { leagueId, ...switches } }, 'Saved the league championship and cups switches');
    return updated;
  }
}
