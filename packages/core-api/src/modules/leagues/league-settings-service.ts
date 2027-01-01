import type { LeagueFavoriteSportLeagueRepository, LeagueMembershipRepository, NamedPerson } from '@poolmaster/shared/db';

/** What the League settings pages show a commissioner beyond the league itself. */
export interface LeagueSettings {
  /** The active commissioners, earliest joiner first. */
  commissioners: NamedPerson[];
  /** In the platform's sport league order. */
  favoriteSportLeagueIds: string[];
}

export interface LeagueSettingsServiceDeps {
  memberships: Pick<LeagueMembershipRepository, 'findCommissionerNames'>;
  favorites: Pick<LeagueFavoriteSportLeagueRepository, 'findByLeague'>;
}

/** Answers what the League settings pages show (#4390). */
export class LeagueSettingsService {
  constructor(private readonly deps: LeagueSettingsServiceDeps) {}

  /**
   * One league's commissioners and favorite sport leagues, for its settings pages, in three
   * statements however many of either it has.
   * Don't use for: a fact another page wants about a league, or Create contest's menu
   * (`CreateContestMenuReader.menuOf`, which gives the favorites with the leagues it uses).
   */
  async settingsOf(leagueId: string): Promise<LeagueSettings> {
    const [commissioners, favoriteSportLeagueIds] = await Promise.all([
      this.deps.memberships.findCommissionerNames(leagueId),
      this.deps.favorites.findByLeague(leagueId),
    ]);
    return { commissioners, favoriteSportLeagueIds };
  }
}
