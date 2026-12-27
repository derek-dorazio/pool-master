/**
 * League mappers — domain/Prisma row → DTO.
 *
 * #202 step 3.4: there is ONE league projection. There used to be two —
 * `toLeagueSummaryDto` and `toLeagueDetailDto`, the second calling the first and adding a
 * field — and both took an options bag of viewer fields (`memberType`,
 * `leagueRelationship`, `isRootAdmin`) that access rule A8 has since removed from the DTO.
 * With the viewer context gone, the only remaining inputs are the league row and its two
 * counts, so the options bag went with them.
 */
import type { LeagueDto, LeagueFavoriteSportLeaguesResponse, LeagueSetupGuideDto } from '@poolmaster/shared/dto';
import type { League } from '@poolmaster/shared/domain';
import type { PlanEntitlements } from '../modules/plans/plan-entitlements-service';
import type { LeagueActivityCounts } from '../modules/leagues/service';
import type { LeagueSetupGuide } from '../modules/leagues/setup-guide-service';
import { toPlanEntitlementsDto } from './plans.mapper';
import type { LeaguePickerSports } from '../modules/leagues/event-email-settings-service';

/** `entitlements` is what the league's plan allows now, from the plan entitlements service (#945). */
export function toLeagueDto(
  league: League,
  entitlements: PlanEntitlements,
  /** Required: a response that left them out used to send zeros the client then cached (#1208). */
  counts: LeagueActivityCounts,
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
    memberCount: counts.memberCount,
    activeContestCount: counts.activeContestCount,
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
    steps: guide.steps.map((step) => ({ step: step.step, isDone: step.isDone, doneBy: step.doneBy, count: step.count })),
  };
}

/** A league's favorite sport leagues (#2709), in order, and the sports Create contest lists for it (#3953), as the service decides them. */
export function toLeagueFavoriteSportLeaguesDto({ favorites, sports, preferredSport, preferredSportLeagueId }: LeaguePickerSports): LeagueFavoriteSportLeaguesResponse {
  return {
    favoriteSportLeagueIds: favorites.map((favorite) => favorite.sportLeagueId),
    sports,
    preferredSport,
    preferredSportLeagueId,
  };
}
