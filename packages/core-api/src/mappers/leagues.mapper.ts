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
import type { LeagueContextResponse, LeagueDto, LeagueEventEmailSettingsResponse, LeagueSettingsResponse, LeagueSetupGuideDto } from '@poolmaster/shared/dto';
import type { League, LeagueViewerActions } from '@poolmaster/shared/domain';
import type { PlanEntitlements } from '../modules/plans/plan-entitlements-service';
import type { LeagueSettings } from '../modules/leagues/league-settings-service';
import type { LeagueViewerSeats } from '../modules/leagues/league-viewer-seats';
import type { LeagueSetupGuide } from '../modules/leagues/setup-guide-service';
import { mapLeagueMembershipToDto } from './leagues-extra.mapper';
import { toPlanEntitlementsDto } from './plans.mapper';
import { toSquadMembershipDto } from './squads.mapper';
import { toMemberUserDto } from './users.mapper';

/** `entitlements` is what the league's plan allows now, from the plan entitlements service (#945). */
export function toLeagueDto(
  league: League,
  entitlements: PlanEntitlements,
  /** When its gifted plan ends while it runs, else null: `PlanEntitlementsService.giftEndsAt`'s answer (#2417). */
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

/** What the API decided about the viewer in the league, each answered by its owner's function. */
export type LeagueViewerAnswers = Pick<LeagueContextResponse, 'managesLeague' | 'seesSetupGuide' | 'changeRefusal' | keyof LeagueViewerActions>;

/** The league context: the league, the seats the viewer holds in it (`leagueViewerSeatsOf`) and what they may do there now. */
export function toLeagueContextResponse(league: LeagueDto, seats: LeagueViewerSeats, answers: LeagueViewerAnswers): LeagueContextResponse {
  return {
    league,
    membership: seats.league && mapLeagueMembershipToDto(seats.league.membership, seats.league.user),
    squadMembership: seats.squad && toSquadMembershipDto(seats.squad.membership, seats.squad.user),
    squadName: seats.squad && seats.squad.membership.squadName,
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

/** What the League settings pages show (#4390): the commissioners by name and the favorite sport leagues, each in the order the service reads them, how far ahead the "Coming up soon" email goes, and why the league cannot be deleted. */
export function toLeagueSettingsResponse({ commissioners, choosableSportLeagues, favoriteSportLeagueIds, comingUpEmailLeadDays, deleteRefusal }: LeagueSettings): LeagueSettingsResponse {
  return { commissioners: commissioners.map(toMemberUserDto), choosableSportLeagues: choosableSportLeagues.map(({ id, name }) => ({ id, name })), favoriteSportLeagueIds: [...favoriteSportLeagueIds], comingUpEmailLeadDays, deleteRefusal };
}

/** What a save of the favorites and the event email settings answers (#4390): the league, and its favorites as saved, in the order the service reads them. */
export function toLeagueEventEmailSettingsResponse(league: LeagueDto, favoriteSportLeagueIds: readonly string[]): LeagueEventEmailSettingsResponse {
  return { league, favoriteSportLeagueIds: [...favoriteSportLeagueIds] };
}
