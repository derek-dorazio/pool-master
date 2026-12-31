import type { ContestConfigTemplateDto, ContestEventListResponse, CreateContestMenuResponse, ContestOfferingDto, ContestOfferingListResponse, ContestOfferingParticipantListResponse, ContestStartDto, ContestTemplateConfigurationDto, ContestConfigTemplateChoiceDto, ContestTypesCatalogResponse, EffectiveTierDto, HowToPlayCatalogResponse } from '@poolmaster/shared/dto';
import {
  byeCountsAsWin,
  contestRulesLimits,
  fixedEntryLimitOf,
  contestFormatForContestType,
  contestScoringBounds,
  ContestType,
  ContestEventGroupOrder,
  explicitOrderValues,
  getSportDefinition,
  isParticipantScoring,
  isPickEmScoring,
  ScoringDefinition,
  type CheckTimes,
  type ContestConfigTemplate,
  type TemplateChoice,
  type ContestRules,
  type ContestScoring,
} from '@poolmaster/shared/domain';
import { toCheckTimes } from './contest-board.mapper';
import type { SportEventTierGroup } from '../modules/events/sport-event-tier-service';
import type { LeagueContestOffering } from '../modules/contest-management/offerings';
import type { OfferingParticipant } from '../modules/contest-management/offering-participants-reader';
import type { ContestStart, LeagueContestEventList, OfferingsEvent } from '../modules/contest-management/service';
import type { CreateContestMenu } from '../modules/contest-management/create-contest-menu';
import type { ContestTypeCatalogSport, ContestTypeCatalogTile } from '../modules/contest-config-templates/service';

/**
 * A stored scoring its contest type cannot take (#3379): every write pairs them (the template's
 * update and a contest's create and rules change refuse any other), so this is a data defect. It
 * names the template or contest and fails the read, never answering a guess.
 */
class ScoringNotOfContestTypeError extends Error {
  constructor(owner: string, contestType: ContestType, scoringDefinition: ScoringDefinition) {
    super(`${owner} is a ${contestType} contest but stores ${scoringDefinition} scoring it cannot take`);
    this.name = 'ScoringNotOfContestTypeError';
  }
}

/** Each contest type's rules with the scoring it takes (#3379), before the entry limit or row ids. */
type RulesWithScoring = ContestTemplateConfigurationDto extends infer Each
  ? Each extends unknown ? Omit<Each, 'maxEntriesPerSquad'> : never
  : never;

/**
 * A contest's or template's rules with its scoring, as one value typed by its contest type
 * (#3379): each type carries the scoring it takes. `owner` names the row for the error.
 */
export function withScoringOfType(rules: ContestRules, scoring: ContestScoring, owner: string): RulesWithScoring {
  const refuse = (): never => {
    throw new ScoringNotOfContestTypeError(owner, rules.contestType, scoring.scoringDefinition);
  };
  switch (rules.contestType) {
    case ContestType.TIERED:
    case ContestType.BUDGET_PICK:
    case ContestType.RANDOM_DRAW:
    case ContestType.CLUTCH_CARD:
      return { ...rules, scoring: isParticipantScoring(scoring) ? scoring : refuse() };
    case ContestType.BRACKET:
      return { ...rules, scoring: scoring.scoringDefinition === ScoringDefinition.KNOCKOUT_ROUND_POINTS ? scoring : refuse() };
    case ContestType.PICK_EM:
      return { ...rules, scoring: isPickEmScoring(scoring) ? scoring : refuse() };
    case ContestType.SURVIVOR:
      return {
        ...rules,
        scoring: scoring.scoringDefinition === ScoringDefinition.CORRECT_PICK && scoring.settings === null
          ? { scoringDefinition: scoring.scoringDefinition }
          : refuse(),
      };
    case ContestType.SQUARES:
      return { ...rules, scoring: scoring.scoringDefinition === ScoringDefinition.SQUARES_PERIOD_WIN ? scoring : refuse() };
  }
}

/** A template as the API answers it; `pollRankCount` is its league's weekly poll size (#2165), null with no poll. */
export function mapContestConfigTemplateDto(
  template: ContestConfigTemplate,
  pollRankCount: number | null,
): ContestConfigTemplateDto {
  return { ...mapContestTemplateChoiceDto(template, pollRankCount), slots: template.slots.map((slot) => ({ ...slot })) };
}

/** A template as Create contest's choices send it (#3977): everything a whole template has but its slots. */
export function mapContestTemplateChoiceDto(
  template: TemplateChoice,
  pollRankCount: number | null,
): ContestConfigTemplateChoiceDto {
  return {
    id: template.id,
    sportLeagueId: template.sportLeagueId,
    coverageMode: template.coverageMode,
    contestFormat: contestFormatForContestType(template.contestType),
    contestType: template.contestType,
    templateKey: template.templateKey,
    name: template.name,
    description: template.description,
    sortOrder: template.sortOrder,
    isDefault: template.isDefault,
    active: template.active,
    configuration: { ...withScoringOfType(template.rules, template.scoring, `Contest template ${template.id}`), maxEntriesPerSquad: template.maxEntriesPerSquad },
    rulesLimits: contestRulesLimits(pollRankCount),
    fixedEntryLimit: fixedEntryLimitOf(template.contestType),
    scoringBounds: contestScoringBounds(),
    byeCountsAsWin: byeCountsAsWin(template.contestType),
    tiebreaker: template.tiebreaker,
  };
}

/**
 * An offering as Create contest reads it (#2020): the facts `eventLevelOfferingsOf`, `OfferingParticipantsReader` and `setUpOfferingsOf` computed that a screen
 * shows, and the league's contest already running it (#3460).
 */
function toContestOfferingDto(offering: LeagueContestOffering): ContestOfferingDto {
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
    openingReason: offering.openingReason,
    isDefault: offering.isDefault,
    needsGame: offering.needsGame,
    previewRefusal: offering.previewRefusal,
    tierSet: offering.tierSet === null ? null : { tierCount: offering.tierSet.tierCount, tieredRosterChoices: offering.tierSet.tieredRosterChoices.map((choice) => ({ ...choice })) },
    participantCount: offering.participantCount,
    existingContestId: offering.existingContestId,
    sameFormatRunning: offering.sameFormatRunning.map((running) => ({ contestId: running.contestId, templateId: running.templateId })),
  };
}

/** Create contest's Set up answer (#3960): one event's offerings, and the event as the header shows it. */
export function toContestOfferingListResponse(offerings: readonly LeagueContestOffering[], event: OfferingsEvent, times: CheckTimes): ContestOfferingListResponse {
  return {
    ...toCheckTimes(times),
    offerings: offerings.map(toContestOfferingDto),
    event: {
      sportEventId: event.sportEventId,
      name: event.name,
      weekName: event.weekName,
      sport: event.sport,
      startDate: event.startDate.toISOString(),
      championshipYear: event.championshipYear,
      hasStarted: event.hasStarted,
      nextSlotName: event.nextSlotName,
    },
  };
}

/** The names behind an offering's participant count (#3453), in the order the reader gives them. */
export function toContestOfferingParticipantListResponse(participants: readonly OfferingParticipant[]): ContestOfferingParticipantListResponse {
  return { participants: participants.map(({ participantId, name }) => ({ participantId, name })) };
}

/** Create contest's event list (#3960): the listings in their groups, each group once, READY first, with what its empty message names (#3977). */
export function toContestEventListResponse({ listings, comingSoonWithinWeeks, nextLaterStartDate, times }: LeagueContestEventList): ContestEventListResponse {
  return {
    ...toCheckTimes(times),
    comingSoonWithinWeeks,
    nextLaterStartDate: nextLaterStartDate === null ? null : nextLaterStartDate.toISOString(),
    groups: explicitOrderValues(ContestEventGroupOrder).flatMap((group) => {
      const events = listings.filter((listing) => listing.group === group).map(({ event, contestTypes }) => ({
        sportEventId: event.id,
        name: event.name,
        weekName: event.weekName,
        startDate: event.startDate.toISOString(),
        contestTypes: contestTypes.map((type) => ({ contestType: type.contestType, runningContestIds: [...type.runningContestIds] })),
      }));
      return events.length === 0 ? [] : [{ group, events }];
    }),
  };
}

/**
 * How to Play's answer (#3977) from the service's one grouping: each sport's and sport league's
 * formats with the setup that shows each, and no variations, which the page never shows.
 */
export function toHowToPlayCatalogResponse(sports: readonly ContestTypeCatalogSport[]): HowToPlayCatalogResponse {
  const tileOf = (tile: ContestTypeCatalogTile) => ({ contestType: tile.contestType, featured: { ...tile.featured } });
  return {
    sports: sports.map((sport) => ({
      sport: sport.sport,
      name: sport.name,
      urlSegment: sport.urlSegment,
      tiles: sport.tiles.map(tileOf),
      leagues: sport.leagues.map((league) => ({ sportLeagueId: league.sportLeagueId, name: league.name, urlSegment: league.urlSegment, tiles: league.tiles.map(tileOf) })),
    })),
  };
}

/**
 * Contest types' answer (#3977) from the service's one grouping: each sport league's tiles with
 * every setup, and no sport-level tiles, which the page never shows.
 */
export function toContestTypesCatalogResponse(sports: readonly ContestTypeCatalogSport[]): ContestTypesCatalogResponse {
  const tileOf = (tile: ContestTypeCatalogTile) => ({ contestType: tile.contestType, featured: { ...tile.featured }, variations: tile.variations.map((setup) => ({ ...setup })) });
  return {
    sports: sports.map((sport) => ({
      sport: sport.sport,
      name: sport.name,
      urlSegment: sport.urlSegment,
      leagues: sport.leagues.map((league) => ({ sportLeagueId: league.sportLeagueId, name: league.name, urlSegment: league.urlSegment, tiles: league.tiles.map(tileOf) })),
    })),
  };
}

/** Create contest's side menu (#3960), each sport named by its definition as the sport league list names it. */
export function toCreateContestMenuResponse(menu: CreateContestMenu): CreateContestMenuResponse {
  return {
    yourLeagues: menu.yourLeagues.map((league) => ({ ...league })),
    sports: menu.sports.map((sport) => ({
      sport: sport.sport,
      name: getSportDefinition(sport.sport).name,
      urlSegment: sport.urlSegment,
      isUsed: sport.isUsed,
      leagues: sport.leagues.map((league) => ({ ...league })),
    })),
    openingSportLeagueId: menu.openingSportLeagueId,
    years: menu.years.map((year) => ({ championshipYear: year.championshipYear, sportLeagueIds: [...year.sportLeagueIds] })),
  };
}

/** A start Change event lists (#3960). */
export function toContestStartDto(start: ContestStart): ContestStartDto {
  return {
    sportEventId: start.sportEventId,
    startingSlotId: start.startingSlotId,
    label: start.label,
    startsAt: start.startsAt?.toISOString() ?? null,
    isCurrent: start.isCurrent,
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
      // No salary: only a tiered contest has tiers here, and salary is budget-only (#3450).
      tierOrderIndex: participant.tierOrderIndex,
    })),
  }));
}

