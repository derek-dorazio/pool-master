import type { EmailTemplateDefinitionReader, LeagueFavoriteSportLeagueRepository, LeagueMembershipRepository, LeagueRepository, NamedPerson } from '@poolmaster/shared/db';
import { leagueDeleteRefusal, type LeagueDeleteRefusal } from '@poolmaster/shared/domain';
import { leagueNotFoundError } from './service';

/** What the League settings pages show a commissioner beyond the league itself. */
export interface LeagueSettings {
  /** The active commissioners, earliest joiner first. */
  commissioners: NamedPerson[];
  /** In the platform's sport league order. */
  favoriteSportLeagueIds: string[];
  /** How many days before an event its "Coming up soon" email goes, the same for every league (#4382). */
  comingUpEmailLeadDays: number;
  /** Why the league cannot be permanently deleted now, by the rule the delete refuses by; null when it can. */
  deleteRefusal: LeagueDeleteRefusal | null;
}

export interface LeagueSettingsServiceDeps {
  /** How many days ahead the "Coming up soon" email goes (#4441). */
  emailTemplateDefinitions: Pick<EmailTemplateDefinitionReader, 'definitionOf'>;
  leagues: Pick<LeagueRepository, 'findById'>;
  memberships: Pick<LeagueMembershipRepository, 'findCommissionerNames'>;
  favorites: Pick<LeagueFavoriteSportLeagueRepository, 'findByLeague'>;
}

/** Answers what the League settings pages show (#4390). */
export class LeagueSettingsService {
  constructor(private readonly deps: LeagueSettingsServiceDeps) {}

  /**
   * One league's commissioners and favorite sport leagues, and whether it can be deleted, for its
   * settings pages, in four statements however many of either it has.
   * Don't use for: a fact another page wants about a league, or Create contest's menu
   * (`CreateContestMenuReader.menuOf`, which gives the favorites with the leagues it uses).
   */
  async settingsOf(leagueId: string): Promise<LeagueSettings> {
    const [league, commissioners, favoriteSportLeagueIds] = await Promise.all([
      this.deps.leagues.findById(leagueId),
      this.deps.memberships.findCommissionerNames(leagueId),
      this.deps.favorites.findByLeague(leagueId),
    ]);
    if (!league) throw leagueNotFoundError(leagueId);
    return { commissioners, favoriteSportLeagueIds, comingUpEmailLeadDays: this.deps.emailTemplateDefinitions.definitionOf('EVENT_COMING_UP').comingUpDays, deleteRefusal: leagueDeleteRefusal(league) };
  }
}
