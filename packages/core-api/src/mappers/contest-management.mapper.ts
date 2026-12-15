import type { ContestConfigTemplateDto, ContestOfferingDto, EffectiveTierDto } from '@poolmaster/shared/dto';
import { byeCountsAsWin, contestRulesLimits, fixedEntryLimitOf, contestFormatForContestType, contestScoringBounds, type ContestConfigTemplate } from '@poolmaster/shared/domain';
import type { SportEventTierGroup } from '../modules/events/sport-event-tier-service';
import type { ContestOffering } from '../modules/contest-management/offerings';

/** A template as the API answers it; `pollRankCount` is its league's weekly poll size (#2165), null with no poll. */
export function mapContestConfigTemplateDto(
  template: ContestConfigTemplate,
  pollRankCount: number | null,
): ContestConfigTemplateDto {
  return {
    id: template.id,
    sportLeagueId: template.sportLeagueId,
    coverageMode: template.coverageMode,
    slots: template.slots.map((slot) => ({ ...slot })),
    contestFormat: contestFormatForContestType(template.contestType),
    contestType: template.contestType,
    templateKey: template.templateKey,
    name: template.name,
    description: template.description,
    sortOrder: template.sortOrder,
    isDefault: template.isDefault,
    active: template.active,
    configuration: { ...template.rules, maxEntriesPerSquad: template.maxEntriesPerSquad },
    rulesLimits: contestRulesLimits(pollRankCount),
    fixedEntryLimit: fixedEntryLimitOf(template.contestType),
    scoring: template.scoring,
    scoringBounds: contestScoringBounds(),
    byeCountsAsWin: byeCountsAsWin(template.contestType),
    tiebreaker: template.tiebreaker,
  };
}

/** An offering as Create contest reads it (#2020): the facts `offeringsOf` computed that a screen shows. */
export function toContestOfferingDto(offering: ContestOffering): ContestOfferingDto {
  return {
    templateId: offering.templateId,
    contestType: offering.contestType,
    sportLeagueId: offering.sportLeagueId,
    sportLeagueSeasonId: offering.sportLeagueSeasonId,
    sportEventId: offering.sportEventId,
    startingSlotId: offering.startingSlotId,
    seasonSlotIds: [...offering.seasonSlotIds],
    label: offering.label,
    suggestedName: offering.suggestedName,
    startsAt: offering.startsAt?.toISOString() ?? null,
    endsAt: offering.endsAt?.toISOString() ?? null,
    opening: offering.opening,
    teams: offering.teams.map((team) => ({ ...team })),
  };
}

/**
 * Maps SportEventTierService's tier-grouped shape to the read-only
 * ContestManagementDetailDto.effectiveTiers echo (plans/124 §4.6/§5.3).
 * Structurally the same projection the root-admin toAdminSportEventTierGroupDto
 * mapper does — the commissioner surface is read-only where the root-admin
 * one is editable, but both read SportEventTierService's effective tiers.
 */
export function toEffectiveTierDtoList(
  tiers: SportEventTierGroup[],
): EffectiveTierDto[] {
  return tiers.map((tier) => ({
    tierKey: tier.tierKey,
    tierNumber: tier.tierNumber,
    assignments: tier.participants.map((participant) => ({
      sportEventParticipantId: participant.sportEventParticipantId,
      participantId: participant.participantId,
      tierOrderIndex: participant.tierOrderIndex,
      price: participant.price,
    })),
  }));
}

