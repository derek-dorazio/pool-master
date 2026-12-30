/**
 * A scoring configuration's rows (#2018): its definition, the settings row of that definition and
 * its tiebreaker, read with the template or contest that owns it, and written as one nested create
 * or a replacement of its settings. The only place that knows how scoring is stored.
 */
import type { Prisma, PrismaContestConfigurationKind } from '@prisma/client';
import {
  GamePickBasis,
  ScoringDefinition,
  type ContestScoring,
  type ContestTiebreaker,
  type TiebreakerKind,
} from '@poolmaster/shared/domain';
import type { ConfigurationRowTransactionClient } from '../composition/model-owners';

/** The settings rows `mapScoring` reads, and no tiebreaker. */
export const SCORING_SETTINGS_INCLUDE = {
  strokesToPar: { select: { unplayedRoundToPar: true } },
  finishPoints: { select: { didNotFinishPoints: true, places: { select: { place: true, points: true }, orderBy: { place: 'asc' } } } },
  gamePoints: { select: { pointsPerWin: true, roundMultiplier: true, upsetBonusPerSeed: true, nonKnockoutPointsPerWin: true, pickBasis: true } },
} as const satisfies Prisma.ContestScoringConfigurationInclude;

/** A scoring configuration's settings rows and its tiebreaker, for a read that needs both. */
export const SCORING_CONFIGURATION_INCLUDE = {
  tiebreaker: { select: { kind: true, min: true, max: true } },
  ...SCORING_SETTINGS_INCLUDE,
} as const satisfies Prisma.ContestScoringConfigurationInclude;

/** A scoring configuration row read with `SCORING_CONFIGURATION_INCLUDE`. */
export interface ScoringConfigurationRow {
  id: string;
  scoringDefinition: ScoringDefinition;
  tiebreaker: { kind: TiebreakerKind; min: number; max: number } | null;
  strokesToPar: { unplayedRoundToPar: number } | null;
  finishPoints: { didNotFinishPoints: number; places: Array<{ place: number; points: number }> } | null;
  gamePoints: { pointsPerWin: number; roundMultiplier: number; upsetBonusPerSeed: number; nonKnockoutPointsPerWin: number | null; pickBasis: GamePickBasis } | null;
}

/** The configuration's tiebreaker; null when it has none. */
export function mapTiebreaker(row: Pick<ScoringConfigurationRow, 'tiebreaker'>): ContestTiebreaker | null {
  return row.tiebreaker === null ? null : { kind: row.tiebreaker.kind, min: row.tiebreaker.min, max: row.tiebreaker.max };
}

/**
 * The configuration's scoring. A participant definition always has its settings row (every write
 * makes it); one without it is a data defect and fails loudly here, never read as a guess.
 */
export function mapScoring(row: Omit<ScoringConfigurationRow, 'tiebreaker'>): ContestScoring {
  const missing = (): never => {
    throw new Error(`Scoring configuration ${row.id} scores by ${row.scoringDefinition} but has no settings row`);
  };
  switch (row.scoringDefinition) {
    case ScoringDefinition.STROKES_TO_PAR_TOTAL:
      return { scoringDefinition: row.scoringDefinition, settings: { unplayedRoundToPar: (row.strokesToPar ?? missing()).unplayedRoundToPar } };
    case ScoringDefinition.FINISH_POSITION_POINTS: {
      const finish = row.finishPoints ?? missing();
      return {
        scoringDefinition: row.scoringDefinition,
        settings: { didNotFinishPoints: finish.didNotFinishPoints, places: finish.places.map(({ place, points }) => ({ place, points })) },
      };
    }
    case ScoringDefinition.KNOCKOUT_ROUND_POINTS: {
      const game = row.gamePoints ?? missing();
      return {
        scoringDefinition: row.scoringDefinition,
        settings: { pointsPerWin: game.pointsPerWin, roundMultiplier: game.roundMultiplier, upsetBonusPerSeed: game.upsetBonusPerSeed, nonKnockoutPointsPerWin: game.nonKnockoutPointsPerWin },
      };
    }
    case ScoringDefinition.COMPOSITE_TOTAL:
      // No settings: the contest's scoring profile weighs each stat (#2030).
      return { scoringDefinition: row.scoringDefinition, settings: {} };
    case ScoringDefinition.CORRECT_PICK:
      // A pick'em's row holds its settings; a survivor has none, scoring survival, not points.
      return {
        scoringDefinition: row.scoringDefinition,
        settings: row.gamePoints === null ? null : { pointsPerWin: row.gamePoints.pointsPerWin, pickBasis: row.gamePoints.pickBasis },
      };
    case ScoringDefinition.SQUARES_PERIOD_WIN:
      return { scoringDefinition: row.scoringDefinition };
  }
}

/** The settings rows a scoring writes, as nested creates under its configuration. */
/**
 * A scoring configuration's rows, named by its own relations only, so no write of it can reach a
 * model with a status transition table through the template or contest it hangs from (#3223).
 */
type ScoringSettingsCreate = Pick<Prisma.ContestScoringConfigurationCreateInput, 'strokesToPar' | 'finishPoints' | 'gamePoints'>;

function settingsCreate(scoring: ContestScoring): ScoringSettingsCreate {
  switch (scoring.scoringDefinition) {
    case ScoringDefinition.STROKES_TO_PAR_TOTAL:
      return { strokesToPar: { create: { unplayedRoundToPar: scoring.settings.unplayedRoundToPar } } };
    case ScoringDefinition.FINISH_POSITION_POINTS:
      return {
        finishPoints: {
          create: {
            didNotFinishPoints: scoring.settings.didNotFinishPoints,
            places: { create: scoring.settings.places.map(({ place, points }) => ({ place, points })) },
          },
        },
      };
    case ScoringDefinition.KNOCKOUT_ROUND_POINTS:
      // A knockout always picks straight up (database check).
      return { gamePoints: { create: { ...scoring.settings, nonKnockoutPointsPerWin: scoring.settings.nonKnockoutPointsPerWin ?? null, pickBasis: GamePickBasis.STRAIGHT_UP } } };
    case ScoringDefinition.COMPOSITE_TOTAL:
      return {};
    case ScoringDefinition.CORRECT_PICK:
      // A correct pick has no round multiplier and no upset bonus (database check).
      return scoring.settings === null
        ? {}
        : { gamePoints: { create: { pointsPerWin: scoring.settings.pointsPerWin, roundMultiplier: 1, upsetBonusPerSeed: 0, pickBasis: scoring.settings.pickBasis } } };
    case ScoringDefinition.SQUARES_PERIOD_WIN:
      return {};
  }
}

/** A new scoring configuration of a template or a contest (`kind`) holding this scoring and tiebreaker, as one nested create. */
export function scoringConfigurationCreate(kind: PrismaContestConfigurationKind, scoring: ContestScoring, tiebreaker: ContestTiebreaker | null): ScoringSettingsCreate & Pick<Prisma.ContestScoringConfigurationCreateInput, 'kind' | 'scoringDefinition' | 'tiebreaker'> {
  return {
    kind,
    scoringDefinition: scoring.scoringDefinition,
    ...settingsCreate(scoring),
    ...(tiebreaker !== null && { tiebreaker: { create: { kind: tiebreaker.kind, min: tiebreaker.min, max: tiebreaker.max } } }),
  };
}

/**
 * Replaces a configuration's scoring in place (#2018): its settings rows go and the new ones are
 * written; its tiebreaker stays. A configuration of the other `kind` is not found and the write
 * fails (#4044). Run inside the caller's transaction.
 */
export async function replaceScoring(tx: ConfigurationRowTransactionClient, kind: PrismaContestConfigurationKind, configurationId: string, scoring: ContestScoring): Promise<void> {
  await tx.contestScoringStrokesToPar.deleteMany({ where: { configurationId } });
  await tx.contestScoringFinishPoints.deleteMany({ where: { configurationId } });
  await tx.contestScoringGamePoints.deleteMany({ where: { configurationId } });
  await tx.contestScoringConfiguration.update({
    where: { id_kind: { id: configurationId, kind } },
    data: { scoringDefinition: scoring.scoringDefinition, ...settingsCreate(scoring) },
  });
}
