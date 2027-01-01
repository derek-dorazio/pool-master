import type { Prisma } from '@prisma/client';
import type { ContestTypeDefinitionReader } from '@poolmaster/shared/db';
import { playerPickContestTypes, PositionProviderCodeMeaning, ProviderSyncKind } from '@poolmaster/shared/domain';

/**
 * Which of a league's optional syncs run, as rows (#2025, #2026, #3478): the one statement of each
 * condition, read for one league by its Syncs card and for every league by the Sports overview.
 */

/** A code naming one of the league's positions, so a roster can sync from its mapping; one that states no position is not (#4175). */
export const NAMES_POSITION_WHERE = {
  meaning: PositionProviderCodeMeaning.NAMES_POSITION,
} as const satisfies Prisma.SportLeaguePositionProviderMappingWhereInput;

/** The roster sync runs where the mapping it reads names a position by a code (#2025, #3288). */
export const ROSTER_SYNC_RUNS_WHERE = {
  ...NAMES_POSITION_WHERE,
  sportLeagueProviderMapping: { syncKinds: { some: { syncKind: ProviderSyncKind.ROSTER } } },
} as const satisfies Prisma.SportLeaguePositionProviderMappingWhereInput;

/** The box score sync runs where the league offers a contest picking players (#2026). */
export function boxScoresSyncRunsWhere(typeDefinitions: Pick<ContestTypeDefinitionReader, 'allDefinitions'>) {
  return {
    contestType: { in: playerPickContestTypes(typeDefinitions.allDefinitions()) },
    active: true,
  } satisfies Prisma.ContestConfigTemplateWhereInput;
}
