/**
 * A rules configuration's rows (#2120): the parent row of a template's or a contest's rules and the
 * one settings row of its contest type, read with its owner and written as one nested create or a
 * replacement of its settings. The only place that knows how contest rules are stored.
 */
import type { Prisma, PrismaContestConfigurationKind } from '@prisma/client';
import {
  ContestType,
  SurvivorTeamReuse,
  type ContestRules,
  type PickEmMode,
} from '@poolmaster/shared/domain';
import type { ConfigurationRowTransactionClient } from '../composition/model-owners';

/** What every rules configuration read joins: the settings row of each shape (only its type's is present). */
export const RULES_CONFIGURATION_INCLUDE = {
  tierPicks: { select: { picksPerTier: true, countedScores: true } },
  budgetPick: { select: { rosterSize: true, countedScores: true } },
  randomDraw: { select: { picksPerEntry: true, countedScores: true } },
  pickEm: { select: { mode: true, rankedTopN: true } },
  survivor: { select: { lives: true, teamReuse: true } },
  squares: { select: { maxSquaresPerEntry: true } },
} as const satisfies Prisma.ContestRulesConfigurationInclude;

/** A rules configuration row read with `RULES_CONFIGURATION_INCLUDE`. */
export interface RulesConfigurationRow {
  id: string;
  contestType: ContestType;
  tierPicks: { picksPerTier: number; countedScores: number } | null;
  budgetPick: { rosterSize: number; countedScores: number } | null;
  randomDraw: { picksPerEntry: number; countedScores: number } | null;
  pickEm: { mode: PickEmMode; rankedTopN: number | null } | null;
  survivor: { lives: number; teamReuse: SurvivorTeamReuse } | null;
  squares: { maxSquaresPerEntry: number } | null;
}

/**
 * The rules a row holds. Every write makes its type's settings row (a bracket has none); a row
 * without it is a data defect and fails loudly here, never read as a guess.
 */
export function toContestRules(row: RulesConfigurationRow): ContestRules {
  const missing = (): never => {
    throw new Error(`Rules configuration ${row.id} is ${row.contestType} but has no settings row`);
  };
  switch (row.contestType) {
    case ContestType.TIERED:
    case ContestType.CLUTCH_CARD: {
      const tier = row.tierPicks ?? missing();
      return { contestType: row.contestType, picksPerTier: tier.picksPerTier, countedScores: tier.countedScores };
    }
    case ContestType.BUDGET_PICK: {
      const budget = row.budgetPick ?? missing();
      return { contestType: row.contestType, rosterSize: budget.rosterSize, countedScores: budget.countedScores };
    }
    case ContestType.RANDOM_DRAW: {
      const draw = row.randomDraw ?? missing();
      return { contestType: row.contestType, picksPerEntry: draw.picksPerEntry, countedScores: draw.countedScores };
    }
    case ContestType.PICK_EM: {
      const pickEm = row.pickEm ?? missing();
      return { contestType: row.contestType, mode: pickEm.mode, rankedTopN: pickEm.rankedTopN };
    }
    case ContestType.SURVIVOR: {
      const survivor = row.survivor ?? missing();
      return {
        contestType: row.contestType,
        lives: survivor.lives,
        reuseTeamsOnceAllUsed: survivor.teamReuse === SurvivorTeamReuse.AGAIN_ONCE_ALL_USED,
      };
    }
    case ContestType.SQUARES:
      return { contestType: row.contestType, maxSquaresPerEntry: (row.squares ?? missing()).maxSquaresPerEntry };
    case ContestType.BRACKET:
      return { contestType: row.contestType };
  }
}

/**
 * The settings row these rules write, as a nested create under their configuration. A survivor's
 * `lives` and reuse, and a pick'em's `rankedTopN`, are stored as given: `ContestRules` always
 * carries them (`storedContestRules` writes them in from a request), so this adapter invents none.
 */
/**
 * A rules configuration's rows, named by its own relations only, so no write of it can reach a
 * model with a status transition table through the template or contest it hangs from (#3223).
 */
type RulesSettingsCreate = Pick<Prisma.ContestRulesConfigurationCreateInput, 'tierPicks' | 'budgetPick' | 'randomDraw' | 'pickEm' | 'survivor' | 'squares'>;

function settingsCreate(rules: ContestRules): RulesSettingsCreate {
  switch (rules.contestType) {
    case ContestType.TIERED:
    case ContestType.CLUTCH_CARD:
      return { tierPicks: { create: { picksPerTier: rules.picksPerTier, countedScores: rules.countedScores } } };
    case ContestType.BUDGET_PICK:
      return { budgetPick: { create: { rosterSize: rules.rosterSize, countedScores: rules.countedScores } } };
    case ContestType.RANDOM_DRAW:
      return { randomDraw: { create: { picksPerEntry: rules.picksPerEntry, countedScores: rules.countedScores } } };
    case ContestType.PICK_EM:
      return { pickEm: { create: { mode: rules.mode, rankedTopN: rules.rankedTopN } } };
    case ContestType.SURVIVOR:
      return {
        survivor: {
          create: {
            lives: rules.lives,
            teamReuse: rules.reuseTeamsOnceAllUsed ? SurvivorTeamReuse.AGAIN_ONCE_ALL_USED : SurvivorTeamReuse.NEVER,
          },
        },
      };
    case ContestType.SQUARES:
      return { squares: { create: { maxSquaresPerEntry: rules.maxSquaresPerEntry } } };
    case ContestType.BRACKET:
      return {};
  }
}

/** A new rules configuration of a template or a contest (`kind`) holding these rules, as one nested create. */
export function rulesConfigurationCreate(kind: PrismaContestConfigurationKind, rules: ContestRules): RulesSettingsCreate & Pick<Prisma.ContestRulesConfigurationCreateInput, 'kind' | 'contestType'> {
  return { kind, contestType: rules.contestType, ...settingsCreate(rules) };
}

/**
 * Replaces a configuration's rules in place (#2120): its settings row goes and the new one is
 * written. The rules keep their contest type and `kind`, which the owner fixes: a configuration of
 * the other kind is not found and the write fails (#4044). Run inside the caller's transaction.
 */
export async function replaceRules(tx: ConfigurationRowTransactionClient, kind: PrismaContestConfigurationKind, configurationId: string, rules: ContestRules): Promise<void> {
  // The type never changes, so only that type's settings row can be there.
  const where = { configurationId, configuration: { kind } };
  switch (rules.contestType) {
    case ContestType.TIERED:
    case ContestType.CLUTCH_CARD:
      await tx.contestRulesTierPicks.deleteMany({ where });
      break;
    case ContestType.BUDGET_PICK:
      await tx.contestRulesBudgetPick.deleteMany({ where });
      break;
    case ContestType.RANDOM_DRAW:
      await tx.contestRulesRandomDraw.deleteMany({ where });
      break;
    case ContestType.PICK_EM:
      await tx.contestRulesPickEm.deleteMany({ where });
      break;
    case ContestType.SURVIVOR:
      await tx.contestRulesSurvivor.deleteMany({ where });
      break;
    case ContestType.SQUARES:
      await tx.contestRulesSquares.deleteMany({ where });
      break;
    case ContestType.BRACKET:
      break;
  }
  // Keyed by id, kind and type: another kind's row, or rules of another type than the owner's, find no row and fail.
  await tx.contestRulesConfiguration.update({ where: { id_kind_contestType: { id: configurationId, kind, contestType: rules.contestType } }, data: settingsCreate(rules) });
}
