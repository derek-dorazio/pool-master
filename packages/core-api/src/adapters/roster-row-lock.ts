import type { Prisma, PrismaClient } from '@prisma/client';

/**
 * Row locks on a Season's roster rows (#3302). The roster sync and the player rating job each
 * write many of one Season's rows in one transaction; each takes the rows' locks first, in one
 * statement in id order, so two writers of overlapping rows wait for each other instead of each
 * holding a row the other needs (a deadlock). A statement of an array transaction, so it runs
 * first in the writer's own transaction.
 */
type RowLockClient = Pick<PrismaClient, '$queryRaw'>;

/** Locks the Season's roster rows of `participantIds`, in id order. */
export function lockSeasonRosterRowsOfPlayers(
  client: RowLockClient,
  sportLeagueSeasonId: string,
  participantIds: readonly string[],
): Prisma.PrismaPromise<unknown> {
  // poolmaster-allow-raw-sql: a row lock (SELECT … ORDER BY id FOR UPDATE): Prisma has no row locks
  return client.$queryRaw`SELECT id FROM "sport_league_season_participant_teams" WHERE sport_league_season_id = ${sportLeagueSeasonId}::uuid AND participant_id = ANY(${[...participantIds]}::uuid[]) ORDER BY id FOR UPDATE`;
}

/** Locks the roster rows `rosterRowIds`, in id order. */
export function lockRosterRows(client: RowLockClient, rosterRowIds: readonly string[]): Prisma.PrismaPromise<unknown> {
  // poolmaster-allow-raw-sql: a row lock (SELECT … ORDER BY id FOR UPDATE): Prisma has no row locks
  return client.$queryRaw`SELECT id FROM "sport_league_season_participant_teams" WHERE id = ANY(${[...rosterRowIds]}::uuid[]) ORDER BY id FOR UPDATE`;
}
