import { buildEventPagePath, getSportDefinition, type EventPageAddress } from '@poolmaster/shared/domain';
import type { EventPageDto, EventPageOfferDto, EventPageScoringProfilesResponse } from '@poolmaster/shared/dto';
import type { EventPageOfferView, EventPageScoringProfileView, EventPageView } from '../modules/event-pages/service';
import { mapContestConfigTemplateDto } from './contest-management.mapper';

export function toEventPageOfferDto(view: EventPageOfferView): EventPageOfferDto {
  return {
    id: view.offer.id,
    template: mapContestConfigTemplateDto(view.offer.template, view.rulesLimits),
    sortOrder: view.offer.sortOrder,
    isPrimary: view.offer.isPrimary,
    state: view.state,
    setUpRefusal: view.setUpRefusal,
    nextSlot: {
      seasonSlotId: view.nextSlot.seasonSlotId,
      sportEventId: view.nextSlot.sportEventId,
      name: view.nextSlot.name,
      weekName: view.nextSlot.weekName,
      championshipYear: view.nextSlot.championshipYear,
      startDate: view.nextSlot.startDate?.toISOString() ?? null,
      endDate: view.nextSlot.endDate?.toISOString() ?? null,
      hasStarted: view.nextSlot.hasStarted,
    },
    closesAt: view.closesAt?.toISOString() ?? null,
  };
}

export function toEventPageScoringProfileDto({ profile, sportLeagueNames }: EventPageScoringProfileView): EventPageScoringProfilesResponse['scoringProfiles'][number] {
  return { code: profile.code, weights: profile.weights.map(({ stat, points, perUnits }) => ({ stat, points, perUnits })), sportLeagueNames };
}

function toAddressDto(address: EventPageAddress) {
  return {
    sport: address.sport,
    sportName: getSportDefinition(address.sport).name,
    sportUrlSegment: address.sportUrlSegment,
    sportLeagueUrlSegment: address.sportLeagueUrlSegment,
    urlSegment: address.urlSegment,
    path: buildEventPagePath(address),
  };
}

export function toEventPageDto(view: EventPageView): EventPageDto {
  return {
    id: view.page.id,
    ...toAddressDto(view.page),
    displayOrder: view.page.displayOrder,
    isActive: view.page.isActive,
    redirectTo: view.page.redirectTo === null ? null : toAddressDto(view.page.redirectTo),
    sportLeagueId: view.page.sportLeagueId,
    sportLeagueName: view.page.sportLeagueName,
    primaryOfferId: view.primaryOfferId,
    offers: view.offers.map(toEventPageOfferDto),
  };
}
