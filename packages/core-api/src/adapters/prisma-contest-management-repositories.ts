import { BY_SPORT_LEAGUE_ORDER } from './sport-league-order';
import { boxScoresSyncRunsWhere } from './prisma-sync-kinds-run';
import type { Prisma } from '@prisma/client';
import { forgettingReads, memoizedRead, ReadMemoKey } from '../core/request-read-memo';
import { mapTemplateSlot, TEMPLATE_SLOT_DEFINITION_SELECT, type TemplateSlotDefinitionRow } from './template-slot-select';
import { SPORT_LEAGUE_ON_WHERE, SPORT_LEAGUE_URL_SELECT } from './sport-of';
import { TEMPLATE_COVERAGE_MODE_SELECT, updateContest } from './prisma-contest-repository';
import type {
  ContestCatalogEntry,
  ContestSetupRepository,
  ContestSetupEdit,
  ContestConfigurationEdit,
  ContestConfigurationRepository,
  ContestEntryLimit,
  ContestTypeDefinitionReader,
  EventSetupCounts,
} from '@poolmaster/shared/db';
import type {
  ContestTypeDefinition,
  ContestConfigTemplate,
  OfferedTemplate,
  TemplateChoice,
  ContestConfiguration,
  ContestBracketScoring,
  ContestGamePickRules,
  ContestPickSetup,
  ContestRosterRules,
  ContestRosterScoring,
  ContestRules,
  ContestScoringSetup,
  ContestSummarySettings,
  ContestTiebreaker,
  ScoringDefinition,
  TemplateCoverageMode,
  ContestType,
} from '@poolmaster/shared/domain';
import { compareCoveredSlots, TierSetKind, LineupValue } from '@poolmaster/shared/domain';
import {
  mapScoring,
  mapTiebreaker,
  SCORING_CONFIGURATION_INCLUDE,
  SCORING_SETTINGS_INCLUDE,
  type ScoringConfigurationRow,
} from './contest-scoring-rows';
import {
  RULES_CONFIGURATION_INCLUDE,
  toContestRules,
  type RulesConfigurationRow,
} from './contest-rules-rows';
import type { ContestConfigurationRows, TemplateConfigurationRows } from './configuration-rows';
import type { ContestClient, TemplateClient } from '../composition/model-owners';

export class PrismaContestConfigurationRepository
  implements ContestConfigurationRepository
{
  constructor(private readonly prisma: ContestClient, private readonly configurationRows: ContestConfigurationRows) {}

  async findRulesByContest(contestId: string): Promise<ContestRules | null> {
    return memoizedRead(this.prisma, `${ReadMemoKey.contestConfigurationRules}${contestId}`, async () => {
      const row = await this.prisma.contestConfiguration.findUnique({ where: { contestId }, select: RULES_SELECT, relationLoadStrategy: 'join' });
      return row === null ? null : toContestRules(row.rulesConfiguration);
    });
  }

  async findRulesByContests(contestIds: readonly string[]): Promise<Map<string, ContestRules>> {
    if (contestIds.length === 0) return new Map();
    const rows = await this.prisma.contestConfiguration.findMany({
      where: { contestId: { in: [...contestIds] } },
      select: { contestId: true, ...RULES_SELECT },
      relationLoadStrategy: 'join',
    });
    return new Map(rows.map((row) => [row.contestId, toContestRules(row.rulesConfiguration)]));
  }

  async findRosterRulesByContest(contestId: string): Promise<ContestRosterRules | null> {
    return memoizedRead(this.prisma, `${ReadMemoKey.contestConfigurationRosterRules}${contestId}`, async () => {
      const row = await this.prisma.contestConfiguration.findUnique({ where: { contestId }, select: ROSTER_RULES_SELECT, relationLoadStrategy: 'join' });
      return row === null ? null : { rules: toContestRules(row.rulesConfiguration), coverageMode: row.template.coverageMode };
    });
  }

  async findPickSetupByContest(contestId: string): Promise<ContestPickSetup | null> {
    return memoizedRead(this.prisma, `${ReadMemoKey.contestConfigurationPickSetup}${contestId}`, async () => {
      const row = await this.prisma.contestConfiguration.findUnique({ where: { contestId }, select: { ...ROSTER_RULES_SELECT, ...TIEBREAKER_SELECT }, relationLoadStrategy: 'join' });
      return row === null ? null : {
        rules: toContestRules(row.rulesConfiguration),
        coverageMode: row.template.coverageMode,
        tiebreaker: mapTiebreaker(row.scoringConfiguration),
      };
    });
  }

  async findGamePickRulesByContest(contestId: string): Promise<ContestGamePickRules | null> {
    return memoizedRead(this.prisma, `${ReadMemoKey.contestConfigurationGamePickRules}${contestId}`, async () => {
      const row = await this.prisma.contestConfiguration.findUnique({ where: { contestId }, select: { ...RULES_SELECT, ...TIEBREAKER_SELECT }, relationLoadStrategy: 'join' });
      return row === null ? null : { rules: toContestRules(row.rulesConfiguration), tiebreaker: mapTiebreaker(row.scoringConfiguration) };
    });
  }

  async findScoringSetupByContest(contestId: string): Promise<ContestScoringSetup | null> {
    return memoizedRead(this.prisma, `${ReadMemoKey.contestConfigurationScoringSetup}${contestId}`, async () => {
      const row = await this.prisma.contestConfiguration.findUnique({ where: { contestId }, select: SCORING_SETUP_SELECT, relationLoadStrategy: 'join' });
      return row === null ? null : toScoringSetup(row);
    });
  }

  async findScoringSetupByContests(contestIds: readonly string[]): Promise<Map<string, ContestScoringSetup>> {
    if (contestIds.length === 0) return new Map();
    const rows = await this.prisma.contestConfiguration.findMany({
      where: { contestId: { in: [...contestIds] } },
      select: { contestId: true, ...SCORING_SETUP_SELECT },
      relationLoadStrategy: 'join',
    });
    return new Map(rows.map((row) => [row.contestId, toScoringSetup(row)]));
  }

  async findRosterScoringByContest(contestId: string): Promise<ContestRosterScoring | null> {
    return memoizedRead(this.prisma, `${ReadMemoKey.contestConfigurationRosterScoring}${contestId}`, async () => {
      const row = await this.prisma.contestConfiguration.findUnique({ where: { contestId }, select: ROSTER_SCORING_SELECT, relationLoadStrategy: 'join' });
      return row === null ? null : toRosterScoring(row);
    });
  }

  async findRosterScoringByContests(contestIds: readonly string[]): Promise<Map<string, ContestRosterScoring>> {
    if (contestIds.length === 0) return new Map();
    const rows = await this.prisma.contestConfiguration.findMany({
      where: { contestId: { in: [...contestIds] } },
      select: { contestId: true, ...ROSTER_SCORING_SELECT },
      relationLoadStrategy: 'join',
    });
    return new Map(rows.map((row) => [row.contestId, toRosterScoring(row)]));
  }

  async findBracketScoringByContest(contestId: string): Promise<ContestBracketScoring | null> {
    return memoizedRead(this.prisma, `${ReadMemoKey.contestConfigurationBracketScoring}${contestId}`, async () => {
      const row = await this.prisma.contestConfiguration.findUnique({ where: { contestId }, select: BRACKET_SCORING_SELECT, relationLoadStrategy: 'join' });
      return row === null ? null : toBracketScoring(row);
    });
  }

  async findBracketScoringByContests(contestIds: readonly string[]): Promise<Map<string, ContestBracketScoring>> {
    if (contestIds.length === 0) return new Map();
    const rows = await this.prisma.contestConfiguration.findMany({
      where: { contestId: { in: [...contestIds] } },
      select: { contestId: true, ...BRACKET_SCORING_SELECT },
      relationLoadStrategy: 'join',
    });
    return new Map(rows.map((row) => [row.contestId, toBracketScoring(row)]));
  }

  async findScoringDefinitionByContest(contestId: string): Promise<ScoringDefinition | null> {
    const row = await this.prisma.contestConfiguration.findUnique({
      where: { contestId },
      select: { scoringConfiguration: { select: { scoringDefinition: true } } },
      relationLoadStrategy: 'join',
    });
    return row === null ? null : row.scoringConfiguration.scoringDefinition;
  }

  async findTiebreakerByContest(contestId: string): Promise<ContestTiebreaker | null> {
    const row = await this.prisma.contestConfiguration.findUnique({ where: { contestId }, select: TIEBREAKER_SELECT, relationLoadStrategy: 'join' });
    return row === null ? null : mapTiebreaker(row.scoringConfiguration);
  }

  async findTiebreakersByContests(contestIds: readonly string[]): Promise<Map<string, ContestTiebreaker>> {
    if (contestIds.length === 0) return new Map();
    const rows = await this.prisma.contestConfiguration.findMany({
      where: { contestId: { in: [...contestIds] } },
      select: { contestId: true, ...TIEBREAKER_SELECT },
      relationLoadStrategy: 'join',
    });
    return new Map(rows.flatMap((row) => {
      const tiebreaker = mapTiebreaker(row.scoringConfiguration);
      return tiebreaker === null ? [] : [[row.contestId, tiebreaker] as const];
    }));
  }

  async findEntryLimitByContest(contestId: string): Promise<ContestEntryLimit | null> {
    return this.prisma.contestConfiguration.findUnique({ where: { contestId }, select: { maxEntriesPerSquad: true } });
  }

  async findEntryLimitsByContests(contestIds: readonly string[]): Promise<Map<string, ContestEntryLimit>> {
    if (contestIds.length === 0) return new Map();
    const rows = await this.prisma.contestConfiguration.findMany({
      where: { contestId: { in: [...contestIds] } },
      select: { contestId: true, maxEntriesPerSquad: true },
    });
    return new Map(rows.map(({ contestId, maxEntriesPerSquad }) => [contestId, { maxEntriesPerSquad }]));
  }

  async findSummarySettingsByContest(contestId: string): Promise<ContestSummarySettings | null> {
    const row = await this.prisma.contestConfiguration.findUnique({
      where: { contestId },
      select: { maxEntriesPerSquad: true, ...RULES_SELECT, scoringConfiguration: { include: SCORING_SETTINGS_INCLUDE } },
      relationLoadStrategy: 'join',
    });
    return row === null ? null : {
      rules: toContestRules(row.rulesConfiguration),
      scoring: mapScoring(row.scoringConfiguration),
      maxEntriesPerSquad: row.maxEntriesPerSquad,
    };
  }

  async findForEditByContest(contestId: string): Promise<ContestConfiguration | null> {
    return memoizedRead(this.prisma, `${ReadMemoKey.contestConfigurationForEdit}${contestId}`, async () => {
      const row = await this.prisma.contestConfiguration.findUnique({
        where: { contestId },
        include: CONFIGURATION_INCLUDE,
        relationLoadStrategy: 'join',
      });
      return row ? mapContestConfiguration(row) : null;
    });
  }

  /** Edit contest's one write: the rules and entry limit, any scoring and name, in one transaction (#2018, #2120, #2626). */
  async editSettings(id: string, edit: ContestConfigurationEdit): Promise<ContestConfiguration> {
    const row = await forgettingReads([ReadMemoKey.contestConfiguration, ReadMemoKey.contest], () => this.prisma.$transaction(async (tx) => {
      const { contestId, scoringConfigurationId, rulesConfigurationId } = await tx.contestConfiguration.findUniqueOrThrow({
        where: { id },
        select: { contestId: true, scoringConfigurationId: true, rulesConfigurationId: true },
      });
      // The contest's own row is written by its owner (#3223), before the configuration is read back with it.
      // Written with no new name too, so an edit of the rules alone moves its `updatedAt`, which an open contest page watches (#4095).
      await updateContest(tx, contestId, edit.contestName === undefined ? {} : { name: edit.contestName });
      if (edit.scoring !== undefined) await this.configurationRows.replaceScoring(scoringConfigurationId, edit.scoring);
      await this.configurationRows.replaceRules(rulesConfigurationId, edit.rules);
      return tx.contestConfiguration.update({
        where: { id },
        data: { maxEntriesPerSquad: edit.maxEntriesPerSquad },
        include: CONFIGURATION_INCLUDE,
        relationLoadStrategy: 'join',
      });
    }));
    return mapContestConfiguration(row);
  }
}

export class PrismaContestSetupRepository
  implements ContestSetupRepository
{
  constructor(
    private readonly prisma: TemplateClient,
    private readonly configurationRows: TemplateConfigurationRows,
    /** What each contest type is, attached to every template read as its `typeDefinition` (#4419). */
    private readonly typeDefinitions: ContestTypeDefinitionReader,
  ) {}

  async countSetupsOfSportLeague(sportLeagueId: string): Promise<number> {
    return this.prisma.contestConfigTemplate.count({ where: { sportLeagueId } });
  }

  async countSetups({ sportLeagueId, slotDefinitionIds }: { sportLeagueId: string; slotDefinitionIds: readonly string[] }): Promise<EventSetupCounts> {
    const setups = await this.prisma.contestConfigTemplate.findMany({
      where: { active: true, sportLeagueId },
      select: { contestType: true, _count: { select: { slots: { where: { sportLeagueCompetitionSlotId: { in: [...slotDefinitionIds] } } } } } },
    });
    // Those that pick from its tiers or under its price cap: tiered and budget, over one of its slots.
    return { contestSetupCount: setups.length, rosterSetupCount: setups.filter((setup) => this.typeDefinitions.definitionOf(setup.contestType).tierSetKind === TierSetKind.FIELD && setup._count.slots > 0).length };
  }

  async findSetupById(id: string): Promise<ContestConfigTemplate | null> {
    const row = await this.prisma.contestConfigTemplate.findUnique({
      where: { id },
      include: TEMPLATE_INCLUDE,
      relationLoadStrategy: 'join',
    });
    return row ? mapContestConfigTemplate(row, this.typeDefinitions) : null;
  }

  async findSetupsByIds(ids: readonly string[]): Promise<ContestConfigTemplate[]> {
    if (ids.length === 0) return [];
    return this.findTemplates({ id: { in: [...new Set(ids)] } });
  }

  async findSlotDefinitionIdsOfSetups(sportLeagueId: string, slotDefinitionIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (slotDefinitionIds.length === 0) return new Set();
    const rows = await this.prisma.contestConfigTemplateSlot.findMany({
      where: { sportLeagueId, sportLeagueCompetitionSlotId: { in: [...new Set(slotDefinitionIds)] }, template: { active: true } },
      select: { sportLeagueCompetitionSlotId: true },
      distinct: ['sportLeagueCompetitionSlotId'],
    });
    return new Set(rows.map((row) => row.sportLeagueCompetitionSlotId));
  }

  async findPlayerPickLeagueIds(): Promise<Set<string>> {
    const rows = await this.prisma.contestConfigTemplate.groupBy({ by: ['sportLeagueId'], where: boxScoresSyncRunsWhere(this.typeDefinitions) });
    return new Set(rows.map((row) => row.sportLeagueId));
  }

  async findPlayerPickLeagueIdsOf(sportLeagueIds: readonly string[]): Promise<Set<string>> {
    if (sportLeagueIds.length === 0) return new Set();
    const rows = await this.prisma.contestConfigTemplate.groupBy({ by: ['sportLeagueId'], where: { ...boxScoresSyncRunsWhere(this.typeDefinitions), sportLeagueId: { in: [...sportLeagueIds] } } });
    return new Set(rows.map((row) => row.sportLeagueId));
  }

  async findSlotDefinitionIdsOfTieredSetups(sportLeagueId: string): Promise<string[]> {
    const rows = await this.prisma.contestConfigTemplateSlot.findMany({
      where: { sportLeagueId, template: { contestType: { in: this.typeDefinitions.allDefinitions().filter((definition) => definition.picksBy === LineupValue.TIER && definition.tierSetKind === TierSetKind.FIELD).map((definition) => definition.code) } } },
      select: { sportLeagueCompetitionSlotId: true },
      distinct: ['sportLeagueCompetitionSlotId'],
    });
    return rows.map((row) => row.sportLeagueCompetitionSlotId);
  }

  async hasSetupPickingPlayers(sportLeagueId: string): Promise<boolean> {
    const row = await this.prisma.contestConfigTemplate.findFirst({
      where: { sportLeagueId, ...boxScoresSyncRunsWhere(this.typeDefinitions) },
      select: { id: true },
    });
    return row !== null;
  }

  async findContestTypesOfSetups(sportLeagueIds: readonly string[]): Promise<Map<string, ContestTypeDefinition[]>> {
    if (sportLeagueIds.length === 0) return new Map();
    const rows = await this.prisma.contestConfigTemplate.findMany({
      where: { sportLeagueId: { in: [...new Set(sportLeagueIds)] }, active: true },
      select: { sportLeagueId: true, contestType: true },
      // The catalog's template order (#3140): a format sits where its default does.
      orderBy: [{ isDefault: 'desc' }, { sortOrder: 'asc' }, { name: 'asc' }, { templateKey: 'asc' }],
    });
    const offered = new Map<string, ContestTypeDefinition[]>();
    for (const row of rows) {
      const types = offered.get(row.sportLeagueId) ?? [];
      const typeDefinition = this.typeDefinitions.definitionOf(row.contestType);
      if (!types.includes(typeDefinition)) types.push(typeDefinition);
      offered.set(row.sportLeagueId, types);
    }
    return offered;
  }

  async findSetupsOfSportLeague(sportLeagueId: string): Promise<ContestConfigTemplate[]> {
    return this.findTemplates({ sportLeagueId });
  }

  async findSetupCatalogEntries(): Promise<ContestCatalogEntry[]> {
    const rows = await this.prisma.contestConfigTemplate.findMany({
      // A switched-off sport league's setups are in no catalog (#1812).
      where: { active: true, sportLeague: SPORT_LEAGUE_ON_WHERE },
      select: {
        id: true,
        templateKey: true,
        name: true,
        description: true,
        contestType: true,
        sportLeagueId: true,
        sportLeague: { select: SPORT_LEAGUE_URL_SELECT },
      },
      relationLoadStrategy: 'join',
      orderBy: TEMPLATE_ORDER,
    });
    return rows.map((row) => ({
      id: row.id,
      templateKey: row.templateKey,
      name: row.name,
      description: row.description,
      contestType: row.contestType,
      typeDefinition: this.typeDefinitions.definitionOf(row.contestType),
      sportLeagueId: row.sportLeagueId,
      sportLeagueName: row.sportLeague.name,
      sportLeagueUrlSegment: row.sportLeague.urlSegment,
      sport: row.sportLeague.sport.sport,
      sportUrlSegment: row.sportLeague.sport.urlSegment,
    }));
  }

  async findActiveSetupsOfLeagues(sportLeagueIds: readonly string[]): Promise<ContestConfigTemplate[]> {
    if (sportLeagueIds.length === 0) return [];
    return this.findTemplates({ sportLeagueId: { in: [...new Set(sportLeagueIds)] }, active: true });
  }

  async findDefaultSetupsListing(slotDefinitionIds: readonly string[]): Promise<OfferedTemplate[]> {
    if (slotDefinitionIds.length === 0) return [];
    const rows = await this.prisma.contestConfigTemplate.findMany({
      where: { active: true, isDefault: true, slots: { some: { sportLeagueCompetitionSlotId: { in: [...new Set(slotDefinitionIds)] } } } },
      // An offering reads no rules, so the rules configuration is not joined (#3955).
      include: OFFERED_TEMPLATE_INCLUDE,
      relationLoadStrategy: 'join',
      orderBy: TEMPLATE_ORDER,
    });
    return rows.map((row) => mapOfferedTemplate(row, this.typeDefinitions));
  }

  async findSetupChoicesCovering(sportLeagueId: string, slotDefinitionIds: readonly string[]): Promise<TemplateChoice[]> {
    if (slotDefinitionIds.length === 0) return [];
    const rows = await this.prisma.contestConfigTemplate.findMany({
      where: {
        sportLeagueId,
        active: true,
        // Covering one of the slot definitions: where the template is offered (#2010).
        slots: { some: { sportLeagueCompetitionSlotId: { in: [...new Set(slotDefinitionIds)] } } },
      },
      // Set up reads no setup's slots, so they are not joined (#3977).
      include: TEMPLATE_CHOICE_INCLUDE,
      relationLoadStrategy: 'join',
      orderBy: TEMPLATE_ORDER,
    });
    return rows.map((row) => mapTemplateChoice(row, this.typeDefinitions));
  }

  /** The templates a fixed where picks, in the one order every template read lists them. */
  private async findTemplates(where: Prisma.ContestConfigTemplateWhereInput): Promise<ContestConfigTemplate[]> {
    const rows = await this.prisma.contestConfigTemplate.findMany({
      where,
      include: TEMPLATE_INCLUDE,
      relationLoadStrategy: 'join',
      // The catalog order (#3140): the platform's sport league order (`SPORT_LEAGUE_ORDER`, #3222),
      // then each league's defaults first, then by sort order, so a client lists them as sent.
      orderBy: TEMPLATE_ORDER,
    });
    return rows.map((row) => mapContestConfigTemplate(row, this.typeDefinitions));
  }

  async editSetup(id: string, updates: ContestSetupEdit): Promise<ContestConfigTemplate> {
    return this.prisma.$transaction(async (tx) => {
      const { sportLeagueId, contestType } = await tx.contestConfigTemplate.findUniqueOrThrow({ where: { id }, select: { sportLeagueId: true, contestType: true } });
      if (updates.isDefault === true) {
        // One default per sport league and contest type, which a partial unique index keeps
        // (#2010): the one that was the default stops being it in the same transaction.
        await tx.contestConfigTemplate.updateMany({
          where: { sportLeagueId, contestType, isDefault: true, id: { not: id } },
          data: { isDefault: false },
        });
      }
      if (updates.scoring !== undefined) {
        const { scoringConfigurationId } = await tx.contestConfigTemplate.findUniqueOrThrow({ where: { id }, select: { scoringConfigurationId: true } });
        await this.configurationRows.replaceScoring(scoringConfigurationId, updates.scoring);
      }
      if (updates.rules !== undefined) {
        const { rulesConfigurationId } = await tx.contestConfigTemplate.findUniqueOrThrow({ where: { id }, select: { rulesConfigurationId: true } });
        await this.configurationRows.replaceRules(rulesConfigurationId, updates.rules);
      }
      if (updates.slotDefinitionIds !== undefined) {
        // The composite key keeps every definition in the template's own league.
        await tx.contestConfigTemplateSlot.deleteMany({ where: { templateId: id } });
        await tx.contestConfigTemplateSlot.createMany({
          data: [...new Set(updates.slotDefinitionIds)].map((sportLeagueCompetitionSlotId) => ({ sportLeagueId, templateId: id, sportLeagueCompetitionSlotId })),
        });
      }
      const row = await tx.contestConfigTemplate.update({
        where: { id },
        data: {
          ...(updates.name !== undefined && { name: updates.name }),
          ...(updates.description !== undefined && { description: updates.description }),
          ...(updates.sortOrder !== undefined && { sortOrder: updates.sortOrder }),
          ...(updates.isDefault !== undefined && { isDefault: updates.isDefault }),
          ...(updates.active !== undefined && { active: updates.active }),
          ...(updates.maxEntriesPerSquad !== undefined && { maxEntriesPerSquad: updates.maxEntriesPerSquad }),
          ...(updates.coverageMode !== undefined && { coverageMode: updates.coverageMode }),
        },
        include: TEMPLATE_INCLUDE,
        relationLoadStrategy: 'join',
      });
      return mapContestConfigTemplate(row, this.typeDefinitions);
    });
  }

  async setupHasContests(id: string): Promise<boolean> {
    return (await this.prisma.contestConfigTemplate.findUnique({ where: { id, configurations: { some: {} } }, select: { id: true } })) !== null;
  }
}

/** A configuration's rules, and none of its scoring (#3987). */
const RULES_SELECT = { rulesConfiguration: { include: RULES_CONFIGURATION_INCLUDE } } as const satisfies Prisma.ContestConfigurationSelect;

/** A configuration's tiebreaker, and none of the scoring settings beside it (#3987). */
const TIEBREAKER_SELECT = {
  scoringConfiguration: { select: { tiebreaker: SCORING_CONFIGURATION_INCLUDE.tiebreaker } },
} as const satisfies Prisma.ContestConfigurationSelect;

/** A configuration's rules and coverage mode, and none of its scoring (#3987). */
const ROSTER_RULES_SELECT = { ...RULES_SELECT, template: { select: TEMPLATE_COVERAGE_MODE_SELECT } } as const satisfies Prisma.ContestConfigurationSelect;

/** What `ContestBracketScoring` is read from: the scoring settings and tiebreaker, and no rules. */
const BRACKET_SCORING_SELECT = { scoringConfiguration: { include: SCORING_CONFIGURATION_INCLUDE } } as const satisfies Prisma.ContestConfigurationSelect;

/** What `ContestScoringSetup` is read from. */
const SCORING_SETUP_SELECT = { ...RULES_SELECT, ...BRACKET_SCORING_SELECT } as const satisfies Prisma.ContestConfigurationSelect;

/** What `ContestRosterScoring` is read from. */
const ROSTER_SCORING_SELECT = { ...ROSTER_RULES_SELECT, ...BRACKET_SCORING_SELECT } as const satisfies Prisma.ContestConfigurationSelect;

function toBracketScoring(row: Prisma.ContestConfigurationGetPayload<{ select: typeof BRACKET_SCORING_SELECT }>): ContestBracketScoring {
  return { scoring: mapScoring(row.scoringConfiguration), tiebreaker: mapTiebreaker(row.scoringConfiguration) };
}

function toScoringSetup(row: Prisma.ContestConfigurationGetPayload<{ select: typeof SCORING_SETUP_SELECT }>): ContestScoringSetup {
  return { rules: toContestRules(row.rulesConfiguration), ...toBracketScoring(row) };
}

function toRosterScoring(row: Prisma.ContestConfigurationGetPayload<{ select: typeof ROSTER_SCORING_SELECT }>): ContestRosterScoring {
  return { ...toScoringSetup(row), coverageMode: row.template.coverageMode };
}

/** A whole configuration, as the edit page's read and write answer it: its scoring and rules with their owner (#2018, #2120). */
const CONFIGURATION_INCLUDE = {
  scoringConfiguration: { include: SCORING_CONFIGURATION_INCLUDE },
  rulesConfiguration: { include: RULES_CONFIGURATION_INCLUDE },
  template: { select: TEMPLATE_COVERAGE_MODE_SELECT },
} as const;

function mapContestConfiguration(row: {
  id: string;
  contestId: string;
  templateId: string;
  minimumEntries: number | null;
  maxEntriesPerSquad: number | null;
  totalPrizePoolAmount: number | null;
  scoringConfiguration: ScoringConfigurationRow;
  rulesConfiguration: RulesConfigurationRow;
  template: { coverageMode: TemplateCoverageMode };
  createdAt: Date;
  updatedAt: Date;
}): ContestConfiguration {
  return {
    id: row.id,
    contestId: row.contestId,
    templateId: row.templateId,
    coverageMode: row.template.coverageMode,
    rules: toContestRules(row.rulesConfiguration),
    minimumEntries: row.minimumEntries ?? undefined,
    maxEntriesPerSquad: row.maxEntriesPerSquad ?? undefined,
    totalPrizePoolAmount: row.totalPrizePoolAmount ?? undefined,
    scoring: mapScoring(row.scoringConfiguration),
    tiebreaker: mapTiebreaker(row.scoringConfiguration),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * The catalog order every template read lists in (#3140): the platform's sport league order
 * (`SPORT_LEAGUE_ORDER`, #3222), then each league's defaults first, then by sort order, so a client
 * lists them as sent.
 */
const TEMPLATE_ORDER = [
  ...BY_SPORT_LEAGUE_ORDER,
  { isDefault: 'desc' },
  { sortOrder: 'asc' },
  { name: 'asc' },
  { templateKey: 'asc' },
] satisfies Prisma.ContestConfigTemplateOrderByWithRelationInput[];

/** What a template read for offerings joins (#3955): the slot definitions it covers and its scoring, not its rules. */
const OFFERED_TEMPLATE_INCLUDE = {
  slots: { select: { definition: { select: TEMPLATE_SLOT_DEFINITION_SELECT } } },
  scoringConfiguration: { include: SCORING_CONFIGURATION_INCLUDE },
} as const;

/** What Create contest's choices join (#3977): a template's scoring and rules, not its slots. */
const TEMPLATE_CHOICE_INCLUDE = {
  scoringConfiguration: { include: SCORING_CONFIGURATION_INCLUDE },
  rulesConfiguration: { include: RULES_CONFIGURATION_INCLUDE },
} as const;

/** What every template read joins: the slot definitions it covers (#2010), its scoring and its rules (#2120). */
const TEMPLATE_INCLUDE = {
  ...OFFERED_TEMPLATE_INCLUDE,
  rulesConfiguration: { include: RULES_CONFIGURATION_INCLUDE },
} as const;

/** A template row's own columns and its scoring, as every template read joins them. */
type TemplateColumnsRow = {
  id: string;
  sportLeagueId: string;
  coverageMode: TemplateCoverageMode;
  contestType: ContestType;
  templateKey: string;
  name: string;
  description: string;
  sortOrder: number;
  isDefault: boolean;
  active: boolean;
  maxEntriesPerSquad: number | null;
  scoringConfiguration: ScoringConfigurationRow;
  createdAt: Date;
  updatedAt: Date;
};

/** A template's own columns and scoring: what every template read maps, slots and rules apart. */
function mapTemplateColumns(row: TemplateColumnsRow, typeDefinitions: ContestTypeDefinitionReader): Omit<ContestConfigTemplate, 'slots' | 'rules'> {
  return {
    id: row.id,
    sportLeagueId: row.sportLeagueId,
    coverageMode: row.coverageMode,
    contestType: row.contestType,
    typeDefinition: typeDefinitions.definitionOf(row.contestType),
    templateKey: row.templateKey,
    name: row.name,
    description: row.description,
    sortOrder: row.sortOrder,
    isDefault: row.isDefault,
    active: row.active,
    maxEntriesPerSquad: row.maxEntriesPerSquad,
    scoring: mapScoring(row.scoringConfiguration),
    tiebreaker: mapTiebreaker(row.scoringConfiguration),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** A template row as the offerings read it (#3955): every column but its rules. */
function mapOfferedTemplate(row: TemplateColumnsRow & { slots: readonly { definition: TemplateSlotDefinitionRow }[] }, typeDefinitions: ContestTypeDefinitionReader): OfferedTemplate {
  return { ...mapTemplateColumns(row, typeDefinitions), slots: row.slots.map(({ definition }) => mapTemplateSlot(definition)).sort(compareCoveredSlots) };
}

/** A template row as Create contest's choices read it (#3977): every column and its rules, no slots. */
function mapTemplateChoice(row: TemplateColumnsRow & { rulesConfiguration: RulesConfigurationRow }, typeDefinitions: ContestTypeDefinitionReader): TemplateChoice {
  return { ...mapTemplateColumns(row, typeDefinitions), rules: toContestRules(row.rulesConfiguration) };
}

/** A template row as the domain reads it: the offered template's columns and its rules. */
function mapContestConfigTemplate(row: Parameters<typeof mapOfferedTemplate>[0] & { rulesConfiguration: RulesConfigurationRow }, typeDefinitions: ContestTypeDefinitionReader): ContestConfigTemplate {
  return { ...mapOfferedTemplate(row, typeDefinitions), rules: toContestRules(row.rulesConfiguration) };
}
