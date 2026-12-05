/**
 * A rules configuration's rows (#2120): the parent row of a template's or a contest's rules and the
 * one settings row of its contest type, read with its owner and written as one nested create or a
 * replacement of its settings. The only place that knows how contest rules are stored.
 */
import type { Prisma } from '@prisma/client';
import {
  ContestType,
  SurvivorTeamReuse,
  type ContestRules,
  type PickEmMode,
} from '@poolmaster/shared/domain';

/** Which rules configuration an owner points at, and the contest type its rules are of. */
export interface RulesConfigurationRef {
  rulesConfigurationId: string;
  contestType: ContestType;
}

/** What reading rules needs of a client or transaction: the settings tables. */
type RulesSettingsDb = Pick<
  Prisma.TransactionClient,
  'contestRulesTierPicks' | 'contestRulesBudgetPick' | 'contestRulesRandomDraw' | 'contestRulesPickEm' | 'contestRulesSurvivor' | 'contestRulesSquares'
>;

/** A rules configuration with the settings row of each shape (only its type's is present). */
interface RulesConfigurationRow {
  id: string;
  contestType: ContestType;
  tierPicks: { picksPerTier: number; countedScores: number } | null;
  budgetPick: { rosterSize: number; countedScores: number } | null;
  randomDraw: { picksPerEntry: number; countedScores: number } | null;
  pickEm: { mode: PickEmMode } | null;
  survivor: { lives: number; teamReuse: SurvivorTeamReuse } | null;
  squares: { maxSquaresPerEntry: number } | null;
}

/**
 * Reads the settings rows these owners' rules need (#2120). The owner already knows its contest
 * type, so only that type's settings table is read: one batched read per settings table the owners
 * use, and none for a bracket, whatever the number of owners. The parent rules row is not read.
 * Answers how to read each owner's rules from what was read.
 */
async function readSettings(db: RulesSettingsDb, refs: readonly RulesConfigurationRef[]): Promise<(ref: RulesConfigurationRef) => ContestRules> {
  const idsOf = (...types: ContestType[]) => [...new Set(refs.filter((ref) => types.includes(ref.contestType)).map((ref) => ref.rulesConfigurationId))];
  const byConfiguration = async <Row extends { configurationId: string }>(ids: string[], find: (where: { configurationId: { in: string[] } }) => Promise<Row[]>) =>
    ids.length === 0 ? new Map<string, Row>() : new Map((await find({ configurationId: { in: ids } })).map((row) => [row.configurationId, row]));
  const [tierPicks, budgetPick, randomDraw, pickEm, survivor, squares] = await Promise.all([
    byConfiguration(idsOf(ContestType.TIERED, ContestType.CLUTCH_CARD), (where) => db.contestRulesTierPicks.findMany({ where, select: { configurationId: true, picksPerTier: true, countedScores: true } })),
    byConfiguration(idsOf(ContestType.BUDGET_PICK), (where) => db.contestRulesBudgetPick.findMany({ where, select: { configurationId: true, rosterSize: true, countedScores: true } })),
    byConfiguration(idsOf(ContestType.RANDOM_DRAW), (where) => db.contestRulesRandomDraw.findMany({ where, select: { configurationId: true, picksPerEntry: true, countedScores: true } })),
    byConfiguration(idsOf(ContestType.PICK_EM), (where) => db.contestRulesPickEm.findMany({ where, select: { configurationId: true, mode: true } })),
    byConfiguration(idsOf(ContestType.SURVIVOR), (where) => db.contestRulesSurvivor.findMany({ where, select: { configurationId: true, lives: true, teamReuse: true } })),
    byConfiguration(idsOf(ContestType.SQUARES), (where) => db.contestRulesSquares.findMany({ where, select: { configurationId: true, maxSquaresPerEntry: true } })),
  ]);
  return ({ rulesConfigurationId: id, contestType }) => toContestRules({
    id,
    contestType,
    tierPicks: tierPicks.get(id) ?? null,
    budgetPick: budgetPick.get(id) ?? null,
    randomDraw: randomDraw.get(id) ?? null,
    pickEm: pickEm.get(id) ?? null,
    survivor: survivor.get(id) ?? null,
    squares: squares.get(id) ?? null,
  });
}

/** The rules of each owner's configuration, by the configuration's id, in one read per settings table used. */
export async function readContestRules(db: RulesSettingsDb, refs: readonly RulesConfigurationRef[]): Promise<Map<string, ContestRules>> {
  const rulesOf = await readSettings(db, refs);
  return new Map(refs.map((ref) => [ref.rulesConfigurationId, rulesOf(ref)]));
}

/** The rules of one owner's configuration: one read of its type's settings table, none for a bracket. */
export async function readOneContestRules(db: RulesSettingsDb, ref: RulesConfigurationRef): Promise<ContestRules> {
  return (await readSettings(db, [ref]))(ref);
}

/**
 * The rules a row holds. Every write makes its type's settings row (a bracket has none); a row
 * without it is a data defect and fails loudly here, never read as a guess.
 */
function toContestRules(row: RulesConfigurationRow): ContestRules {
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
    case ContestType.PICK_EM:
      return { contestType: row.contestType, mode: (row.pickEm ?? missing()).mode };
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
 * `lives` and reuse are stored as given: the service writes them in (`storedContestRules`), and the
 * database refuses a survivor row without them rather than this adapter inventing one.
 */
function settingsCreate(rules: ContestRules): Omit<Prisma.ContestRulesConfigurationCreateInput, 'contestType'> {
  switch (rules.contestType) {
    case ContestType.TIERED:
    case ContestType.CLUTCH_CARD:
      return { tierPicks: { create: { picksPerTier: rules.picksPerTier, countedScores: rules.countedScores } } };
    case ContestType.BUDGET_PICK:
      return { budgetPick: { create: { rosterSize: rules.rosterSize, countedScores: rules.countedScores } } };
    case ContestType.RANDOM_DRAW:
      return { randomDraw: { create: { picksPerEntry: rules.picksPerEntry, countedScores: rules.countedScores } } };
    case ContestType.PICK_EM:
      return { pickEm: { create: { mode: rules.mode } } };
    case ContestType.SURVIVOR: {
      if (rules.lives === undefined || rules.reuseTeamsOnceAllUsed === undefined) {
        throw new Error('Survivor rules are stored with their lives and team reuse set (storedContestRules)');
      }
      return {
        survivor: {
          create: {
            lives: rules.lives,
            teamReuse: rules.reuseTeamsOnceAllUsed ? SurvivorTeamReuse.AGAIN_ONCE_ALL_USED : SurvivorTeamReuse.NEVER,
          },
        },
      };
    }
    case ContestType.SQUARES:
      return { squares: { create: { maxSquaresPerEntry: rules.maxSquaresPerEntry } } };
    case ContestType.BRACKET:
      return {};
  }
}

/** A new rules configuration holding these rules, as one nested create. */
export function rulesConfigurationCreate(rules: ContestRules): Prisma.ContestRulesConfigurationCreateInput {
  return { contestType: rules.contestType, ...settingsCreate(rules) };
}

/**
 * Replaces a configuration's rules in place (#2120): its settings row goes and the new one is
 * written. The rules keep their contest type, which the owner fixes. Run inside the caller's transaction.
 */
export async function replaceRules(tx: Prisma.TransactionClient, configurationId: string, rules: ContestRules): Promise<void> {
  // The type never changes, so only that type's settings row can be there.
  const where = { configurationId };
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
  // Keyed by id and type: rules of another type than the owner's find no row and fail.
  await tx.contestRulesConfiguration.update({ where: { id_contestType: { id: configurationId, contestType: rules.contestType } }, data: settingsCreate(rules) });
}
