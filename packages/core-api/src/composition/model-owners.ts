/**
 * Which owner each table belongs to (#3975): the one module that loads and writes it. Everything
 * else asks that owner's named reads and writes (`composition/owners.ts`), and an adapter built
 * for one owner cannot query another owner's table: its client (`ClientFor`) has no delegate for it.
 *
 * The table itself is `ModelOwners` in `packages/shared/db/model-owners.ts`, where the contract
 * can read its keys too. Here it is held to the model: every model has exactly one owner, for
 * writes and reads alike, and a new model with no owner is a compile error (`EveryModelOnce`).
 *
 * Don't use for: deciding who may call a port. No table says that; a port's owner is where it is
 * built (`composition/owners.ts`), and what is not handed out cannot be held.
 */
import type { Prisma } from '@prisma/client';
import type { ModelOwners as ModelOwnerTable, Owner } from '@poolmaster/shared/db';
import type { OwnedClient, OwnedTransactionClient } from '../core/repository-client';

/**
 * Holds the table to the model: a model with no owner, an owner that is not one of `Owner`, and a
 * key that is no model (one renamed or deleted) each fail to compile.
 */
type EveryModelOnce<Table extends Record<Prisma.ModelName, Owner> & Record<Exclude<keyof Table, Prisma.ModelName>, never>> = Table;

type ModelOwners = EveryModelOnce<ModelOwnerTable>;

/** The models `owner` owns, by `ModelOwners`. */
export type ModelsOf<O extends Owner> = { [Model in Prisma.ModelName]: ModelOwners[Model] extends O ? Model : never }[Prisma.ModelName];

/**
 * The database client an adapter of `owner` holds: the repository client with the delegates of
 * that owner's models and no other, on the client and on the transaction client alike. A query on
 * another owner's table (`this.prisma.contest` in an events adapter) does not compile; that fact is
 * asked of its owner by id, and the two answers are joined in the service.
 *
 * The composition root makes it from the one repository client (`clientFor` in
 * `composition/owners.ts`, over `ownedClient`, the hold's one cast) and passes it to the owner's builder.
 *
 * A write's data is narrowed the same way (#4020): a relation field that leads to another owner's
 * model is `never`, so a nested create, connect, update or delete of another owner's row does not
 * compile. A foreign key id, and a nested write of the owner's own rows, do.
 *
 * Don't use for: stopping a read of another owner's table through a relation of an owned model.
 * Prisma's types still allow a nested `select`, `include` or `_count` and a relation call
 * (`findUnique(…).relation()`); those are held by the port's return type (other owners' ids,
 * never their rows) and by review. Nor does it stop an adapter still built on the whole
 * `RepositoryClient` from querying this owner's tables.
 */
export type ClientFor<O extends Owner> = OwnedClient<ModelsOf<O>>;

/** The template tables of the contests owner. */
export type TemplateModel = Extract<ModelsOf<'contests'>, `ContestConfigTemplate${string}`>;

/** The contests owner's tables that hold rules and scoring, a template's rows beside a contest's (`PrismaContestConfigurationKind`). */
export type ConfigurationRowModel = Extract<ModelsOf<'contests'>, `ContestRules${string}` | `ContestScoring${string}`>;

/** Every other table of the contests owner: contests, their configurations, entries, picks and results. */
export type ContestModel = Exclude<ModelsOf<'contests'>, TemplateModel | ConfigurationRowModel>;

/**
 * The contests owner's client, split so that contest code cannot write a template's rows and
 * template code cannot write a contest's (#4044). A contest's adapter holds `ContestClient` and a
 * template's holds `TemplateClient`: neither has a delegate for the other's tables or takes a
 * nested write into one. Neither has the rules and scoring tables, which the two share: those are
 * written only through `ContestConfigurationRows` and `TemplateConfigurationRows`
 * (`adapters/configuration-rows.ts`), each handed to its own side and fixed to its own kind.
 *
 * Don't use for: a read's joins. A nested `select` from a contest to its template still compiles,
 * as `ClientFor` says of every owner.
 */
export type ContestClient = OwnedClient<ContestModel>;
export type ContestTransactionClient = OwnedTransactionClient<ContestModel>;
export type TemplateClient = OwnedClient<TemplateModel>;
export type ConfigurationRowClient = OwnedClient<ConfigurationRowModel>;
export type ConfigurationRowTransactionClient = OwnedTransactionClient<ConfigurationRowModel>;

/** The client an adapter's own `$transaction` hands it, for a helper that runs inside one: `ClientFor`'s tables, held the same way. */
export type TransactionClientFor<O extends Owner> = OwnedTransactionClient<ModelsOf<O>>;
