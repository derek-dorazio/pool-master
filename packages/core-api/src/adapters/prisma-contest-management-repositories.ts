import type { Prisma, PrismaClient } from '@prisma/client';
import { forgettingReads, memoizedRead, ReadMemoKey } from '../core/request-read-memo';
import { SLOT_PLACE_SELECT, slotPlaceOf, type SlotPlaceRow } from './slot-place-select';
import type {
  ContestConfigTemplateRepository,
  ContestConfigTemplateUpdate,
  ContestConfigurationRepository,
} from '@poolmaster/shared/db';
import type {
  ContestConfigTemplate,
  ContestConfiguration,
  ContestConfigurationWrite,
  ContestTemplateSlot,
  MatchFormat,
  ContestType,
  SlotKind,
  TemplateCoverageMode,
} from '@poolmaster/shared/domain';
import { compareCoveredSlots } from '@poolmaster/shared/domain';
import {
  mapScoring,
  mapTiebreaker,
  replaceScoring,
  SCORING_CONFIGURATION_INCLUDE,
  type ScoringConfigurationRow,
} from './contest-scoring-rows';
import {
  replaceRules,
  RULES_CONFIGURATION_INCLUDE,
  toContestRules,
  type RulesConfigurationRow,
} from './contest-rules-rows';

export class PrismaContestConfigurationRepository
  implements ContestConfigurationRepository
{
  constructor(private readonly prisma: PrismaClient) {}

  async findByContest(contestId: string): Promise<ContestConfiguration | null> {
    return memoizedRead(this.prisma, `${ReadMemoKey.contestConfiguration}${contestId}`, async () => {
      const row = await this.prisma.contestConfiguration.findUnique({
        where: { contestId },
        include: CONFIGURATION_INCLUDE,
        relationLoadStrategy: 'join',
      });
      return row ? mapContestConfiguration(row) : null;
    });
  }

  async findByContests(contestIds: readonly string[]): Promise<ContestConfiguration[]> {
    if (contestIds.length === 0) return [];
    const rows = await this.prisma.contestConfiguration.findMany({
      where: { contestId: { in: [...contestIds] } },
      include: CONFIGURATION_INCLUDE,
      relationLoadStrategy: 'join',
    });
    return rows.map(mapContestConfiguration);
  }

  /** Writes a contest's configuration with its own scoring and rules rows, the template's tiebreaker copied onto it (#2018, #2120). */
  /** Updates a configuration; a `scoring` or `rules` replaces its settings rows in the same transaction (#2018, #2120). */
  async update(
    id: string,
    updates: Partial<ContestConfigurationWrite> & { contestName?: string },
  ): Promise<ContestConfiguration> {
    const row = await forgettingReads([ReadMemoKey.contestConfiguration, ReadMemoKey.contest], () => this.prisma.$transaction(async (tx) => {
      if (updates.scoring !== undefined) {
        const { scoringConfigurationId } = await tx.contestConfiguration.findUniqueOrThrow({ where: { id }, select: { scoringConfigurationId: true } });
        await replaceScoring(tx, scoringConfigurationId, updates.scoring);
      }
      if (updates.rules !== undefined) {
        const { rulesConfigurationId } = await tx.contestConfiguration.findUniqueOrThrow({ where: { id }, select: { rulesConfigurationId: true } });
        await replaceRules(tx, rulesConfigurationId, updates.rules);
      }
      return tx.contestConfiguration.update({
        where: { id },
        data: {
          ...(updates.templateId !== undefined && {
            template: { connect: { id: updates.templateId } },
          }),
          ...(updates.minimumEntries !== undefined && {
            minimumEntries: updates.minimumEntries,
          }),
          ...(updates.maxEntriesPerSquad !== undefined && {
            maxEntriesPerSquad: updates.maxEntriesPerSquad,
          }),
          ...(updates.totalPrizePoolAmount !== undefined && {
            totalPrizePoolAmount: updates.totalPrizePoolAmount,
          }),
          ...(updates.contestName !== undefined && {
            contest: { update: { name: updates.contestName } },
          }),
        },
        include: CONFIGURATION_INCLUDE,
        relationLoadStrategy: 'join',
      });
    }));
    return mapContestConfiguration(row);
  }
}

export class PrismaContestConfigTemplateRepository
  implements ContestConfigTemplateRepository
{
  constructor(private readonly prisma: PrismaClient) {}

  async findById(id: string): Promise<ContestConfigTemplate | null> {
    const row = await this.prisma.contestConfigTemplate.findUnique({
      where: { id },
      include: TEMPLATE_INCLUDE,
      relationLoadStrategy: 'join',
    });
    return row ? mapContestConfigTemplate(row) : null;
  }

  async findOfferedContestTypes(sportLeagueIds: readonly string[]): Promise<Map<string, ContestType[]>> {
    if (sportLeagueIds.length === 0) return new Map();
    const rows = await this.prisma.contestConfigTemplate.findMany({
      where: { sportLeagueId: { in: [...new Set(sportLeagueIds)] }, active: true },
      select: { sportLeagueId: true, contestType: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }, { templateKey: 'asc' }],
    });
    const offered = new Map<string, ContestType[]>();
    for (const row of rows) {
      const types = offered.get(row.sportLeagueId) ?? [];
      const { contestType } = row;
      if (!types.includes(contestType)) types.push(contestType);
      offered.set(row.sportLeagueId, types);
    }
    return offered;
  }

  async findOfLeague(sportLeagueId: string): Promise<ContestConfigTemplate[]> {
    return this.findTemplates({ sportLeagueId });
  }

  async findActive(): Promise<ContestConfigTemplate[]> {
    return this.findTemplates({ active: true });
  }

  async findActiveOfLeague(sportLeagueId: string): Promise<ContestConfigTemplate[]> {
    return this.findTemplates({ sportLeagueId, active: true });
  }

  async findActiveCoveringSlotDefinitions(sportLeagueId: string, slotDefinitionIds: readonly string[]): Promise<ContestConfigTemplate[]> {
    if (slotDefinitionIds.length === 0) return [];
    return this.findTemplates({
      sportLeagueId,
      active: true,
      // Covering one of the slot definitions: where the template is offered (#2010).
      slots: { some: { sportLeagueCompetitionSlotId: { in: [...new Set(slotDefinitionIds)] } } },
    });
  }

  /** The templates a fixed where picks, in the one order every template read lists them. */
  private async findTemplates(where: Prisma.ContestConfigTemplateWhereInput): Promise<ContestConfigTemplate[]> {
    const rows = await this.prisma.contestConfigTemplate.findMany({
      where,
      include: TEMPLATE_INCLUDE,
      relationLoadStrategy: 'join',
      orderBy: [
        { sportLeague: { sport: { displayOrder: 'asc' } } },
        { sportLeague: { name: 'asc' } },
        { sortOrder: 'asc' },
        { name: 'asc' },
        { templateKey: 'asc' },
      ],
    });
    return rows.map(mapContestConfigTemplate);
  }

  async update(id: string, updates: ContestConfigTemplateUpdate): Promise<ContestConfigTemplate> {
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
        await replaceScoring(tx, scoringConfigurationId, updates.scoring);
      }
      if (updates.rules !== undefined) {
        const { rulesConfigurationId } = await tx.contestConfigTemplate.findUniqueOrThrow({ where: { id }, select: { rulesConfigurationId: true } });
        await replaceRules(tx, rulesConfigurationId, updates.rules);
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
      return mapContestConfigTemplate(row);
    });
  }

  async findSlotDefinitions(sportLeagueId: string, ids: readonly string[]): Promise<ContestTemplateSlot[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.sportLeagueCompetitionSlot.findMany({
      where: { sportLeagueId, id: { in: [...ids] } },
      select: TEMPLATE_SLOT_DEFINITION_SELECT,
    });
    return rows.map(mapTemplateSlot).sort(compareCoveredSlots);
  }
}

/** A configuration's scoring and rules, read with their owner (#2018, #2120). */
const CONFIGURATION_INCLUDE = {
  scoringConfiguration: { include: SCORING_CONFIGURATION_INCLUDE },
  rulesConfiguration: { include: RULES_CONFIGURATION_INCLUDE },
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
  createdAt: Date;
  updatedAt: Date;
}): ContestConfiguration {
  return {
    id: row.id,
    contestId: row.contestId,
    templateId: row.templateId,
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

/** A slot definition as a template lists it (#2010), with where it sits in play (#2153). */
const TEMPLATE_SLOT_DEFINITION_SELECT = {
  id: true,
  key: true,
  name: true,
  slotKind: true,
  weekNumber: true,
  matchFormat: true,
  ...SLOT_PLACE_SELECT,
} as const;

/** A slot definition row selected with `TEMPLATE_SLOT_DEFINITION_SELECT`. */
interface TemplateSlotDefinitionRow extends SlotPlaceRow {
  id: string;
  key: string;
  name: string | null;
  slotKind: SlotKind;
  weekNumber: number | null;
  matchFormat: MatchFormat;
}

/** What every template read joins: the slot definitions it covers (#2010), its scoring and its rules (#2120). The event page adapter maps its offers' templates with it too. */
export const TEMPLATE_INCLUDE = {
  slots: { select: { definition: { select: TEMPLATE_SLOT_DEFINITION_SELECT } } },
  scoringConfiguration: { include: SCORING_CONFIGURATION_INCLUDE },
  rulesConfiguration: { include: RULES_CONFIGURATION_INCLUDE },
} as const;

function mapTemplateSlot(row: TemplateSlotDefinitionRow): ContestTemplateSlot {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    slotKind: row.slotKind,
    weekNumber: row.weekNumber,
    ...slotPlaceOf(row),
    matchFormat: row.matchFormat,
  };
}

/** A template row as the domain reads it. */
export function mapContestConfigTemplate(row: {
  id: string;
  sportLeagueId: string;
  coverageMode: TemplateCoverageMode;
  slots: readonly { definition: TemplateSlotDefinitionRow }[];
  contestType: ContestType;
  templateKey: string;
  name: string;
  description: string;
  sortOrder: number;
  isDefault: boolean;
  active: boolean;
  maxEntriesPerSquad: number | null;
  scoringConfiguration: ScoringConfigurationRow;
  rulesConfiguration: RulesConfigurationRow;
  createdAt: Date;
  updatedAt: Date;
}): ContestConfigTemplate {
  return {
    id: row.id,
    sportLeagueId: row.sportLeagueId,
    coverageMode: row.coverageMode,
    slots: row.slots.map(({ definition }) => mapTemplateSlot(definition)).sort(compareCoveredSlots),
    contestType: row.contestType,
    templateKey: row.templateKey,
    name: row.name,
    description: row.description,
    sortOrder: row.sortOrder,
    isDefault: row.isDefault,
    active: row.active,
    rules: toContestRules(row.rulesConfiguration),
    maxEntriesPerSquad: row.maxEntriesPerSquad,
    scoring: mapScoring(row.scoringConfiguration),
    tiebreaker: mapTiebreaker(row.scoringConfiguration),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
