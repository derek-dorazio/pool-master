/**
 * The database client an adapter holds (#3154): Prisma's client without its raw-statement
 * methods, so an adapter that writes SQL does not compile. Raw SQL is for what Prisma has no API
 * for, and each such statement lives with the few holders of the full client: the row locks
 * (`adapters/row-locks.ts`), the due-row claims (`adapters/due-row-claims.ts`), the job advisory lock
 * (`job-lock.ts`) and the unit of work's savepoints (`unit-of-work.ts`). An adapter
 * that needs one calls its function with ids, never SQL.
 *
 * The composition root passes the app's full client where this type is asked for; no cast is
 * needed, since leaving methods out keeps the full client assignable.
 */
import type { Prisma } from '@prisma/client';
import type { AppDatabase, Guarded } from './unit-of-work';

/** The raw-statement methods an adapter's client does not have. */
type RawStatementMethod = '$queryRaw' | '$executeRaw' | '$queryRawUnsafe' | '$executeRawUnsafe';

/** A transaction's client as an adapter holds it: no raw statements. */
export type RepositoryTransactionClient = Omit<Prisma.TransactionClient, RawStatementMethod>;

/**
 * The app's client (`AppDatabase`, which refuses a write outside a unit of work) as an adapter
 * holds it: no raw statements, on the client or on the
 * transaction client `$transaction` hands its callback, and no `$extends`, whose extended client
 * would have them again.
 */
export type RepositoryClient = Guarded & Omit<AppDatabase, RawStatementMethod | '$transaction' | '$extends'> & {
  $transaction<R>(work: (tx: RepositoryTransactionClient) => Promise<R>, options?: { maxWait?: number; timeout?: number }): Promise<R>;
  $transaction<const Operations extends readonly Prisma.PrismaPromise<unknown>[]>(operations: Operations): Promise<{ -readonly [Index in keyof Operations]: Awaited<Operations[Index]> }>;
};

/** The client's delegate of a model: its name with a lower-case first letter (`SportEvent` is read at `sportEvent`). */
type DelegateOf<Model extends Prisma.ModelName> = Uncapitalize<Model>;

/** The delegates of every model outside `Models`. */
type OtherDelegates<Models extends Prisma.ModelName> = DelegateOf<Exclude<Prisma.ModelName, Models>>;

/**
 * The repository client with the delegates of `Models` and of no other model (#3975), on the
 * client and on the transaction client `$transaction` hands its callback: a query on a model left
 * out does not compile. Leaving delegates out keeps the full client assignable with no cast.
 *
 * The composition root names an owner's models and hands its adapters this type as
 * `ClientFor<owner>` (`composition/model-owners.ts`); an adapter takes that, never this type with
 * a list of its own.
 */
export type OwnedClient<Models extends Prisma.ModelName> = Guarded & Omit<RepositoryClient, OtherDelegates<Models> | '$transaction'> & {
  $transaction<R>(work: (tx: Omit<RepositoryTransactionClient, OtherDelegates<Models>>) => Promise<R>, options?: { maxWait?: number; timeout?: number }): Promise<R>;
  $transaction<const Operations extends readonly Prisma.PrismaPromise<unknown>[]>(operations: Operations): Promise<{ -readonly [Index in keyof Operations]: Awaited<Operations[Index]> }>;
};
