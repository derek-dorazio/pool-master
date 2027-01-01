/**
 * The year in review (#872, #2666): once a league's championship year closes, each owner of a
 * squad that placed in it gets their squad's year by email. Nobody sends it: the close queues a
 * YEAR_IN_REVIEW_EMAILS job (`year-review-job-requests.ts`), and this service is its handler.
 *
 * What the email shows follows the league's features as `forLeagueRow` gives them (#2667): its
 * championship section only with CHAMPIONSHIP, its cups only with CUP_STANDINGS and its medal
 * counts only with TROPHY_SHELF, each squad's year read through `squadYearInPlan` as its squad page
 * reads it. A league with both the championship and the cups off gets none.
 *
 * Each email's outbox key is the league, the year and the person, so a job run again sends nobody
 * a second.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { LeagueRepository, SquadMembershipRepository, UserRepository } from '@poolmaster/shared/db';
import { EmailSubjectKind, isPlacedInChampionship, isPlacedInCup, PlanFeature, medalsOf, trophyForPlace, formatPersonName } from '@poolmaster/shared/domain';
import { championshipName } from '../../mappers/championship.mapper';
import { cupName } from '../../mappers/cups.mapper';
import {
  emailRecipientOf,
  buildSquadYearUrl,
  formatStandingPlace,
  formatTenthsOfPoints,
  type EmailService,
  type YearInReviewEmailData,
  type YearInReviewPlace,
} from '../email';
import { activeLeagueMembers } from '../notifications/league-members';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import { squadYearInPlan } from './plan-visibility';
import type { YearInReviewEmailsJobPayload } from './year-review-job-requests';
import type { SquadYearView } from './history-views';
import type { HistoryService } from './service';

export interface YearReviewServiceDeps {
  /** The league's members, whom the email goes to. */
  users: Pick<UserRepository, 'findActiveByLeague'>;
  history: Pick<HistoryService, 'getLeagueSquadYears'>;
  leagues: Pick<LeagueRepository, 'findById'>;
  /** The league's features with its switches (#2667): what the email may show. */
  planEntitlements: Pick<PlanEntitlementsService, 'forLeagueRow'>;
  squadMemberships: Pick<SquadMembershipRepository, 'findBySquads'>;
  email: Pick<EmailService, 'sendMany'>;
  appBaseUrl: string;
  logger?: Pick<FastifyBaseLogger, 'info'>;
}

/** How many emails a run queued, as a job answers. */
export interface YearReviewResult {
  changedCount: number;
}

/** Owns the year-in-review email: sending a closed year's review to every squad that placed in it. */
export class YearReviewService {
  constructor(private readonly deps: YearReviewServiceDeps) {}

  /** The YEAR_IN_REVIEW_EMAILS job: one email per active owner of each squad that placed in the year. */
  async sendJobYear({ leagueId, championshipYear }: YearInReviewEmailsJobPayload): Promise<YearReviewResult> {
    const league = await this.deps.leagues.findById(leagueId);
    if (league === null) return { changedCount: 0 };
    const { features } = this.deps.planEntitlements.forLeagueRow(league);
    if (!features.has(PlanFeature.CHAMPIONSHIP) && !features.has(PlanFeature.CUP_STANDINGS)) {
      this.deps.logger?.info({ action: 'history.yearReview.switchedOff', data: { leagueId, championshipYear } }, 'Year in review not sent: the league has no championship or cups');
      return { changedCount: 0 };
    }
    const squadYears = (await this.deps.history.getLeagueSquadYears(leagueId, championshipYear)).flatMap((view) => {
      const squadYear = squadYearInPlan(view, features);
      const data = yearInReviewData(squadYear, features);
      return data === null ? [] : [{ squadYear, data }];
    });
    const [members, memberships] = await Promise.all([
      activeLeagueMembers(this.deps.users, leagueId),
      this.deps.squadMemberships.findBySquads(squadYears.map(({ squadYear }) => squadYear.squad.id)),
    ]);
    const membersById = new Map(members.map((member) => [member.id, member]));
    const squadsById = new Map(squadYears.map((row) => [row.squadYear.squad.id, row]));
    const sends = memberships.flatMap((membership) => {
      const user = membersById.get(membership.userId);
      const squad = squadsById.get(membership.squadId);
      if (user === undefined || squad === undefined) return [];
      return [{
        to: emailRecipientOf(user),
        league: { id: league.id, name: league.name, leagueCode: league.leagueCode, plan: league.plan },
        about: { kind: EmailSubjectKind.LEAGUE_YEAR, leagueId: league.id, championshipYear },
        data: {
          ...squad.data,
          userName: formatPersonName(user),
          leagueName: league.name,
          squadYearUrl: buildSquadYearUrl(this.deps.appBaseUrl, league.leagueCode, championshipYear, membership.squadId),
        },
      }];
    });
    // One outbox write for every owner (#1459), however many squads placed.
    await this.deps.email.sendMany('YEAR_IN_REVIEW', sends);
    this.deps.logger?.info({ action: 'history.yearReview.sent', data: { leagueId, championshipYear, emailCount: sends.length } }, 'Sent the year in review');
    return { changedCount: sends.length };
  }
}

/**
 * A squad's year as its email tells it, or null when it placed in nothing the email shows. The
 * year comes as `squadYearInPlan` leaves it: no championship row without CHAMPIONSHIP, no cups
 * without CUP_STANDINGS.
 */
function yearInReviewData(squadYear: SquadYearView, features: ReadonlySet<PlanFeature>): Omit<YearInReviewEmailData, 'userName' | 'leagueName' | 'squadYearUrl'> | null {
  const { championship, year } = squadYear;
  const placed = championship !== null && isPlacedInChampionship(championship.standing) ? championship : null;
  const cups = squadYear.cups
    .filter((cup) => isPlacedInCup(cup.standing))
    .map((cup): YearInReviewPlace => ({
      name: cupName(cup.cup),
      place: formatStandingPlace(cup.standing),
      squadCount: cup.squadCount,
      points: formatTenthsOfPoints(cup.standing.points),
      trophy: cup.standing.trophy,
    }));
  if (placed === null && cups.length === 0) return null;
  return {
    squadName: squadYear.squad.name,
    year,
    championship: features.has(PlanFeature.CHAMPIONSHIP)
      ? {
        place: placed === null ? null : {
          name: championshipName(year, placed.cupName),
          place: formatStandingPlace(placed.standing),
          squadCount: placed.squadCount,
          points: formatTenthsOfPoints(placed.standing.points),
          trophy: placed.isOver ? trophyForPlace(placed.standing.position, placed.standing.points) : null,
        },
        medals: features.has(PlanFeature.TROPHY_SHELF)
          ? { ...(placed?.standing.medals ?? medalsOf([])), played: placed?.standing.played ?? 0 }
          : null,
      }
      : null,
    cups,
  };
}
