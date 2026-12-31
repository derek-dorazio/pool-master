/**
 * League mappers — domain/Prisma row → DTO.
 *
 * #202 step 3.4: there is ONE league projection. There used to be two —
 * `toLeagueSummaryDto` and `toLeagueDetailDto`, the second calling the first and adding a
 * field — and both took an options bag of viewer fields (`memberType`,
 * `leagueRelationship`, `isRootAdmin`) that access rule A8 has since removed from the DTO.
 * With the viewer context gone the options bag went with it, and so did the member and contest
 * counts (#4106): a league carries no count of a list.
 */
import type { SquadMembershipWithSquadName } from '@poolmaster/shared/db';
import type { LeagueContextResponse, LeagueDto, LeagueFavoriteSportLeaguesResponse, LeagueSetupGuideDto } from '@poolmaster/shared/dto';
import { isActiveMembership, isActiveSquadMembership, type League, type LeagueMembership, type User } from '@poolmaster/shared/domain';
import type { PlanEntitlements } from '../modules/plans/plan-entitlements-service';
import type { LeagueViewerActions } from '../modules/leagues/league-manager';
import type { LeagueSetupGuide } from '../modules/leagues/setup-guide-service';
import { mapLeagueMembershipToDto } from './leagues-extra.mapper';
import { toPlanEntitlementsDto } from './plans.mapper';
import { toSquadMembershipDto } from './squads.mapper';

/** `entitlements` is what the league's plan allows now, from the plan entitlements service (#945). */
export function toLeagueDto(
  league: League,
  entitlements: PlanEntitlements,
  /** When its gifted plan ends while it runs, else null: `leagueGiftEndsAt`'s answer (#2417). */
  giftEndsAt: Date | null,
): LeagueDto {
  return {
    id: league.id,
    leagueCode: league.leagueCode,
    name: league.name,
    description: league.description ?? null,
    status: league.status,
    iconKey: league.iconKey,
    createdAt: league.createdAt.toISOString(),
    cupName: league.cupName,
    platformPointsProfileId: league.platformPointsProfileId,
    platformChampionshipProfileId: league.platformChampionshipProfileId,
    hallOfLameVisible: league.hallOfLameVisible,
    planEntitlements: toPlanEntitlementsDto(entitlements),
    planRenewsAt: league.planRenewsAt.toISOString(),
    giftEndsAt: giftEndsAt?.toISOString() ?? null,
    eventEmailDelivery: league.eventEmailDelivery,
    championshipSwitch: league.championshipSwitch,
    cupsSwitch: league.cupsSwitch,
  };
}

/** The viewer's own edges in a league as read, any status, and the viewer they both embed. */
export interface LeagueViewerEdges {
  viewer: User | null;
  membership: LeagueMembership | null;
  squadMembership: SquadMembershipWithSquadName | null;
}

/** What the API decided about the viewer in the league, each answered by its owner's function. */
export type LeagueViewerAnswers = Pick<LeagueContextResponse, 'managesLeague' | 'seesSetupGuide' | 'changeRefusal' | keyof LeagueViewerActions>;

/**
 * The league context: the league, the viewer's edges in it and what they may do there now. An edge
 * that has ended is not sent (#4383): a root admin may still read a league they left, and its
 * answer says they hold no seat there.
 */
export function toLeagueContextResponse(
  league: LeagueDto,
  { viewer, membership, squadMembership }: LeagueViewerEdges,
  answers: LeagueViewerAnswers,
): LeagueContextResponse {
  const holdsSquad = viewer !== null && squadMembership !== null && isActiveSquadMembership(squadMembership);
  return {
    league,
    membership: isActiveMembership(membership) && viewer ? mapLeagueMembershipToDto(membership, viewer) : null,
    squadMembership: holdsSquad ? toSquadMembershipDto(squadMembership, viewer) : null,
    squadName: holdsSquad ? squadMembership.squadName : null,
    ...answers,
  };
}

/** A league's setup guide (#2705), as `LeagueSetupGuideService` worked it out. */
export function toLeagueSetupGuideDto(guide: LeagueSetupGuide): LeagueSetupGuideDto {
  return {
    isShown: guide.isShown,
    steps: guide.steps.map((step) => ({ step: step.step, isDone: step.isDone, doneBy: step.doneBy })),
  };
}

/** A league's favorite sport leagues (#2709), in order, as the service reads them. Create contest's menu is `toCreateContestMenuResponse`. */
export function toLeagueFavoriteSportLeaguesDto(favoriteSportLeagueIds: readonly string[]): LeagueFavoriteSportLeaguesResponse {
  return { favoriteSportLeagueIds: [...favoriteSportLeagueIds] };
}
