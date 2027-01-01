/**
 * Where each set of definitions gets its one reader (#4418;
 * `rules/domain-model-conventions-rules.md` §17 *A fixed set of facts is a definition, read
 * through a port*). The only file that imports a `static-data/` list's value: it hands each list
 * to the static adapter, and `owners.ts` and `services.ts` hand the reader on to the adapters and
 * services that ask it. A new set is one line here.
 *
 * Test builders read the same readers from here, so no test writes a definition by hand.
 */
import { ApiErrorCodeOrder, ContestTypeOrder, LeaguePaymentKindOrder, LeaguePlanOrder, PlanFeatureOrder, SlotKindOrder } from '@poolmaster/contract';
import type {
  ApiErrorDefinitionReader,
  ContestTypeDefinitionReader,
  LeaguePaymentKindDefinitionReader,
  LeaguePlanDefinitionReader,
  PlanFeatureDefinitionReader,
  SlotKindDefinitionReader,
} from '@poolmaster/shared/db';
import { API_ERROR_DEFINITIONS } from '@poolmaster/shared/domain/static-data/api-error-definition';
import { CONTEST_TYPE_DEFINITIONS } from '@poolmaster/shared/domain/static-data/contest-type-definition';
import { SLOT_KIND_DEFINITIONS } from '@poolmaster/shared/domain/static-data/slot-kind-definition';
import { LEAGUE_PAYMENT_KIND_DEFINITIONS } from '@poolmaster/shared/domain/static-data/league-payment-kind-definition';
import { LEAGUE_PLAN_DEFINITIONS } from '@poolmaster/shared/domain/static-data/league-plan-definition';
import { PLAN_FEATURE_DEFINITIONS } from '@poolmaster/shared/domain/static-data/plan-feature-definition';
import { staticDefinitionReader } from '../adapters/static-definition-reader';

/** What each contest type is (#4419). */
export const contestTypeDefinitions: ContestTypeDefinitionReader = staticDefinitionReader(CONTEST_TYPE_DEFINITIONS, ContestTypeOrder);

/** What each error code is (#4434): the error handler's and the sync jobs' one source of a code's kind and whether it is tried again. */
export const apiErrorDefinitions: ApiErrorDefinitionReader = staticDefinitionReader(API_ERROR_DEFINITIONS, ApiErrorCodeOrder);

/** What each kind of competition slot is (#4424). */
export const slotKindDefinitions: SlotKindDefinitionReader = staticDefinitionReader(SLOT_KIND_DEFINITIONS, SlotKindOrder);

/** What each plan feature is (#4421). */
export const planFeatureDefinitions: PlanFeatureDefinitionReader = staticDefinitionReader(PLAN_FEATURE_DEFINITIONS, PlanFeatureOrder);

/** What each league plan is (#4421). */
export const leaguePlanDefinitions: LeaguePlanDefinitionReader = staticDefinitionReader(LEAGUE_PLAN_DEFINITIONS, LeaguePlanOrder);

/** What each kind of league payment line is (#4421). */
export const leaguePaymentKindDefinitions: LeaguePaymentKindDefinitionReader = staticDefinitionReader(LEAGUE_PAYMENT_KIND_DEFINITIONS, LeaguePaymentKindOrder);
