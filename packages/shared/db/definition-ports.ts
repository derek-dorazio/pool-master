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

import type {
  ApiErrorDefinition,
  BackgroundJobType,
  BackgroundJobTypeDefinition,
  ContestType,
  ContestTypeDefinition,
  EmailTemplateDefinition,
  EmailTemplateKey,
  JobSchedule,
  JobScheduleDefinition,
  LeaguePaymentKind,
  LeaguePaymentKindDefinition,
  LeaguePlan,
  LeaguePlanDefinition,
  ListedProviderSyncFindingActionDefinition,
  PlanFeature,
  PlanFeatureDefinition,
  PricingProfile,
  PricingProfileDefinition,
  ProviderSyncFindingAction,
  ProviderSyncFindingKind,
  ProviderSyncFindingKindDefinition,
  ScoringFamily,
  ScoringFamilyDefinition,
  SlotKind,
  SlotKindDefinition,
  SyncWriteDisposition,
  SyncWriteDispositionDefinition,
} from '../domain';
import type { ApiErrorCode } from '@poolmaster/contract';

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
 * What each background job type is (#4422): its Activity kind, whether its tries are provider sync
 * runs, and what its failure for good means. Facts of the type, fixed between deployments; one that
 * can change while the app runs, or belongs to one job, is a table column, not an entry here. The
 * job runner, the job repository, Activity and the job retention ask it, as a job holds its type's
 * code alone.
 * Don't use for: a job's own state (`BackgroundJobRepository`), a retry wait or a lease
 * (`SystemConfig`), or a type's payload, scope or handler, which are code in their own registries.
 */
export type BackgroundJobTypeDefinitionReader = DefinitionReader<BackgroundJobType, BackgroundJobTypeDefinition>;

/**
 * What each job schedule is (#4529): the job types the sync tick, a timed sweep or the final box
 * score wait queues on its runs, its chain's jobs included. The job queue asks it when it makes a schedule's door, which
 * builds requests of those types only.
 * Don't use for: how often a schedule runs (`SystemConfig`), or which schedules run a failed job of
 * a type again, which is that type's own fact (`BackgroundJobTypeDefinition.schedules`).
 */
export type JobScheduleDefinitionReader = DefinitionReader<JobSchedule, JobScheduleDefinition>;

/**
 * What each scoring family is (#4420): whether its feed states places, and which results it
 * stores. An event holds its family's code, so a service that needs one of these facts about an
 * event asks it here: the place, golf round and race result entries, and the live standings email.
 * Don't use for: what a family does, which is the module that scores it (`scoringFamilyForEvent`)
 * and the slot completion rule (`isSlotPlayComplete`); or a sport league's own settings.
 */
export type ScoringFamilyDefinitionReader = DefinitionReader<ScoringFamily, ScoringFamilyDefinition>;

/**
 * What each sync finding kind is (#4423): the actions it offers, the rows of ours it names, and
 * the groups of kinds it is one of. The findings adapter asks it to attach `kindDefinition` to a
 * finding; a service asks it for a raise, which holds only the kind, and for the kinds of a group.
 * Don't use for: a finding in hand (`finding.kindDefinition`), the actions one finding offers now
 * (`AdminOverrideOffers.findingOffersOf`), or what an action does
 * (`ProviderSyncFindingActionDefinitionReader`).
 */
export type ProviderSyncFindingKindDefinitionReader = DefinitionReader<ProviderSyncFindingKind, ProviderSyncFindingKindDefinition>;

/**
 * What each action on a sync finding is (#4423): what it changes, whether a row's overrides take
 * it together, and the finding status it sets. The override offers and actions ask it, and the
 * findings service for the status an action moves a finding to.
 * Don't use for: which actions a kind has (`ProviderSyncFindingKindDefinition.actions`), or which
 * a finding or an override offers now (`AdminOverrideOffers`).
 */
export type ProviderSyncFindingActionDefinitionReader = DefinitionReader<ProviderSyncFindingAction, ListedProviderSyncFindingActionDefinition>;

/**
 * What each kind of competition slot is (#4424, #4515): whether a bracket chains it, who plays its
 * match, whether it plays knockout rounds and whether it takes a weekly poll. The event, match,
 * Season and bracket seat adapters ask it to attach `kindDefinition` to a slot they answer; a
 * service asks it when it holds only a slot's kind.
 * Don't use for: a league's own slot (`SlotDefinitionReader`), or a Season slot's status.
 */
export type SlotKindDefinitionReader = DefinitionReader<SlotKind, SlotKindDefinition>;

/**
 * What each disposition of a sync's change row is (#4494): whether the row counts as one the sync
 * failed to do. The sync run ledger asks it to count a run's failed rows.
 * Don't use for: why a row failed, which the row itself says (`SyncRowFailureReason`).
 */
export type SyncWriteDispositionDefinitionReader = DefinitionReader<SyncWriteDisposition, SyncWriteDispositionDefinition>;

/**
 * What each plan feature is (#4421): its group and the league switch that takes it away. The plan
 * entitlements service asks it.
 * Don't use for: the plan a feature starts at, which is a setting (PLAN_CONFIG).
 */
export type PlanFeatureDefinitionReader = DefinitionReader<PlanFeature, PlanFeatureDefinition>;

/**
 * What each league plan is (#4421): whether it is offered yet and the signup gift. The plan
 * entitlements service asks it.
 * Don't use for: a plan's caps, features or prices, which are settings.
 */
export type LeaguePlanDefinitionReader = DefinitionReader<LeaguePlan, LeaguePlanDefinition>;

/**
 * What each kind of league payment line is (#4421): whether its payer paid it. The payment history
 * service asks it.
 * Don't use for: a league's or a person's payment lines (`LeaguePaymentRepository`).
 */
export type LeaguePaymentKindDefinitionReader = DefinitionReader<LeaguePaymentKind, LeaguePaymentKindDefinition>;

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

/**
 * What each system email is (#4441): its category, plan feature, settings switch, how long it may
 * wait and be kept, whom it is about, and the facts one email has of its own (`comingUpDays` on
 * EVENT_COMING_UP). The email service, the sender and the Notifications page ask it about any
 * email; each notice's service and sweep ask it about their own, and the password reset and email
 * change services for how long their link works.
 * Don't use for: whether an email is switched on, or any hour a root admin sets (EMAIL_CONFIG), or
 * how an email is drawn (`renderSystemEmailTemplate`).
 */
export type EmailTemplateDefinitionReader = DefinitionReader<EmailTemplateKey, EmailTemplateDefinition>;
