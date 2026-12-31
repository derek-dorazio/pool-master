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
import type { LeagueDto, LeagueEventEmailSettingsResponse, LeagueSettingsResponse, LeagueSetupGuideDto } from '@poolmaster/shared/dto';
import type { League } from '@poolmaster/shared/domain';
import type { PlanEntitlements } from '../modules/plans/plan-entitlements-service';
import type { LeagueSettings } from '../modules/leagues/league-settings-service';
import type { LeagueSetupGuide } from '../modules/leagues/setup-guide-service';
import { toPlanEntitlementsDto } from './plans.mapper';
import { toMemberUserDto } from './users.mapper';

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

/** A league's setup guide (#2705), as `LeagueSetupGuideService` worked it out. */
export function toLeagueSetupGuideDto(guide: LeagueSetupGuide): LeagueSetupGuideDto {
  return {
    isShown: guide.isShown,
    steps: guide.steps.map((step) => ({ step: step.step, isDone: step.isDone, doneBy: step.doneBy })),
  };
}

/** What the League settings pages show (#4390): the commissioners by name and the favorite sport leagues, each in the order the service reads them. */
export function toLeagueSettingsResponse({ commissioners, favoriteSportLeagueIds }: LeagueSettings): LeagueSettingsResponse {
  return { commissioners: commissioners.map(toMemberUserDto), favoriteSportLeagueIds: [...favoriteSportLeagueIds] };
}

/** What a save of the favorites and the event email settings answers (#4390): the league, and its favorites as saved, in the order the service reads them. */
export function toLeagueEventEmailSettingsResponse(league: LeagueDto, favoriteSportLeagueIds: readonly string[]): LeagueEventEmailSettingsResponse {
  return { league, favoriteSportLeagueIds: [...favoriteSportLeagueIds] };
}
