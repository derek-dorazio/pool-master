/**
 * The port every definition is read through (#4418; `rules/domain-model-conventions-rules.md`
 * §17 *A fixed set of facts is a definition, read through a port*).
 *
 * A definition says what one member of a fixed, product-defined set is (a contest type, a scoring
 * family, a pricing profile): facts that are the same between deployments and change by PR. It is
 * part of the domain model, so it is read through a port like any table. Today every set loads
 * from the code package `packages/shared/domain/static-data/` through the one static adapter
 * (`staticDefinitionReader`); a set that comes to need a table gets a second adapter of the same
 * port, and no caller changes.
 *
 * - Belongs behind this port: facts about a member of a closed set, fixed between deployments.
 * - Does not: anything that can change while the app runs, or a fact about one row (a league, a
 *   template, a contest). Those have their own repository ports.
 * - To add a set: its definition type in `packages/shared/domain`, its list in `static-data/`, an
 *   alias below, and one line at the composition root. No adapter class, no migration.
 *
 * Who asks it: a service that holds only a code, and an adapter that attaches the definition to
 * the domain object it builds (`contest.typeDefinition`). A pure domain function takes the
 * definition, never this reader.
 */

import type { ApiErrorCode } from '@poolmaster/contract';
import type { ApiErrorDefinition, ContestType, ContestTypeDefinition, PricingProfile, PricingProfileDefinition } from '../domain';

/**
 * The definition of one member, by its code. Where a set's definition is a union discriminated on
 * `code` (each member with facts of its own), it is that member's own type, so its caller reads a
 * field only that member has and the compiler proves it is there. Where every member has the same
 * shape, it is the definition type itself.
 */
export type DefinitionOf<Definition extends { readonly code: string }, Code extends Definition['code']> =
  [Extract<Definition, { readonly code: Code }>] extends [never] ? Definition : Extract<Definition, { readonly code: Code }>;

/**
 * One set's definitions, read only. Two questions and no more: a set is small and fixed, so
 * anything else (the members with some fact) is a filter over `allDefinitions()` by its caller.
 */
export interface DefinitionReader<Code extends string, Definition extends { readonly code: Code }> {
  /**
   * What the member `code` is: its definition, with every fact. For code that holds only the
   * code: a request before the thing exists, or an adapter attaching the definition to what it
   * builds. Every code has one, so it never answers nothing.
   * Returns: the one definition, by reference, narrowed to that member's own type where the
   * set's definition is a union on `code`; no read is made.
   * Don't use for: something that already carries its definition (`contest.typeDefinition`).
   */
  definitionOf<Asked extends Code>(code: Asked): DefinitionOf<Definition, Asked>;
  /**
   * Every member's definition, in the enum's declared order: for a read that returns the set
   * (`listContestTypeDefinitions`) or a filter over it (the types that have some fact).
   * Returns: every definition, by reference, as the definition type (the union, where it is one:
   * code reading it reads only the facts every member has); no read is made.
   * Don't use for: one member (`definitionOf`).
   */
  allDefinitions(): readonly Definition[];
}

/**
 * What each contest type is (#4419): its format, its board and how an entry is made. The contests
 * and contest setup adapters ask it to attach `typeDefinition` to a contest and a template; a
 * service asks it when it holds only a contest type (a cup's contests, the definitions read).
 * Don't use for: a sport league's setups of a type (`ContestSetupRepository`), or a contest's own
 * settings (`ContestConfigurationRepository`).
 */
export type ContestTypeDefinitionReader = DefinitionReader<ContestType, ContestTypeDefinition>;

/**
 * What each pricing profile is (#4427): the budget, what it orders a field by, and its curve.
 * `definitionOf` is the pricing calculation's read of the profile a sport league names, and the
 * check of the order it starts with when a root admin changes the league's profiles;
 * `allDefinitions` is the choices the league's settings offer (`listPricingProfiles`).
 * Don't use for: which profile a league names (`SportLeague.pricingProfile`), or an event's prices
 * and the budget they were worked out from (`EventSetSlotReader`, the slot's `salaryCap`).
 */
export type PricingProfileDefinitionReader = DefinitionReader<PricingProfile, PricingProfileDefinition>;

/**
 * What each error code is (#4434): its meaning, its kind and whether the same thing can be tried
 * again. The API's error handler asks it to turn a thrown code into the answer's kind, HTTP
 * status and message; a sync job asks it whether a provider's refusal is tried again or fails
 * the job for good (`retryable`).
 * Don't use for: refusing (throw `CodedError` with the code; nothing is looked up to throw), the
 * shape of a code's details (`ApiErrorDetailsByCode`), or a code's words on a screen (display
 * strings).
 */
export type ApiErrorDefinitionReader = DefinitionReader<ApiErrorCode, ApiErrorDefinition>;
