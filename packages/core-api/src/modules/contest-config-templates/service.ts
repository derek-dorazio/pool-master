/**
 * Contest templates as the root admin edits them: a template's rules match its contest type and its
 * coverage passes `templateCoverageProblem`.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { ClutchCardOfferingReader, ContestConfigTemplateRepository, ContestConfigTemplateEdit } from '@poolmaster/shared/db';
import type { ApiErrorCode } from '@poolmaster/contract';
import type { UpdateContestConfigTemplateRequest, ContestConfigTemplateDto, ListContestConfigTemplatesQuery } from '@poolmaster/shared/dto';
import { keepingUnsentSettings, contestRulesLimits, contestRulesProblem, isParticipantScoring, isPickEmScoring, offeredTemplates, playerPickLeagueIds, rankedTopNUnavailable, templateCoverageProblem, TemplateCoverageProblem, type ContestConfigTemplate, type ContestRulesRequest, storedContestRules } from '@poolmaster/shared/domain';
import { mapContestConfigTemplateDto } from '../../mappers/contest-management.mapper';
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

export class ContestConfigTemplateNotFoundError extends Error {
  constructor(templateId: string) {
    super(`Contest config template not found: ${templateId}`);
    this.name = 'ContestConfigTemplateNotFoundError';
  }
}

/**
 * A template list query that is none of the questions the list answers (#2984): one league's
 * templates, every active template, or one league's active templates covering an event's slot
 * definitions.
 */
export class ContestConfigTemplateListQueryError extends Error {
  readonly code = 'CONTEST_CONFIG_TEMPLATE_LIST_QUERY_UNSUPPORTED';
  constructor() {
    super('Ask for one sport league\'s templates (sportLeagueId), every active template (active=true), or a sport league\'s templates covering an event\'s slot definitions (sportLeagueId and slotDefinitionIds).');
    this.name = 'ContestConfigTemplateListQueryError';
  }
}

/** A template's rules must be its own contest type's shape (#93). */
export class ContestConfigTemplateRulesMismatchError extends Error {
  constructor(templateContestType: string, rulesContestType: string) {
    super(`This template is ${templateContestType}, so its configuration must be ${templateContestType} rules, not ${rulesContestType}.`);
    this.name = 'ContestConfigTemplateRulesMismatchError';
  }
}

/**
 * A template's scoring settings must be its own definition's (#2018): an edit changes the settings,
 * never the definition, and sends none where its scoring takes none (a survivor's, a squares grid's).
 */
export class ContestConfigTemplateScoringMismatchError extends Error {
  constructor(templateScoringDefinition: string, requestedScoringDefinition: string, takesSettings = true) {
    super(takesSettings
      ? `This template is scored by ${templateScoringDefinition}, so its scoring settings must be ${templateScoringDefinition} settings, not ${requestedScoringDefinition}.`
      : `This template is scored by ${templateScoringDefinition}, which takes no settings.`);
    this.name = 'ContestConfigTemplateScoringMismatchError';
  }
}

/**
 * A template's ranked pick'em top N its league cannot take (#2165): its feed sends no weekly poll,
 * or the poll ranks fewer teams.
 */
export class ContestConfigTemplateRankedTopNError extends Error {
  readonly code = 'PICK_EM_RANKED_TOP_N_UNAVAILABLE';
  constructor(rankedTopNMax: number | null) {
    super(rankedTopNMax === null
      ? 'This league\'s feed sends no weekly poll, so its pick\'em can\'t be narrowed to ranked games.'
      : `A ranked pick'em's top N is at most ${rankedTopNMax}, the teams the league's weekly poll ranks.`);
    this.name = 'ContestConfigTemplateRankedTopNError';
  }
}

/**
 * A template's rules no contest could be made from (#2626): the same `contestRulesProblem` a
 * contest is held to, so every Create contest from a saved template can pass it.
 */
export class ContestConfigTemplateRulesProblemError extends Error {
  constructor(readonly code: ApiErrorCode, message: string) {
    super(message);
    this.name = 'ContestConfigTemplateRulesProblemError';
  }
}

/**
 * The slots a template edit lists do not fit it (#2010): a definition not of its sport league, or
 * a coverage the listed slots refuse (`templateCoverageProblem`).
 */
export class ContestConfigTemplateCoverageError extends Error {
  constructor(
    readonly code:
      | 'CONTEST_CONFIG_TEMPLATE_UNKNOWN_SLOT'
      | 'CONTEST_CONFIG_TEMPLATE_SPANS_COMPETITIONS'
      | 'CONTEST_CONFIG_TEMPLATE_SEASON_NOT_ALLOWED'
      | 'CONTEST_CONFIG_TEMPLATE_COVERAGE_MODE_IN_USE'
      | 'CONTEST_CONFIG_TEMPLATE_ALL_LISTED_SPANS_EVENTS'
      | 'CONTEST_CONFIG_TEMPLATE_BRACKET_OUTSIDE_KNOCKOUT',
    message: string,
  ) {
    super(message);
    this.name = 'ContestConfigTemplateCoverageError';
  }
}

const COVERAGE_PROBLEM_ERRORS: Record<TemplateCoverageProblem, { code: ContestConfigTemplateCoverageError['code']; message: string }> = {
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

/**
 * `ContestConfigTemplate` is global under A11: any signed-in user reads it, only a root admin
 * writes it. One read for the commissioner's create flow and the root-admin screens alike.
 */
export class ContestConfigTemplateService {
  constructor(
    private readonly repository: ContestConfigTemplateRepository,
    /** Which leagues offer the Clutch Card (#2030): a player-pick template of any other is not listed. */
    private readonly clutchCardOffering: Pick<ClutchCardOfferingReader, 'findOfferingLeagueIds'>,
    /** How many teams each league's weekly poll ranks (#2165): a ranked pick'em's top N is bounded by it. */
    private readonly pollSizes: Pick<LeaguePollSizes, 'ofLeagues'>,
    private readonly logger: Pick<FastifyBaseLogger, 'debug' | 'info' | 'warn' | 'error' | 'fatal'> = createNoopLogger(),
  ) {}

  async listTemplates(
    query: ListContestConfigTemplatesQuery,
  ): Promise<ContestConfigTemplateDto[]> {
    this.logger.debug({
      sportLeagueId: query.sportLeagueId ?? null,
      slotDefinitionCount: query.slotDefinitionIds?.length ?? null,
      active: query.active ?? null,
    }, 'contest template list start');

    const templates = await this.templatesAsked(query);

    // A player-pick template is offered only by a league that can score and tier players (#2030).
    const offered = offeredTemplates(templates, await this.clutchCardOffering.findOfferingLeagueIds(playerPickLeagueIds(templates)));
    this.logger.info({
      templateCount: offered.length,
      notOfferedCount: templates.length - offered.length,
    }, 'contest template list completed');
    const pollRankCounts = await this.pollSizes.ofLeagues([...new Set(offered.map((template) => template.sportLeagueId))]);
    return offered.map((template) => mapContestConfigTemplateDto(template, pollRankCounts.get(template.sportLeagueId) ?? null));
  }

  /**
   * The read for the question the query asks (#2984): a sport league with slot definitions is
   * Create contest's choices, a sport league alone its League page, `active` alone every active
   * template. Any other query is refused.
   */
  private templatesAsked(query: ListContestConfigTemplatesQuery): Promise<ContestConfigTemplate[]> {
    const { sportLeagueId, slotDefinitionIds, active } = query;
    if (sportLeagueId !== undefined && slotDefinitionIds !== undefined && active === undefined) {
      return this.repository.findActiveCoveringSlotDefinitions(sportLeagueId, slotDefinitionIds);
    }
    if (sportLeagueId !== undefined && slotDefinitionIds === undefined && active === undefined) {
      return this.repository.findOfLeague(sportLeagueId);
    }
    if (sportLeagueId === undefined && slotDefinitionIds === undefined && active === true) {
      return this.repository.findActive();
    }
    throw new ContestConfigTemplateListQueryError();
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

    const existing = await this.repository.findById(templateId);
    if (!existing) {
      throw new ContestConfigTemplateNotFoundError(templateId);
    }
    if (input.configuration && input.configuration.contestType !== existing.contestType) {
      this.logger.warn({
        templateId,
        templateContestType: existing.contestType,
        rulesContestType: input.configuration.contestType,
      }, 'contest template admin update refused for rules of another contest type');
      throw new ContestConfigTemplateRulesMismatchError(existing.contestType, input.configuration.contestType);
    }

    await this.assertCoverageFits(existing, input);
    const pollRankCount = (await this.pollSizes.ofLeagues([existing.sportLeagueId])).get(existing.sportLeagueId) ?? null;
    if (input.configuration !== undefined && rankedTopNUnavailable(input.configuration, contestRulesLimits(pollRankCount))) {
      this.logger.warn({ templateId, pollRankCount }, 'contest template admin update refused for a ranked top N its league cannot take');
      throw new ContestConfigTemplateRankedTopNError(pollRankCount);
    }
    const rulesProblem = input.configuration === undefined ? null : contestRulesProblem(input.configuration, input.configuration.maxEntriesPerSquad);
    if (rulesProblem !== null) {
      this.logger.warn({ templateId, problem: rulesProblem.kind }, 'contest template admin update refused for rules no contest could be made from');
      const { code, message } = contestRulesProblemRefusal(rulesProblem);
      throw new ContestConfigTemplateRulesProblemError(code, message);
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
      throw new ContestConfigTemplateScoringMismatchError(existing.scoring.scoringDefinition, scoring.scoringDefinition, takesSettings);
    }

    // Only an active template can be the default: deactivating one takes its default off, and
    // an inactive one cannot take the default from an active one. Taking the default unsets the
    // one its sport league and contest type had, in the same write (#2010).
    const nextIsDefault = (input.active ?? existing.active)
      ? input.isDefault ?? existing.isDefault
      : false;

    const updates: ContestConfigTemplateEdit = {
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

    const updated = await this.repository.edit(templateId, updates);

    this.logger.info({
      templateId,
      templateKey: updated.templateKey,
      isDefault: updated.isDefault,
      active: updated.active,
    }, 'contest template admin update completed');
    return mapContestConfigTemplateDto(updated, pollRankCount);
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
      : await this.repository.findSlotDefinitions(existing.sportLeagueId, input.slotDefinitionIds);
    if (input.slotDefinitionIds !== undefined && slots.length !== new Set(input.slotDefinitionIds).size) {
      this.logger.warn({ templateId: existing.id, asked: input.slotDefinitionIds.length, found: slots.length }, 'contest template admin update refused for a slot not of its sport league');
      throw new ContestConfigTemplateCoverageError('CONTEST_CONFIG_TEMPLATE_UNKNOWN_SLOT', 'Every slot a template lists must be one of its own sport league\'s.');
    }
    const problem = templateCoverageProblem({
      coverageMode: input.coverageMode ?? existing.coverageMode,
      contestType: existing.contestType,
    }, slots);
    if (problem !== null) {
      this.logger.warn({ templateId: existing.id, problem }, 'contest template admin update refused for slots that do not fit');
      const { code, message } = COVERAGE_PROBLEM_ERRORS[problem];
      throw new ContestConfigTemplateCoverageError(code, message);
    }
    // A contest reads its coverage through its template (`ContestConfiguration.coverageMode`), so a template a
    // contest was made from keeps its mode (#2971).
    if (input.coverageMode !== undefined && input.coverageMode !== existing.coverageMode && await this.repository.hasContests(existing.id)) {
      this.logger.warn({ templateId: existing.id, coverageMode: existing.coverageMode, requested: input.coverageMode }, 'contest template admin update refused: a contest was made from it, so its coverage mode is fixed');
      throw new ContestConfigTemplateCoverageError('CONTEST_CONFIG_TEMPLATE_COVERAGE_MODE_IN_USE', 'A contest was made from this template, so its coverage mode cannot change.');
    }
  }
}

/** A request's rules as a template stores them: its scoring goes to the scoring configuration (#2018). */
/**
 * A request's rules as the template stores them (#2120): its rules, with a survivor's defaults
 * written in, and its entries-per-team limit, which is its own column (absent means no limit).
 */
function rulesAndEntryLimit({ scoring: _scoring, maxEntriesPerSquad, ...rules }: ContestRulesRequest): Pick<ContestConfigTemplateEdit, 'rules' | 'maxEntriesPerSquad'> {
  return { rules: storedContestRules(rules), maxEntriesPerSquad };
}
