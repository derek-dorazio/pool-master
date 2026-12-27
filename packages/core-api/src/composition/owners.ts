// Where each kind of data gets its one owner (#3975; rules/architecture-rules.md §5 *The service, layer by layer*).

import type { AdminOverrideSyncEffectWriter, ClosedYearReader, CrownedCupReader, WeekPollReader, WeekPollWriter } from '@poolmaster/shared/db';
import { PrismaAdminOverrideSyncEffectWriter } from '../adapters/prisma-admin-override-repository';
import { PrismaClosedYearReader } from '../adapters/prisma-closed-year-reader';
import { PrismaCrownedCupReader } from '../adapters/prisma-crowned-cup-reader';
import { PrismaWeekPollReader } from '../adapters/prisma-week-poll-reader';
import { PrismaWeekPollWriter } from '../adapters/prisma-week-poll-writer';
import type { RepositoryClient } from '../core/repository-client';
import type { AppDatabase } from '../core/unit-of-work';
import type { ClientFor, Owner } from './model-owners';

/** What the events owner is handed of other owners: their named writes its own writers call. */
export interface EventsOwnerDeps {
  /** The admin overrides owner's write of what a feed's poll does to the root admins' poll fills it met. */
  readonly overrideSyncEffects: AdminOverrideSyncEffectWriter;
}

/**
 * The events owner: the one place an adapter over the events tables is built, from a client that
 * holds those tables and no other (`ClientFor<'events'>`). It returns its named readers and
 * writers and nothing else, so no other code holds an events adapter or its client: a service of
 * any module, the events module's own included, is given one of these or nothing.
 *
 * A reader here is the port itself where each of its methods already answers one question with a
 * type shaped for it (the week polls); a reader class is written only where an answer is computed
 * from rows or joins reads. No logic belongs here: one construction per line.
 *
 * So far it holds the week's stored poll. Every other events table moves here by its own ticket
 * (#3975), each move taking its keys off the flat `Adapters` type.
 */
function buildEventsOwner(client: ClientFor<'events'>, deps: EventsOwnerDeps) {
  const weekPolls: WeekPollReader = new PrismaWeekPollReader(client);
  const weekPollWriter: WeekPollWriter = new PrismaWeekPollWriter(client, deps.overrideSyncEffects);
  return { weekPolls, weekPollWriter };
}

/**
 * The repository client as one owner's adapters hold it. This is the one cast of the owner hold
 * (#4020): `ClientFor` is derived from `RepositoryClient` by mapping, so it only takes abilities
 * away (other owners' delegates, and other owners' rows in a write's data) and names nothing the
 * real client lacks. TypeScript cannot see that by itself, because Prisma's write methods are
 * generic over their own argument types and a generic method is not assignable to one whose
 * arguments are narrowed by a second generic. No adapter and no owner builder casts.
 */
function clientFor<O extends Owner>(client: RepositoryClient): ClientFor<O> {
  return client as ClientFor<O>;
}

/**
 * The championship owner (#3971): so far, what a league's closed years saved. An open year's
 * finishes and the close itself wait for their own ticket (#3975).
 */
function buildChampionshipOwner(client: ClientFor<'championship'>) {
  const closedYears: ClosedYearReader = new PrismaClosedYearReader(client);
  return { closedYears };
}

/**
 * The cups owner (#3971): so far, what a league's crowned cups saved. An open cup's reads and the
 * crowning itself wait for their own ticket (#3975).
 */
function buildCupsOwner(client: ClientFor<'cups'>) {
  const crownedCups: CrownedCupReader = new PrismaCrownedCupReader(client);
  return { crownedCups };
}

/**
 * Builds every owner once, in dependency order: an owner is given the already-built owners (or,
 * until they have a builder, their named reads and writes) it asks, so two owners cannot need
 * each other.
 */
export function buildOwners(fullClient: AppDatabase) {
  // The admin overrides owner's, built here from the whole client until that owner has its builder (#3975).
  const repositoryClient: RepositoryClient = fullClient;
  const overrideSyncEffects: AdminOverrideSyncEffectWriter = new PrismaAdminOverrideSyncEffectWriter(repositoryClient);
  const events = buildEventsOwner(clientFor<'events'>(repositoryClient), { overrideSyncEffects });
  const championship = buildChampionshipOwner(clientFor<'championship'>(repositoryClient));
  const cups = buildCupsOwner(clientFor<'cups'>(repositoryClient));
  return { events, championship, cups };
}

/**
 * What the composition root hands a module's factory or a route plugin of the data that has an
 * owner: each owner's named readers and writers. It grows by an owner (or a reader) per ticket as
 * the flat `Adapters` type shrinks, and replaces it when that type is empty (#3975).
 */
export type Owners = Readonly<ReturnType<typeof buildOwners>>;
