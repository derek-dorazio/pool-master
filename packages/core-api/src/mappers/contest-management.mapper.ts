import type { ChosenGameChoicesResponse, ContestConfigTemplateDto, ContestEventListResponse, CreateContestMenuResponse, CreateContestSetUpResponse, CreateContestSetUpStartDto, ContestOfferingParticipantListResponse, ContestStartDto, ContestTemplateConfigurationDto, ContestConfigTemplateChoiceDto, ContestTypesCatalogResponse, EffectiveTierDto, HowToPlayCatalogResponse } from '@poolmaster/shared/dto';
import {
  byeCountsAsWin,
  contestScoringBounds,
  type ContestRulesLimits,
  ContestType,
  ContestEventGroupOrder,
  explicitOrderValues,
  gameKickoffOf,
  gameScheduleNaming,
  getSportDefinition,
  homeAwayOf,
  isParticipantScoring,
  isPickEmScoring,
  ScoringDefinition,
  type CheckTimes,
  type ContestConfigTemplate,
  type ChosenGameChoices,
  type SquaresGameChoice,
  type TemplateChoice,
  type ContestRules,
  type ContestScoring,
} from '@poolmaster/shared/domain';
import { toCheckTimes } from './contest-board.mapper';
import type { SportEventTierGroup } from '../modules/events/sport-event-tier-service';
import type { LeagueContestOffering } from '../modules/contest-management/offerings';
import type { SetUpContestType } from '../modules/contest-management/set-up-offerings';
import type { OfferingParticipant } from '../modules/contest-management/offering-participants-reader';
import type { ContestStart, LeagueContestEventList, OfferingsEvent } from '../modules/contest-management/service';
import type { CreateContestMenu } from '../modules/contest-management/create-contest-menu';
import type { ContestTypeCatalog, ContestTypeCatalogTile } from '../modules/contest-config-templates/service';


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
    throw new Error(`${owner} is a ${rules.contestType} contest but stores ${scoring.scoringDefinition} scoring it cannot take`);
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

/** A template as the API answers it; `rulesLimits` are its league's (`contestRulesLimits`). */
export function mapContestConfigTemplateDto(
  template: ContestConfigTemplate,
  rulesLimits: ContestRulesLimits,
): ContestConfigTemplateDto {
  return { ...mapContestTemplateChoiceDto(template, rulesLimits), slots: template.slots.map((slot) => ({ ...slot })) };
}

/** A template as Create contest's choices send it (#3977): everything a whole template has but its slots. */
export function mapContestTemplateChoiceDto(
  template: TemplateChoice,
  rulesLimits: ContestRulesLimits,
): ContestConfigTemplateChoiceDto {
  return {
    id: template.id,
    sportLeagueId: template.sportLeagueId,
    coverageMode: template.coverageMode,
    contestFormat: template.typeDefinition.contestFormat,
    contestType: template.contestType,
    templateKey: template.templateKey,
    name: template.name,
    description: template.description,
    sortOrder: template.sortOrder,
    isDefault: template.isDefault,
    active: template.active,
    configuration: { ...withScoringOfType(template.rules, template.scoring, `Contest template ${template.id}`), maxEntriesPerSquad: template.maxEntriesPerSquad },
    rulesLimits,
    fixedEntryLimit: template.typeDefinition.fixedEntryLimit,
    scoringBounds: contestScoringBounds(),
    byeCountsAsWin: byeCountsAsWin(template.typeDefinition),
    tiebreaker: template.tiebreaker,
  };
}

/** A Game a contest can be played on, with its kickoff (`gameKickoffOf`), its round and who plays where. */
function toChosenGameDto({ game, match }: SquaresGameChoice): ChosenGameChoicesResponse['games'][number]['game'] {
  const { isNeutralSite, sides } = gameScheduleNaming(game, match.sides);
  return {
    sportEventRoundMatchGameId: game.id,
    gameNumber: game.gameNumber,
    scheduledDate: gameKickoffOf(game, match)?.toISOString() ?? null,
    roundNumber: match.roundNumber,
    isNeutralSite,
    sides: sides.map(({ sideNumber, sportEventParticipantId }) => ({ sideNumber, sportEventParticipantId, homeAway: homeAwayOf(game, sideNumber) })),
  };
}

/** The Games a contest can be played on (#4655): the free ones with the name each suggests, and the used ones with the league's contest on each. */
export function toChosenGameChoicesResponse({ games, usedGames, defaultGameId, setUpRefusal }: ChosenGameChoices): ChosenGameChoicesResponse {
  return {
    games: games.map((choice) => ({ game: toChosenGameDto(choice), suggestedName: choice.suggestedName })),
    usedGames: usedGames.map((used) => ({ game: toChosenGameDto(used), existingContestId: used.existingContestId })),
    defaultSportEventRoundMatchGameId: defaultGameId,
    setUpRefusal,
  };
}

/** A start of a preset as Set up shows it (#4569): what `eventLevelOfferingsOf`, `OfferingParticipantsReader` and `setUpOfferingsOf` computed of its offering. */
function toSetUpStartDto(start: LeagueContestOffering): CreateContestSetUpStartDto {
  return {
    startingSlotId: start.startingSlotId,
    seasonSlotIds: [...start.seasonSlotIds],
    label: start.label,
    suggestedName: start.suggestedName,
    startsAt: start.startsAt?.toISOString() ?? null,
    endsAt: start.endsAt?.toISOString() ?? null,
    games: start.games,
    participantCount: start.participantCount,
    tierSet: start.tierSet === null ? null : { tierCount: start.tierSet.tierCount, tieredRosterChoices: start.tierSet.tieredRosterChoices.map((choice) => ({ ...choice })) },
    sameFormatRunning: start.sameFormatRunning.map((running) => ({ contestId: running.contestId, templateId: running.templateId })),
  };
}

/** Create contest's Set up answer (#4569): one event's contest types with their presets and starts, and the event as the header shows it. */
export function toCreateContestSetUpResponse(contestTypes: readonly SetUpContestType[], event: OfferingsEvent, times: CheckTimes): CreateContestSetUpResponse {
  return {
    ...toCheckTimes(times),
    contestTypes: contestTypes.map((type) => ({
      contestType: type.contestType,
      setUpRefusal: type.setUpRefusal,
      existingContestId: type.existingContestId,
      needsGame: type.needsGame,
      previewRefusal: type.previewRefusal,
      presets: type.presets.map((preset) => ({
        templateId: preset.templateId,
        templateKey: preset.templateKey,
        name: preset.name,
        description: preset.description,
        isDefault: preset.isDefault,
        starts: preset.starts.map(toSetUpStartDto),
      })),
    })),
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
 * How to Play's answer (#3977) from the service's one grouping: each way to play with the sports
 * that offer it, then each sport's and sport league's formats with the setup that shows each, and
 * no variations, which the page never shows.
 */
export function toHowToPlayCatalogResponse({ sports, waysToPlay }: ContestTypeCatalog): HowToPlayCatalogResponse {
  const tileOf = (tile: ContestTypeCatalogTile) => ({ contestType: tile.contestType, featured: { ...tile.featured } });
  return {
    waysToPlay: waysToPlay.map((way) => ({
      contestType: way.contestType,
      featured: { ...way.featured },
      sports: way.sports.map((sport) => ({ sport: sport.sport, name: sport.name, urlSegment: sport.urlSegment, leagueNames: [...sport.leagueNames] })),
    })),
    sports: sports.map((sport) => ({
      sport: sport.sport,
      name: sport.name,
      urlSegment: sport.urlSegment,
      contestTypeCount: sport.tileCount,
      tiles: sport.tiles.map(tileOf),
      leagues: sport.leagues.map((league) => ({ sportLeagueId: league.sportLeagueId, name: league.name, urlSegment: league.urlSegment, tiles: league.tiles.map(tileOf) })),
    })),
  };
}

/**
 * Contest types' answer (#3977) from the service's one grouping: each sport league's tiles with
 * every setup, and no sport-level tiles, which the page never shows.
 */
export function toContestTypesCatalogResponse({ sports }: ContestTypeCatalog): ContestTypesCatalogResponse {
  const tileOf = (tile: ContestTypeCatalogTile) => ({ contestType: tile.contestType, featured: { ...tile.featured }, variations: tile.variations.map((setup) => ({ ...setup })) });
  return {
    sports: sports.map((sport) => ({
      sport: sport.sport,
      name: sport.name,
      urlSegment: sport.urlSegment,
      contestTypeCount: sport.leagueTileCount,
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
      openingSportLeagueId: sport.openingSportLeagueId,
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

