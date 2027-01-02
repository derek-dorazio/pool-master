/**
 * Where each set of definitions gets its one reader (#4418;
 * `rules/domain-model-conventions-rules.md` §17 *A fixed set of facts is a definition, read
 * through a port*). The only file that imports a `static-data/` list's value: it hands each list
 * to the static adapter, and `owners.ts` and `services.ts` hand the reader on to the adapters and
 * services that ask it. A new set is one line here.
 *
 * Test builders read the same readers from here, so no test writes a definition by hand.
 */
import { ApiErrorCodeOrder, BackgroundJobTypeOrder, JobScheduleOrder, ContestTypeOrder, EmailTemplateKeyOrder, LeaguePaymentKindOrder, LeaguePlanOrder, PlanFeatureOrder, PricingProfileOrder, ProviderSyncFindingActionOrder, ProviderSyncFindingKindOrder, ScoringFamilyOrder, SlotKindOrder, SyncWriteDispositionOrder } from '@poolmaster/contract';
import type {
  ApiErrorDefinitionReader,
  BackgroundJobTypeDefinitionReader,
  JobScheduleDefinitionReader,
  ContestTypeDefinitionReader,
  EmailTemplateDefinitionReader,
  LeaguePaymentKindDefinitionReader,
  LeaguePlanDefinitionReader,
  PlanFeatureDefinitionReader,
  PricingProfileDefinitionReader,
  ProviderSyncFindingActionDefinitionReader,
  ProviderSyncFindingKindDefinitionReader,
  ScoringFamilyDefinitionReader,
  SlotKindDefinitionReader,
  SyncWriteDispositionDefinitionReader,
} from '@poolmaster/shared/db';
import { BACKGROUND_JOB_TYPE_DEFINITIONS } from '@poolmaster/shared/domain/static-data/background-job-type-definition';
import { JOB_SCHEDULE_DEFINITIONS } from '@poolmaster/shared/domain/static-data/job-schedule-definition';
import { API_ERROR_DEFINITIONS } from '@poolmaster/shared/domain/static-data/api-error-definition';
import { CONTEST_TYPE_DEFINITIONS } from '@poolmaster/shared/domain/static-data/contest-type-definition';
import { EMAIL_TEMPLATE_DEFINITIONS } from '@poolmaster/shared/domain/static-data/email-template-definition';
import { PROVIDER_SYNC_FINDING_ACTION_DEFINITIONS } from '@poolmaster/shared/domain/static-data/provider-sync-finding-action-definition';
import { PROVIDER_SYNC_FINDING_KIND_DEFINITIONS } from '@poolmaster/shared/domain/static-data/provider-sync-finding-kind-definition';
import { SCORING_FAMILY_DEFINITIONS } from '@poolmaster/shared/domain/static-data/scoring-family-definition';
import { SLOT_KIND_DEFINITIONS } from '@poolmaster/shared/domain/static-data/slot-kind-definition';
import { SYNC_WRITE_DISPOSITION_DEFINITIONS } from '@poolmaster/shared/domain/static-data/sync-write-disposition-definition';
import { LEAGUE_PAYMENT_KIND_DEFINITIONS } from '@poolmaster/shared/domain/static-data/league-payment-kind-definition';
import { LEAGUE_PLAN_DEFINITIONS } from '@poolmaster/shared/domain/static-data/league-plan-definition';
import { PLAN_FEATURE_DEFINITIONS } from '@poolmaster/shared/domain/static-data/plan-feature-definition';
import { PRICING_PROFILE_DEFINITIONS } from '@poolmaster/shared/domain/static-data/pricing-profile-definition';
import { staticDefinitionReader } from '../adapters/static-definition-reader';

/** What each contest type is (#4419). */
export const contestTypeDefinitions: ContestTypeDefinitionReader = staticDefinitionReader(CONTEST_TYPE_DEFINITIONS, ContestTypeOrder);

/** What each background job type is (#4422). */
export const backgroundJobTypeDefinitions: BackgroundJobTypeDefinitionReader = staticDefinitionReader(BACKGROUND_JOB_TYPE_DEFINITIONS, BackgroundJobTypeOrder);

/** What each job schedule is (#4529): the job types it queues. */
export const jobScheduleDefinitions: JobScheduleDefinitionReader = staticDefinitionReader(JOB_SCHEDULE_DEFINITIONS, JobScheduleOrder);

/** What each scoring family is (#4420). */
export const scoringFamilyDefinitions: ScoringFamilyDefinitionReader = staticDefinitionReader(SCORING_FAMILY_DEFINITIONS, ScoringFamilyOrder);

/** What each sync finding kind is (#4423). */
export const syncFindingKindDefinitions: ProviderSyncFindingKindDefinitionReader = staticDefinitionReader(PROVIDER_SYNC_FINDING_KIND_DEFINITIONS, ProviderSyncFindingKindOrder);

/** What each action on a sync finding is (#4423). */
export const syncFindingActionDefinitions: ProviderSyncFindingActionDefinitionReader = staticDefinitionReader(PROVIDER_SYNC_FINDING_ACTION_DEFINITIONS, ProviderSyncFindingActionOrder);

/** What each kind of competition slot is (#4424). */
export const slotKindDefinitions: SlotKindDefinitionReader = staticDefinitionReader(SLOT_KIND_DEFINITIONS, SlotKindOrder);

/** What each disposition of a sync's change row is (#4494): whether it counts as a failed row. */
export const syncWriteDispositionDefinitions: SyncWriteDispositionDefinitionReader = staticDefinitionReader(SYNC_WRITE_DISPOSITION_DEFINITIONS, SyncWriteDispositionOrder);

/** What each plan feature is (#4421). */
export const planFeatureDefinitions: PlanFeatureDefinitionReader = staticDefinitionReader(PLAN_FEATURE_DEFINITIONS, PlanFeatureOrder);

/** What each league plan is (#4421). */
export const leaguePlanDefinitions: LeaguePlanDefinitionReader = staticDefinitionReader(LEAGUE_PLAN_DEFINITIONS, LeaguePlanOrder);

/** What each kind of league payment line is (#4421). */
export const leaguePaymentKindDefinitions: LeaguePaymentKindDefinitionReader = staticDefinitionReader(LEAGUE_PAYMENT_KIND_DEFINITIONS, LeaguePaymentKindOrder);

/** What each error code is (#4434): the error handler's and the sync jobs' one source of a code's kind and whether it is tried again. */
export const apiErrorDefinitions: ApiErrorDefinitionReader = staticDefinitionReader(API_ERROR_DEFINITIONS, ApiErrorCodeOrder);

/** What each system email is (#4441). */
export const emailTemplateDefinitions: EmailTemplateDefinitionReader = staticDefinitionReader(EMAIL_TEMPLATE_DEFINITIONS, EmailTemplateKeyOrder);

/** What each pricing profile is (#4427). */
export const pricingProfileDefinitions: PricingProfileDefinitionReader = staticDefinitionReader(PRICING_PROFILE_DEFINITIONS, PricingProfileOrder);
