/**
 * How a league's commissioners hear about upcoming events (#851): which sport leagues, and either
 * "Coming up soon" (C1) and "Ready for contests" (C2) for each event or a weekly digest instead.
 * Which sport leagues are the league's favorites (#2709): its favorites only while it has any, else
 * every sport league. A league setting, set by its commissioners; a new league has no favorites
 * and hears one email per event.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { LeagueFavoriteSportLeagueRepository, LeagueRepository, SportLeagueRepository } from '@poolmaster/shared/db';
import type { League, Sport } from '@poolmaster/shared/domain';
import type { UpdateLeagueEventEmailSettingsRequest } from '@poolmaster/shared/dto';
import { LeagueNotFoundError, LeagueOperationError } from './service';
import { isActiveLeague } from '@poolmaster/shared/domain';
import { sportContestTypesOf, type SportLeagueService } from '../sport-catalog/sport-league-service';
import { sportsInPickerOrder } from './favorite-sports';

/** A league's favorites and the sports Create contest lists for it (#3953). */
export interface LeaguePickerSports {
  /** The league's favorite sport leagues, in the platform's sport league order. */
  favorites: { sportLeagueId: string; sport: Sport }[];
  /** The sports a contest can be made in now, the favorites' sports first, then the rest in display order. */
  sports: Sport[];
  /** The sport of the first favorite whose sport is offered; null with none. Always one of `sports`. */
  preferredSport: Sport | null;
  /** That favorite: the sport league Create contest opens on. Null exactly when `preferredSport` is. */
  preferredSportLeagueId: string | null;
}

export interface LeagueEventEmailSettingsServiceDeps {
  leagues: Pick<LeagueRepository, 'findById'>;
  favorites: LeagueFavoriteSportLeagueRepository;
  sportLeagues: Pick<SportLeagueRepository, 'findAll'>;
  /** The sport leagues with what they offer (#2020), which says which sports a contest can be made in (`sportContestTypesOf`). */
  sportLeagueSummaries: Pick<SportLeagueService, 'listSportLeagues'>;
  logger?: FastifyBaseLogger;
}

/** Owns how a league's commissioners hear about upcoming events. */
export class LeagueEventEmailSettingsService {
  constructor(private readonly deps: LeagueEventEmailSettingsServiceDeps) {}

  /**
   * The league's favorites, in the platform's sport league order, and the sports Create contest lists for it as chips (#2722, #3953): the
   * offered sports (`sportContestTypesOf`'s, one of whose sport leagues is on) in picker order
   * (`sportsInPickerOrder`: the favorites' sports first), and the favorite it opens on: the first
   * whose sport is offered.
   */
  async pickerSportsOf(leagueId: string): Promise<LeaguePickerSports> {
    const [favorites, sportLeagues] = await Promise.all([this.deps.favorites.findByLeague(leagueId), this.deps.sportLeagueSummaries.listSportLeagues()]);
    const offered = sportContestTypesOf(sportLeagues).filter((entry) => entry.isOffered).map((entry) => entry.sport);
    const sports = sportsInPickerOrder(favorites, offered).filter((sport) => offered.includes(sport));
    const preferred = favorites.find((favorite) => sports.includes(favorite.sport)) ?? null;
    return { favorites, sports, preferredSport: preferred?.sport ?? null, preferredSportLeagueId: preferred?.sportLeagueId ?? null };
  }

  /** Replaces the league's favorite sport leagues and delivery. Each id must be a sport league; repeats count once. */
  async update(leagueId: string, updates: UpdateLeagueEventEmailSettingsRequest): Promise<League> {
    const league = await this.deps.leagues.findById(leagueId);
    if (!league) throw new LeagueNotFoundError(leagueId);
    if (!isActiveLeague(league)) {
      throw new LeagueOperationError(
        'Inactive leagues are read-only outside lifecycle actions',
        'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE',
      );
    }
    const favorites = [...new Set(updates.favoriteSportLeagueIds)];
    const known = new Set((await this.deps.sportLeagues.findAll({})).map((sportLeague) => sportLeague.id));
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
