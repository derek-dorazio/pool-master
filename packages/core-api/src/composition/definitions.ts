/**
 * Where each set of definitions gets its one reader (#4418;
 * `rules/domain-model-conventions-rules.md` §17 *A fixed set of facts is a definition, read
 * through a port*). The only file that imports a `static-data/` list's value: it hands each list
 * to the static adapter, and `owners.ts` and `services.ts` hand the reader on to the adapters and
 * services that ask it. A new set is one line here.
 *
 * Test builders read the same readers from here, so no test writes a definition by hand.
 */
import { ApiErrorCodeOrder, ContestTypeOrder, PricingProfileOrder } from '@poolmaster/contract';
import type { ApiErrorDefinitionReader, ContestTypeDefinitionReader, PricingProfileDefinitionReader } from '@poolmaster/shared/db';
import { API_ERROR_DEFINITIONS } from '@poolmaster/shared/domain/static-data/api-error-definition';
import { CONTEST_TYPE_DEFINITIONS } from '@poolmaster/shared/domain/static-data/contest-type-definition';
import { PRICING_PROFILE_DEFINITIONS } from '@poolmaster/shared/domain/static-data/pricing-profile-definition';
import { staticDefinitionReader } from '../adapters/static-definition-reader';

/** What each contest type is (#4419). */
export const contestTypeDefinitions: ContestTypeDefinitionReader = staticDefinitionReader(CONTEST_TYPE_DEFINITIONS, ContestTypeOrder);

/** What each error code is (#4434): the error handler's and the sync jobs' one source of a code's kind and whether it is tried again. */
export const apiErrorDefinitions: ApiErrorDefinitionReader = staticDefinitionReader(API_ERROR_DEFINITIONS, ApiErrorCodeOrder);

/** What each pricing profile is (#4427). */
export const pricingProfileDefinitions: PricingProfileDefinitionReader = staticDefinitionReader(PRICING_PROFILE_DEFINITIONS, PricingProfileOrder);
