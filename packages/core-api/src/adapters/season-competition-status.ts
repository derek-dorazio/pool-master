/**
 * The one writer of a Season competition's and a Season phase's status (#3160): both move only
 * here, by a declared move of `SEASON_COMPETITION_STATUS_MOVES`, guarded by the statuses they move
 * from. The status repository calls these, and a result writer that works the statuses out in its
 * own transaction (#3116) calls them there. A competition or phase is created by leaving the
 * column out: the schema default is SCHEDULED.
 */

import type { Prisma } from '@prisma/client';
import type { WithoutStatus } from './without-status';
import type { SeasonCompetitionMove } from '@poolmaster/shared/db';
import type { SeasonCompetitionStatusMove } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import type { RepositoryClient, RepositoryTransactionClient } from '../core/repository-client';

/**
 * Moves the competition, with its champion, while it still has a status the move starts from (or
 * the status it keeps) and the champion it was read with; answers whether this call moved it.
 *
 * Cases:
 * - moves: a declared move, from one of its `from` statuses into its `to`
 * - keeps: the status stays, and only the champion changes, while the status is still the one kept
 */
export async function moveSeasonCompetitionStatus(tx: ClientFor<'sportCatalog'>, seasonCompetitionId: string, { status, champion }: SeasonCompetitionMove): Promise<boolean> {
  const moved = await tx.sportLeagueSeasonCompetition.updateMany({
    where: { id: seasonCompetitionId, status: { in: 'keeps' in status ? [status.keeps] : [...status.from] }, championParticipantId: champion.from },
    data: { ...('to' in status && { status: status.to }), championParticipantId: champion.to },
  });
  return moved.count === 1;
}

/** Moves the phases still in a status the move starts from; answers the ids this call moved. */
export async function moveSeasonPhaseStatus(tx: ClientFor<'sportCatalog'>, seasonPhaseIds: readonly string[], move: SeasonCompetitionStatusMove): Promise<string[]> {
  if (seasonPhaseIds.length === 0) return [];
  const rows = await tx.sportLeagueSeasonPhase.updateManyAndReturn({
    where: { id: { in: [...seasonPhaseIds] }, status: { in: [...move.from] } },
    data: { status: move.to },
    select: { id: true },
  });
  return rows.map((row) => row.id);
}

/** Creates a Season's phases, each in its first status (the column's default). */
export function createSeasonPhases(
  db: RepositoryClient | RepositoryTransactionClient,
  rows: readonly WithoutStatus<Prisma.SportLeagueSeasonPhaseCreateManyInput>[],
): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.sportLeagueSeasonPhase.createMany({ data: [...rows] });
}

/** Creates a Season's competitions, each in its first status. Answers them as `select` picks them. */
export function createSeasonCompetitions<S extends Prisma.SportLeagueSeasonCompetitionSelect>(
  db: RepositoryClient | RepositoryTransactionClient,
  rows: readonly WithoutStatus<Prisma.SportLeagueSeasonCompetitionCreateManyInput>[],
  select: S,
) {
  return db.sportLeagueSeasonCompetition.createManyAndReturn({ data: [...rows], select });
}

/** Writes the columns other than the status of the Season competitions the caller's filter picks; answers the unsent statement. */
export function updateSeasonCompetitionsWhere(
  db: RepositoryClient | RepositoryTransactionClient,
  where: Prisma.SportLeagueSeasonCompetitionWhereInput,
  data: WithoutStatus<Prisma.SportLeagueSeasonCompetitionUncheckedUpdateManyInput>,
): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.sportLeagueSeasonCompetition.updateMany({ where, data });
}
