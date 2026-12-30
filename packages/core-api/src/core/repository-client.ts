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

/** A model's relation fields and what each points at, from Prisma's own payload type. */
type RelationsOf<Model extends Prisma.ModelName> = Prisma.TypeMap['model'][Model]['payload']['objects'];

/** The model a relation field of `Model` points at; never for a field that is no relation. */
type TargetOf<Model extends Prisma.ModelName, Field> = Field extends keyof RelationsOf<Model>
  ? NonNullable<RelationsOf<Model>[Field] extends ReadonlyArray<infer One> ? One : RelationsOf<Model>[Field]> extends { name: infer Name extends Prisma.ModelName } ? Name : never
  : never;

/**
 * A write's data for `Model` as an owner of `Models` may send it: a relation field that leads to a
 * model outside `Models` is `never`, so a nested create, connect, update or delete of another
 * owner's row does not compile. Scalar fields, foreign key ids among them, are untouched, and a
 * relation to one of the owner's own models keeps its nested writes, narrowed the same way.
 */
type OwnedData<Model extends Prisma.ModelName, Data, Models extends Prisma.ModelName> = Data extends readonly unknown[]
  ? { [Index in keyof Data]: OwnedData<Model, Data[Index], Models> }
  : Data extends object
    ? { [Field in keyof Data]: [TargetOf<Model, Field>] extends [never] ? Data[Field] : TargetOf<Model, Field> extends Models ? OwnedNested<TargetOf<Model, Field>, Data[Field], Models> : never }
    : Data;

/** The nested writes under a relation to an owned model: each one's row data is narrowed in turn. */
type OwnedNested<Target extends Prisma.ModelName, Nested, Models extends Prisma.ModelName> = Nested extends object
  ? { [Verb in keyof Nested]: Verb extends 'create' | 'update' | 'data' ? OwnedNestedRows<Target, Nested[Verb], Models> : Verb extends 'upsert' | 'connectOrCreate' | 'createMany' | 'updateMany' ? OwnedNestedRows<Target, Nested[Verb], Models> : Nested[Verb] }
  : Nested;

/** One nested write's rows: a row, a list of rows, or an envelope (`{ where, data }`, `{ create, update }`) holding them. */
type OwnedNestedRows<Target extends Prisma.ModelName, Rows, Models extends Prisma.ModelName> = Rows extends readonly unknown[]
  ? { [Index in keyof Rows]: OwnedNestedRows<Target, Rows[Index], Models> }
  : Rows extends { data: infer Data }
    ? Omit<Rows, 'data'> & { data: OwnedData<Target, Data, Models> }
    : Rows extends { create: infer Create } | { update: infer Update }
      ? Omit<Rows, 'create' | 'update'> & (Rows extends { create: unknown } ? { create: OwnedData<Target, Create, Models> } : unknown) & (Rows extends { update: unknown } ? { update: OwnedData<Target, Update, Models> } : unknown)
      : OwnedData<Target, Rows, Models>;

/**
 * A write's arguments with its row data narrowed (`data`, and an upsert's `create` and `update`),
 * under Prisma's own check of the argument names (`SelectSubset` against the method's `Allowed`
 * arguments), so a misspelt argument, or `select` with `include`, is refused as on the full client.
 */
type OwnedWriteArgs<Model extends Prisma.ModelName, Args, Allowed, Models extends Prisma.ModelName> = Prisma.SelectSubset<{
  [Key in keyof Args]: Key extends 'data' | 'create' | 'update' ? OwnedData<Model, Args[Key], Models> : Args[Key];
}, Allowed>;

type WriteOperation = 'create' | 'createMany' | 'createManyAndReturn' | 'update' | 'updateMany' | 'updateManyAndReturn' | 'upsert';

/** A model's delegate whose writes take only data an owner of `Models` may send. */
type OwnedDelegate<Model extends Prisma.ModelName, Delegate, Models extends Prisma.ModelName> = Omit<Delegate, WriteOperation> & {
  [Operation in WriteOperation & keyof Delegate]: <Args extends Prisma.Args<Delegate, Operation>>(args: Args & OwnedWriteArgs<Model, Args, Prisma.Args<Delegate, Operation>, Models>) => Prisma.PrismaPromise<Prisma.Result<Delegate, Args, Operation>>;
};

/** The delegates of `Models` on a client, each with its writes narrowed. */
type OwnedDelegates<Client, Models extends Prisma.ModelName> = {
  [Model in Models as DelegateOf<Model> & keyof Client]: OwnedDelegate<Model, Client[DelegateOf<Model> & keyof Client], Models>;
};

/** What a client has beside its model delegates: `$transaction` and the like. */
type NotDelegates<Client> = Omit<Client, DelegateOf<Prisma.ModelName> | '$transaction'>;

/**
 * The client `OwnedClient`'s `$transaction` hands its callback: the same models, writes narrowed
 * alike. An adapter's helper that runs inside its transaction takes it, named by its owner
 * (`TransactionClientFor`, `composition/model-owners.ts`).
 */
export type OwnedTransactionClient<Models extends Prisma.ModelName> = NotDelegates<RepositoryTransactionClient> & OwnedDelegates<RepositoryTransactionClient, Models>;

/**
 * The repository client with the delegates of `Models` and of no other model (#3975), on the
 * client and on the transaction client `$transaction` hands its callback: a query on a model left
 * out does not compile, and neither does a write whose data creates, connects, updates or deletes a
 * row of a model left out through a relation (#4020). It is derived from `RepositoryClient` by
 * mapping, so it names nothing the real client lacks; Prisma's generic write methods are not
 * assignable to the narrowed ones, so the composition root casts once (`ownedClient`).
 *
 * The composition root names an owner's models and hands its adapters this type as
 * `ClientFor<owner>` (`composition/model-owners.ts`); an adapter takes that, never this type with
 * a list of its own.
 */
export type OwnedClient<Models extends Prisma.ModelName> = Guarded & NotDelegates<RepositoryClient> & OwnedDelegates<RepositoryClient, Models> & {
  $transaction<R>(work: (tx: OwnedTransactionClient<Models>) => Promise<R>, options?: { maxWait?: number; timeout?: number }): Promise<R>;
  $transaction<const Operations extends readonly Prisma.PrismaPromise<unknown>[]>(operations: Operations): Promise<{ -readonly [Index in keyof Operations]: Awaited<Operations[Index]> }>;
};
