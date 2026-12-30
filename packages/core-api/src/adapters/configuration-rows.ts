/**
 * The only writers of the rules and scoring rows (#4044). A template's rows and a contest's share
 * their tables, told apart by each row's `kind`, so each side has a class of its own whose every
 * write names that kind: a contest's adapter is handed `ContestConfigurationRows` and a template's
 * `TemplateConfigurationRows`, and neither holds a client with these tables. A contest's writer
 * given a template's row finds nothing to write and fails, and the other way round.
 *
 * Each write joins the caller's open unit of work, as every model call does.
 */
import type { ContestRules, ContestScoring, ContestTiebreaker } from '@poolmaster/shared/domain';
import type { ConfigurationRowClient } from '../composition/model-owners';
import { replaceRules, rulesConfigurationCreate } from './contest-rules-rows';
import { replaceScoring, scoringConfigurationCreate } from './contest-scoring-rows';

/** Which rules and scoring rows a contest's configuration points at. */
export interface ConfigurationRowIds {
  rulesConfigurationId: string;
  scoringConfigurationId: string;
}

/** The writer of contests' own rules and scoring rows. */
export class ContestConfigurationRows {
  constructor(private readonly prisma: ConfigurationRowClient) {}

  /** The rows of a contest being created, a copy of what its template or its commissioner gave. */
  async create(rules: ContestRules, scoring: ContestScoring, tiebreaker: ContestTiebreaker | null): Promise<ConfigurationRowIds> {
    const rulesRow = await this.prisma.contestRulesConfiguration.create({ data: rulesConfigurationCreate('CONTEST', rules), select: { id: true } });
    const scoringRow = await this.prisma.contestScoringConfiguration.create({ data: scoringConfigurationCreate('CONTEST', scoring, tiebreaker), select: { id: true } });
    return { rulesConfigurationId: rulesRow.id, scoringConfigurationId: scoringRow.id };
  }

  async replaceRules(rulesConfigurationId: string, rules: ContestRules): Promise<void> {
    await replaceRules(this.prisma, 'CONTEST', rulesConfigurationId, rules);
  }

  async replaceScoring(scoringConfigurationId: string, scoring: ContestScoring): Promise<void> {
    await replaceScoring(this.prisma, 'CONTEST', scoringConfigurationId, scoring);
  }

  /** Deletes the rows of contest configurations already deleted; their settings rows cascade with them. */
  async delete(rows: readonly ConfigurationRowIds[]): Promise<void> {
    await this.prisma.contestScoringConfiguration.deleteMany({ where: { kind: 'CONTEST', id: { in: rows.map((row) => row.scoringConfigurationId) } } });
    await this.prisma.contestRulesConfiguration.deleteMany({ where: { kind: 'CONTEST', id: { in: rows.map((row) => row.rulesConfigurationId) } } });
  }
}

/** The writer of templates' own rules and scoring rows, which migrations create and root admins edit. */
export class TemplateConfigurationRows {
  constructor(private readonly prisma: ConfigurationRowClient) {}

  async replaceRules(rulesConfigurationId: string, rules: ContestRules): Promise<void> {
    await replaceRules(this.prisma, 'TEMPLATE', rulesConfigurationId, rules);
  }

  async replaceScoring(scoringConfigurationId: string, scoring: ContestScoring): Promise<void> {
    await replaceScoring(this.prisma, 'TEMPLATE', scoringConfigurationId, scoring);
  }
}
