/**
 * Create contest's side menu for one office league (#3960): every active sport league under its
 * sport, both in the platform's order, with the league's own marks over it: which sport leagues it
 * uses under its plan, and its "Your leagues" group (those it uses, then its favorites). Every
 * office league sees every sport and league; the plan's cap is createContest's refusal, not the menu's.
 */
import type { LeagueFavoriteSportLeagueRepository, SportLeagueRepository, SportRepository } from '@poolmaster/shared/db';
import type { Sport } from '@poolmaster/shared/domain';
import type { ContestManagementService } from './service';

/** One sport league of the menu. */
export interface CreateContestMenuLeague {
  sportLeagueId: string;
  name: string;
  urlSegment: string;
  /** Its sport's URL segment. */
  sportUrlSegment: string;
  /** Whether the league's contests use it in an open championship year (`listOpenYearSportLeagues`). */
  isUsed: boolean;
}

/** One sport of the menu, with its active leagues. */
export interface CreateContestMenuSport {
  sport: Sport;
  urlSegment: string;
  /** Whether one of its leagues is used. */
  isUsed: boolean;
  /** The league a link naming the sport alone opens: its first in the platform's order. */
  openingSportLeagueId: string;
  leagues: CreateContestMenuLeague[];
}

export interface CreateContestMenu {
  /** The used sport leagues, then the favorites not already there, each once: empty with neither. */
  yourLeagues: CreateContestMenuLeague[];
  sports: CreateContestMenuSport[];
  /** The page's opening league when its link names none: the first of `yourLeagues`, else the first sport's own; null only with no active sport league. */
  openingSportLeagueId: string | null;
  /** Each open championship year's sports leagues used, oldest first, as the Plan page counts them. */
  years: { championshipYear: number; sportLeagueIds: string[] }[];
}

export interface CreateContestMenuReaderDeps {
  sports: Pick<SportRepository, 'findAll'>;
  sportLeagues: Pick<SportLeagueRepository, 'findAll'>;
  favorites: Pick<LeagueFavoriteSportLeagueRepository, 'findByLeague'>;
  /** The one owner of "used under the plan" (#947, #2021). */
  openYears: Pick<ContestManagementService, 'listOpenYearSportLeagues'>;
}

/** Reads Create contest's side menu. */
export class CreateContestMenuReader {
  constructor(private readonly deps: CreateContestMenuReaderDeps) {}

  /**
   * The league's menu: the sports and their active leagues in the platform's order (the
   * repository's, so nothing re-sorts them), each marked used when the league's contests use it in
   * an open championship year, the "Your leagues" group, and the league the page opens on. Four reads, whatever the league has:
   * the sports, the sport leagues, the league's favorites and its open years' sports leagues.
   *
   * Use for: Create contest's list page. Don't use for: the league's favorites alone, for its
   * settings (`LeagueEventEmailSettingsService.favoritesOf`), what the Plan page counts
   * (`ContestManagementService.listOpenYearSportLeagues`), or one sport league's events
   * (`ContestManagementService.listContestEvents`).
   */
  async menuOf(leagueId: string): Promise<CreateContestMenu> {
    const [sportRows, sportLeagues, favorites, years] = await Promise.all([
      this.deps.sports.findAll(),
      this.deps.sportLeagues.findAll({}),
      this.deps.favorites.findByLeague(leagueId),
      this.deps.openYears.listOpenYearSportLeagues(leagueId),
    ]);
    const used = new Set(years.flatMap((year) => year.sportLeagueIds));
    const sportsById = new Map(sportRows.map((row) => [row.id, row]));
    const sports = new Map<string, CreateContestMenuSport>();
    const leaguesById = new Map<string, CreateContestMenuLeague>();
    for (const sportLeague of sportLeagues) {
      const sportRow = sportsById.get(sportLeague.sportId);
      if (!sportLeague.isActive || sportRow === undefined) continue;
      const league: CreateContestMenuLeague = { sportLeagueId: sportLeague.id, name: sportLeague.name, urlSegment: sportLeague.urlSegment, sportUrlSegment: sportRow.urlSegment, isUsed: used.has(sportLeague.id) };
      leaguesById.set(league.sportLeagueId, league);
      const sport = sports.get(sportRow.id) ?? { sport: sportRow.sport, urlSegment: sportRow.urlSegment, isUsed: false, openingSportLeagueId: league.sportLeagueId, leagues: [] };
      sports.set(sportRow.id, { ...sport, isUsed: sport.isUsed || league.isUsed, leagues: [...sport.leagues, league] });
    }
    const menuOrder = [...leaguesById.values()];
    const favoriteIds = new Set(favorites);
    const yourLeagues = [
      ...menuOrder.filter((league) => league.isUsed),
      ...menuOrder.filter((league) => !league.isUsed && favoriteIds.has(league.sportLeagueId)),
    ];
    const menuSports = [...sports.values()];
    return { yourLeagues, sports: menuSports, openingSportLeagueId: yourLeagues.at(0)?.sportLeagueId ?? menuSports.at(0)?.openingSportLeagueId ?? null, years };
  }
}
