import { Prisma } from '@prisma/client';
import { mayFailOnConstraint } from './unit-of-work';

/**
 * The unique keys a create can lose to a create of the same row sent at the same moment (#2869).
 * A service checks a key is free before it writes, so two requests sent at once both pass the
 * check and the second write meets the row the first one made at the database's unique index.
 * The repository names the index it lost to as one of these keys, in domain terms, and the
 * service answers with the same typed refusal its check gives, so the loser never gets a 500.
 */
export const UniqueKey = {
  /** One account per email address. */
  USER_EMAIL: 'USER_EMAIL',
  /** One account per username. */
  USER_USERNAME: 'USER_USERNAME',
  /** One league per league code. */
  LEAGUE_CODE: 'LEAGUE_CODE',
  /** One league membership per person per league. */
  LEAGUE_MEMBERSHIP: 'LEAGUE_MEMBERSHIP',
  /** One team per name per league. */
  SQUAD_NAME: 'SQUAD_NAME',
  /** One random draw per contest (#601): a second press of Draw loses here. */
  CONTEST_DRAW: 'CONTEST_DRAW',
  /** One name per team's entries in a contest, case ignored (#3151). */
  CONTEST_ENTRY_NAME: 'CONTEST_ENTRY_NAME',
  /** One team per person per league. */
  SQUAD_MEMBERSHIP: 'SQUAD_MEMBERSHIP',
  /**
   * One PENDING invitation per address in a league, league and co-owner invitations alike (#2870):
   * a partial unique index the migration adds, so a repeat of the same request answers as a repeat.
   */
  PENDING_INVITATION: 'PENDING_INVITATION',
} as const;
export type UniqueKey = (typeof UniqueKey)[keyof typeof UniqueKey];

/** A repository create refused because another write already holds `key`. */
class UniqueKeyTakenError extends Error {
  constructor(readonly key: UniqueKey) {
    super(`Unique key already taken: ${key}`);
    this.name = 'UniqueKeyTakenError';
  }
}

/**
 * One of a repository's unique indexes: its database columns (the `@map` names, as Prisma names them
 * in a refusal's `target`), and its key.
 */
export interface UniqueIndexKey {
  columns: readonly string[];
  key: UniqueKey;
}

/** The index among `indexes` that refused `error`'s write; undefined for any other error. */
function refusedIndexOf(error: unknown, indexes: readonly UniqueIndexKey[]): UniqueIndexKey | undefined {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return undefined;
  const target = error.meta?.['target'];
  if (!Array.isArray(target)) return undefined;
  const refused = new Set(target.map(String));
  return indexes.find(({ columns }) => columns.length === refused.size && columns.every((column) => refused.has(column)));
}

/**
 * Runs a repository write; when one of `indexes` refuses it, throws `UniqueKeyTakenError` with that
 * index's key. Any other error, a refusal by an index not listed included, goes on as it is.
 */
export async function refusingTakenKeys<T>(indexes: readonly UniqueIndexKey[], write: () => Promise<T>): Promise<T> {
  try {
    return await mayFailOnConstraint(write);
  } catch (error) {
    const refused = refusedIndexOf(error, indexes);
    if (refused) throw new UniqueKeyTakenError(refused.key);
    throw error;
  }
}

/** The key a write lost to, or null when `error` is not a lost unique key. */
export function takenKeyOf(error: unknown): UniqueKey | null {
  return error instanceof UniqueKeyTakenError ? error.key : null;
}
