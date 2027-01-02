/**
 * Contest templates as the root admin edits them: a template's rules match its contest type and its
 * coverage passes `templateCoverageProblem`.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { ContestCatalogEntry, ContestSetupRepository, ContestSetupEdit, ContestTypeDefinitionReader, SlotDefinitionReader, SlotKindDefinitionReader } from '@poolmaster/shared/db';
import type { ClutchCardOfferingReader } from '../sport-catalog/clutch-card-offering-reader';
import type { UpdateContestConfigTemplateRequest, ContestConfigTemplateChoiceDto, ContestConfigTemplateDto } from '@poolmaster/shared/dto';
import {
  CodedError,
  getSportDefinition,
  keepingUnsentSettings,
  contestRulesLimits,
  contestRulesProblem,
  isParticipantScoring,
  isPickEmScoring,
  offeredTemplates,
  playerPickLeagueIds,
  rankedTopNUnavailable,
  templateCoverageProblem,
  TemplateCoverageProblem,
  type ContestConfigTemplate,
  type ContestRulesLimits,
  type ContestRulesRequest,
  type ContestType,
  type Sport,
  storedContestRules,
  type TemplateChoice,
} from '@poolmaster/shared/domain';
import { mapContestConfigTemplateDto, mapContestTemplateChoiceDto } from '../../mappers/contest-management.mapper';
import type { LeaguePollSizes } from '../sport-catalog/league-poll-sizes';
import { contestRulesProblemRefusal } from '../contest-management/contest-rules-problem';

function createNoopLogger(): Pick<FastifyBaseLogger, 'debug' | 'info' | 'warn' | 'error' | 'fatal'> {
  const noop = () => undefined;
  return {
    debug: noop,
    info: noop,
    warn: noop,
    error: noop,
    fatal: noop,
  };
}




const COVERAGE_PROBLEM_ERRORS: Record<TemplateCoverageProblem, { code: CodedError['code']; message: string }> = {
  [TemplateCoverageProblem.SPANS_COMPETITIONS]: {
    code: 'CONTEST_CONFIG_TEMPLATE_SPANS_COMPETITIONS',
    message: 'A template covering more than one slot per contest (ALL_LISTED, FROM_SLOT) must list slots of one competition: no contest crosses competitions, except a SEASON contest.',
  },
  [TemplateCoverageProblem.SEASON_NOT_ALLOWED]: {
    code: 'CONTEST_CONFIG_TEMPLATE_SEASON_NOT_ALLOWED',
    message: 'This contest type cannot cover a whole Season: it needs one event\'s bracket, game, player set or tiers.',
  },
  [TemplateCoverageProblem.ALL_LISTED_SPANS_EVENTS]: {
    code: 'CONTEST_CONFIG_TEMPLATE_ALL_LISTED_SPANS_EVENTS',
    message: 'A template covering all of its slots must list one event\'s slots: a tournament on its own.',
  },
  [TemplateCoverageProblem.BRACKET_OUTSIDE_KNOCKOUT]: {
    code: 'CONTEST_CONFIG_TEMPLATE_BRACKET_OUTSIDE_KNOCKOUT',
    message: 'A bracket template may list only knockout slots, where one side always advances.',
  },
};

/** One setup on a contest types page: its own texts and sport league, no slots, rules or scoring. */
export type ContestTypeCatalogSetup = Pick<ContestCatalogEntry, 'id' | 'templateKey' | 'name' | 'description' | 'sportLeagueId'>;

/** One format as a sport or a sport league offers it: its leading setup, and the league's others. */
export interface ContestTypeCatalogTile {
  contestType: ContestType;
  featured: ContestTypeCatalogSetup;
  variations: ContestTypeCatalogSetup[];
}

export interface ContestTypeCatalogLeague {
  sportLeagueId: string;
  name: string;
  urlSegment: string;
  tiles: ContestTypeCatalogTile[];
}

export interface ContestTypeCatalogSport {
  sport: Sport;
  name: string;
  urlSegment: string;
  /** Its formats, each once: How to Play's tiles for the sport. */
  tiles: ContestTypeCatalogTile[];
  /** How many of them there are: How to Play's number beside the sport. */
  tileCount: number;
  leagues: ContestTypeCatalogLeague[];
  /** How many tiles its leagues list together: Contest types' number beside the sport. */
  leagueTileCount: number;
}

/** A sport that offers one contest type, with the names of its sport leagues that do. */
export interface ContestTypeCatalogSportOffering {
  sport: Sport;
  name: string;
  urlSegment: string;
  leagueNames: string[];
}

/** One contest type across every sport: the setup that shows it, and where it is offered. */
export interface ContestTypeCatalogWay {
  contestType: ContestType;
  featured: ContestTypeCatalogSetup;
  sports: ContestTypeCatalogSportOffering[];
}

/** The contest types pages' one grouping, by sport and by contest type. */
export interface ContestTypeCatalog {
  sports: ContestTypeCatalogSport[];
  waysToPlay: ContestTypeCatalogWay[];
}

/** A setup as a tile lists it. */
function catalogSetupOf(entry: ContestCatalogEntry): ContestTypeCatalogSetup {
  return { id: entry.id, templateKey: entry.templateKey, name: entry.name, description: entry.description, sportLeagueId: entry.sportLeagueId };
}

/**
 * One league's tiles: its setups in the catalog order, one tile per format where its first setup
 * sits (its default when it has one), the format's other setups as the tile's variations.
 */
function leagueTilesOf(entries: readonly ContestCatalogEntry[]): ContestTypeCatalogTile[] {
  const tiles = new Map<ContestType, ContestTypeCatalogTile>();
  for (const entry of entries) {
    const tile = tiles.get(entry.contestType);
    if (tile === undefined) tiles.set(entry.contestType, { contestType: entry.contestType, featured: catalogSetupOf(entry), variations: [] });
    else tile.variations.push(catalogSetupOf(entry));
  }
  return [...tiles.values()];
}

/**
 * Each contest type some sport offers, once (#4565), in the contest type definitions' order: its
 * sports and their leagues in the order of the catalog's, and shown by the setup that leads it in
 * the first of those sports.
 */
function waysToPlayOf(sports: readonly ContestTypeCatalogSport[], contestTypes: readonly ContestType[]): ContestTypeCatalogWay[] {
  return contestTypes.flatMap((contestType) => {
    const offers = (tiles: readonly ContestTypeCatalogTile[]) => tiles.find((tile) => tile.contestType === contestType);
    const offering = sports.flatMap((sport) => {
      const tile = offers(sport.tiles);
      return tile === undefined ? [] : [{ sport, featured: tile.featured }];
    });
    const first = offering.at(0);
    if (first === undefined) return [];
    return [{
      contestType,
      featured: first.featured,
      sports: offering.map(({ sport }) => ({
        sport: sport.sport,
        name: sport.name,
        urlSegment: sport.urlSegment,
        leagueNames: sport.leagues.filter((league) => offers(league.tiles) !== undefined).map((league) => league.name),
      })),
    }];
  });
}

/**
 * The contest types catalog (#3977) from its entries: each sport once, its formats each once as its
 * first league to offer one leads it, with no variations; each of its sport leagues with its own
 * tiles; how many tiles each of the two lists; then each contest type with the sports that offer it.
 *
 * "First" is by stated order, never by chance: `findSetupCatalogEntries` answers in the sports'
 * `displayOrder`, then the sport leagues' `displayOrder`, then each league's default setups, then
 * their `sortOrder`. `contestTypes` are in the contest type definitions' order.
 */
function contestTypeCatalogOf(entries: readonly ContestCatalogEntry[], contestTypes: readonly ContestType[]): ContestTypeCatalog {
  type LeagueEntries = { first: ContestCatalogEntry; entries: ContestCatalogEntry[] };
  const sports = new Map<Sport, { first: ContestCatalogEntry; leagues: Map<string, LeagueEntries> }>();
  for (const entry of entries) {
    const sport = sports.get(entry.sport) ?? { first: entry, leagues: new Map<string, LeagueEntries>() };
    const league = sport.leagues.get(entry.sportLeagueId) ?? { first: entry, entries: [] };
    league.entries.push(entry);
    sport.leagues.set(entry.sportLeagueId, league);
    sports.set(entry.sport, sport);
  }
  const grouped = [...sports.values()].map(({ first, leagues }): ContestTypeCatalogSport => {
    const leagueSections = [...leagues.values()].map((league) => ({
      sportLeagueId: league.first.sportLeagueId,
      name: league.first.sportLeagueName,
      urlSegment: league.first.sportLeagueUrlSegment,
      tiles: leagueTilesOf(league.entries),
    }));
    const sportTiles = new Map<ContestType, ContestTypeCatalogTile>();
    for (const tile of leagueSections.flatMap((league) => league.tiles)) {
      if (!sportTiles.has(tile.contestType)) sportTiles.set(tile.contestType, { contestType: tile.contestType, featured: tile.featured, variations: [] });
    }
    return {
      sport: first.sport,
      name: getSportDefinition(first.sport).name,
      urlSegment: first.sportUrlSegment,
      tiles: [...sportTiles.values()],
      tileCount: sportTiles.size,
      leagues: leagueSections,
      leagueTileCount: leagueSections.reduce((count, league) => count + league.tiles.length, 0),
    };
  });
  return { sports: grouped, waysToPlay: waysToPlayOf(grouped, contestTypes) };
}

/**
 * `ContestConfigTemplate` is global under A11: any signed-in user reads it, only a root admin
 * writes it. One read for the commissioner's create flow and the root-admin screens alike.
 */
export class ContestConfigTemplateService {
  constructor(
    private readonly repository: Pick<ContestSetupRepository, 'editSetup' | 'findSetupById' | 'findSetupCatalogEntries' | 'findSetupChoicesCovering' | 'findSetupsOfSportLeague' | 'setupHasContests'>,
    /** The slot definitions an edit asks a setup to list (#2010): the sport catalog owner's. */
    private readonly slotDefinitions: Pick<SlotDefinitionReader, 'findOfSportLeague'>,
    /** Which leagues offer the Clutch Card (#2030): a player-pick template of any other is not listed. */
    private readonly clutchCardOffering: Pick<ClutchCardOfferingReader, 'findOfferingLeagueIds'>,
    /** How many teams each league's weekly poll ranks (#2165): a ranked pick'em's top N is bounded by it. */
    private readonly pollSizes: Pick<LeaguePollSizes, 'ofLeagues'>,
    /** Every contest type's definition, for the limits the rules of each are held to (#4419), and the order the catalog lists them in. */
    private readonly contestTypeDefinitions: Pick<ContestTypeDefinitionReader, 'allDefinitions'>,
    /** What each listed slot's kind is, which the coverage check reads (#4515). */
    private readonly slotKinds: Pick<SlotKindDefinitionReader, 'definitionOf'>,
    private readonly logger: Pick<FastifyBaseLogger, 'debug' | 'info' | 'warn' | 'error' | 'fatal'> = createNoopLogger(),
  ) {}

  /** The limits of contest rules in a league whose weekly poll ranks `pollRankCount` teams. */
  private rulesLimitsOf(pollRankCount: number | null): ContestRulesLimits {
    return contestRulesLimits(this.contestTypeDefinitions.allDefinitions(), pollRankCount);
  }

  /**
   * The contest types pages' one grouping (#3977), from which How to Play's answer and a league's
   * Contest types answer are each built (`toHowToPlayCatalogResponse`, `toContestTypesCatalogResponse`),
   * so the two pages never disagree: grouped and ordered here (`contestTypeCatalogOf`) from one narrow read of every active setup of
   * the switched-on sport leagues, less a player-pick setup of a league that does not offer the
   * Clutch Card (#2030), as Create contest leaves it out.
   * Use for: the contest types pages. Don't use for: a setup a contest is made from (its rules are
   * not read), the root admin League page (`listSportLeagueTemplates`), or Create contest's choices
   * on an event (`listChoices`).
   */
  async contestTypeCatalog(): Promise<ContestTypeCatalog> {
    const entries = await this.repository.findSetupCatalogEntries();
    const offered = offeredTemplates(entries, await this.clutchCardOffering.findOfferingLeagueIds(playerPickLeagueIds(entries)));
    const catalog = contestTypeCatalogOf(offered, this.contestTypeDefinitions.allDefinitions().map(({ code }) => code));
    this.logger.debug({ setupCount: offered.length, sportCount: catalog.sports.length, wayCount: catalog.waysToPlay.length }, 'contest types catalog read');
    return catalog;
  }

  /**
   * One sport league's templates whole, active or not: the root admin League page.
   * Don't use for: the contest types pages (`contestTypeCatalog`), or Create contest's choices
   * (`listChoices`, active ones only).
   */
  async listSportLeagueTemplates(sportLeagueId: string): Promise<ContestConfigTemplateDto[]> {
    return this.toDtos(await this.repository.findSetupsOfSportLeague(sportLeagueId), { sportLeagueId });
  }

  /**
   * Create contest's choices for one event: its sport league's active templates covering one of its
   * slot definitions (#2010), with the rules and scoring Set up's presets read, and no slots, which
   * the read matched to the event and Set up never shows.
   * Don't use for: the contest types pages (`contestTypeCatalog`), or the root admin's list
   * (`listSportLeagueTemplates`).
   */
  async listChoices(sportLeagueId: string, slotDefinitionIds: readonly string[]): Promise<ContestConfigTemplateChoiceDto[]> {
    const offered = await this.offeredOf(await this.repository.findSetupChoicesCovering(sportLeagueId, slotDefinitionIds), { sportLeagueId, slotDefinitionCount: slotDefinitionIds.length });
    const pollRankCounts = await this.pollSizes.ofLeagues([...new Set(offered.map((template) => template.sportLeagueId))]);
    return offered.map((template) => mapContestTemplateChoiceDto(template, this.rulesLimitsOf(pollRankCounts.get(template.sportLeagueId) ?? null)));
  }

  /** The templates a list read, less those not offered (#2030), each with its league's poll size. */
  private async toDtos(templates: ContestConfigTemplate[], asked: Record<string, unknown>): Promise<ContestConfigTemplateDto[]> {
    const offered = await this.offeredOf(templates, asked);
    const pollRankCounts = await this.pollSizes.ofLeagues([...new Set(offered.map((template) => template.sportLeagueId))]);
    return offered.map((template) => mapContestConfigTemplateDto(template, this.rulesLimitsOf(pollRankCounts.get(template.sportLeagueId) ?? null)));
  }

  /** A list read's templates less those not offered: a player-pick one only where a league can score and tier players (#2030). */
  private async offeredOf<Template extends TemplateChoice>(templates: Template[], asked: Record<string, unknown>): Promise<Template[]> {
    const offered = offeredTemplates(templates, await this.clutchCardOffering.findOfferingLeagueIds(playerPickLeagueIds(templates)));
    this.logger.info({ ...asked, templateCount: offered.length, notOfferedCount: templates.length - offered.length }, 'contest template list completed');
    return offered;
  }

  /**
   * A root admin's edit of one contest setup: its texts, order, rules, scoring settings, slots and
   * whether it is active or the default. Refused when no contest could be made from the result.
   */
  async updateTemplate(
    templateId: string,
    input: UpdateContestConfigTemplateRequest,
  ): Promise<ContestConfigTemplateDto> {
    this.logger.debug({
      templateId,
      keys: Object.keys(input),
    }, 'contest template admin update start');

    const existing = await this.repository.findSetupById(templateId);
    if (!existing) {
      throw new CodedError('CONTEST_CONFIG_TEMPLATE_NOT_FOUND', `Contest config template not found: ${templateId}`);
    }
    if (input.configuration && input.configuration.contestType !== existing.contestType) {
      this.logger.warn({
        templateId,
        templateContestType: existing.contestType,
        rulesContestType: input.configuration.contestType,
      }, 'contest template admin update refused for rules of another contest type');
      throw new CodedError(
        'CONTEST_CONFIG_TEMPLATE_RULES_MISMATCH',
        `This template is ${existing.contestType}, so its configuration must be ${existing.contestType} rules, not ${input.configuration.contestType}.`,
      );
    }

    await this.assertCoverageFits(existing, input);
    const pollRankCount = (await this.pollSizes.ofLeagues([existing.sportLeagueId])).get(existing.sportLeagueId) ?? null;
    if (input.configuration !== undefined && rankedTopNUnavailable(input.configuration, { rankedTopNMax: pollRankCount })) {
      this.logger.warn({ templateId, pollRankCount }, 'contest template admin update refused for a ranked top N its league cannot take');
      throw new CodedError('PICK_EM_RANKED_TOP_N_UNAVAILABLE', pollRankCount === null
      ? 'This league\'s feed sends no weekly poll, so its pick\'em can\'t be narrowed to ranked games.'
      : `A ranked pick'em's top N is at most ${pollRankCount}, the teams the league's weekly poll ranks.`);
    }
    const rulesProblem = input.configuration === undefined ? null : contestRulesProblem(input.configuration, input.configuration.maxEntriesPerSquad, existing.typeDefinition);
    if (rulesProblem !== null) {
      this.logger.warn({ templateId, problem: rulesProblem.kind }, 'contest template admin update refused for rules no contest could be made from');
      const { code, message } = contestRulesProblemRefusal(rulesProblem);
      throw new CodedError(code, message);
    }
    const scoring = input.configuration?.scoring;
    // Settings of the template's own definition, and only where its scoring takes settings: a
    // survivor's correct picks and a squares grid take none (#3379).
    const takesSettings = isParticipantScoring(existing.scoring) || isPickEmScoring(existing.scoring);
    if (scoring !== undefined && (!takesSettings || scoring.scoringDefinition !== existing.scoring.scoringDefinition)) {
      this.logger.warn({
        templateId,
        templateScoringDefinition: existing.scoring.scoringDefinition,
        requestedScoringDefinition: scoring.scoringDefinition,
      }, 'contest template admin update refused for scoring of another definition');
      throw new CodedError('CONTEST_CONFIG_TEMPLATE_SCORING_MISMATCH', takesSettings
          ? `This template is scored by ${existing.scoring.scoringDefinition}, so its scoring settings must be ${existing.scoring.scoringDefinition} settings, not ${scoring.scoringDefinition}.`
          : `This template is scored by ${existing.scoring.scoringDefinition}, which takes no settings.`);
    }

    // Only an active template can be the default: deactivating one takes its default off, and
    // an inactive one cannot take the default from an active one. Taking the default unsets the
    // one its sport league and contest type had, in the same write (#2010).
    const nextIsDefault = (input.active ?? existing.active)
      ? input.isDefault ?? existing.isDefault
      : false;

    const updates: ContestSetupEdit = {
      ...(input.name !== undefined && { name: input.name }),
      ...(input.description !== undefined && { description: input.description }),
      ...(input.sortOrder !== undefined && { sortOrder: input.sortOrder }),
      ...(input.active !== undefined && { active: input.active }),
      ...(input.configuration !== undefined && rulesAndEntryLimit(input.configuration)),
      ...(scoring !== undefined && { scoring: isParticipantScoring(scoring) ? keepingUnsentSettings(scoring, existing.scoring) : scoring }),
      ...(input.coverageMode !== undefined && { coverageMode: input.coverageMode }),
      ...(input.slotDefinitionIds !== undefined && { slotDefinitionIds: input.slotDefinitionIds }),
      isDefault: nextIsDefault,
    };

    const updated = await this.repository.editSetup(templateId, updates);

    this.logger.info({
      templateId,
      templateKey: updated.templateKey,
      isDefault: updated.isDefault,
      active: updated.active,
    }, 'contest template admin update completed');
    return mapContestConfigTemplateDto(updated, this.rulesLimitsOf(pollRankCount));
  }

  /**
   * Refuses an edit whose slots do not fit (#2010): every listed definition its own sport league's,
   * and the listed slots fitting the coverage mode and the contest type, whichever of them the
   * edit changes. An edit of none is
   * checked too, so a template already out of line cannot be saved again as it is.
   */
  private async assertCoverageFits(existing: ContestConfigTemplate, input: UpdateContestConfigTemplateRequest): Promise<void> {
    const slots = input.slotDefinitionIds === undefined
      ? existing.slots
      : await this.slotDefinitions.findOfSportLeague(existing.sportLeagueId, input.slotDefinitionIds);
    if (input.slotDefinitionIds !== undefined && slots.length !== new Set(input.slotDefinitionIds).size) {
      this.logger.warn({ templateId: existing.id, asked: input.slotDefinitionIds.length, found: slots.length }, 'contest template admin update refused for a slot not of its sport league');
      throw new CodedError('CONTEST_CONFIG_TEMPLATE_UNKNOWN_SLOT', 'Every slot a template lists must be one of its own sport league\'s.');
    }
    const problem = templateCoverageProblem({
      coverageMode: input.coverageMode ?? existing.coverageMode,
      typeDefinition: existing.typeDefinition,
    }, slots.map((slot) => ({ ...slot, kindDefinition: this.slotKinds.definitionOf(slot.slotKind) })));
    if (problem !== null) {
      this.logger.warn({ templateId: existing.id, problem }, 'contest template admin update refused for slots that do not fit');
      const { code, message } = COVERAGE_PROBLEM_ERRORS[problem];
      throw new CodedError(code, message);
    }
    // A contest reads its coverage through its template (`ContestConfiguration.coverageMode`), so a template a
    // contest was made from keeps its mode (#2971).
    if (input.coverageMode !== undefined && input.coverageMode !== existing.coverageMode && await this.repository.setupHasContests(existing.id)) {
      this.logger.warn({ templateId: existing.id, coverageMode: existing.coverageMode, requested: input.coverageMode }, 'contest template admin update refused: a contest was made from it, so its coverage mode is fixed');
      throw new CodedError('CONTEST_CONFIG_TEMPLATE_COVERAGE_MODE_IN_USE', 'A contest was made from this template, so its coverage mode cannot change.');
    }
  }
}

/** A request's rules as a template stores them: its scoring goes to the scoring configuration (#2018). */
/**
 * A request's rules as the template stores them (#2120): its rules, with a survivor's defaults
 * written in, and its entries-per-team limit, which is its own column (absent means no limit).
 */
function rulesAndEntryLimit({ scoring: _scoring, maxEntriesPerSquad, ...rules }: ContestRulesRequest): Pick<ContestSetupEdit, 'rules' | 'maxEntriesPerSquad'> {
  return { rules: storedContestRules(rules), maxEntriesPerSquad };
}
