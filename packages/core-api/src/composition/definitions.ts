/**
 * Where each set of definitions gets its one reader (#4418;
 * `rules/domain-model-conventions-rules.md` §17 *A fixed set of facts is a definition, read
 * through a port*). The only file that imports a `static-data/` list's value: it hands each list
 * to the static adapter, and `owners.ts` and `services.ts` hand the reader on to the adapters and
 * services that ask it. A new set is one line here.
 *
 * Test builders read the same readers from here, so no test writes a definition by hand.
 */
import { BackgroundJobTypeOrder, ContestTypeOrder, ProviderSyncFindingActionOrder, ProviderSyncFindingKindOrder, ScoringFamilyOrder } from '@poolmaster/contract';
import type { BackgroundJobTypeDefinitionReader, ContestTypeDefinitionReader, ProviderSyncFindingActionDefinitionReader, ProviderSyncFindingKindDefinitionReader, ScoringFamilyDefinitionReader } from '@poolmaster/shared/db';
import { BACKGROUND_JOB_TYPE_DEFINITIONS } from '@poolmaster/shared/domain/static-data/background-job-type-definition';
import { CONTEST_TYPE_DEFINITIONS } from '@poolmaster/shared/domain/static-data/contest-type-definition';
import { PROVIDER_SYNC_FINDING_ACTION_DEFINITIONS } from '@poolmaster/shared/domain/static-data/provider-sync-finding-action-definition';
import { PROVIDER_SYNC_FINDING_KIND_DEFINITIONS } from '@poolmaster/shared/domain/static-data/provider-sync-finding-kind-definition';
import { SCORING_FAMILY_DEFINITIONS } from '@poolmaster/shared/domain/static-data/scoring-family-definition';
import { staticDefinitionReader } from '../adapters/static-definition-reader';

/** What each contest type is (#4419). */
export const contestTypeDefinitions: ContestTypeDefinitionReader = staticDefinitionReader(CONTEST_TYPE_DEFINITIONS, ContestTypeOrder);

/** What each background job type is (#4422). */
export const backgroundJobTypeDefinitions: BackgroundJobTypeDefinitionReader = staticDefinitionReader(BACKGROUND_JOB_TYPE_DEFINITIONS, BackgroundJobTypeOrder);

/** What each scoring family is (#4420). */
export const scoringFamilyDefinitions: ScoringFamilyDefinitionReader = staticDefinitionReader(SCORING_FAMILY_DEFINITIONS, ScoringFamilyOrder);

/** What each sync finding kind is (#4423). */
export const syncFindingKindDefinitions: ProviderSyncFindingKindDefinitionReader = staticDefinitionReader(PROVIDER_SYNC_FINDING_KIND_DEFINITIONS, ProviderSyncFindingKindOrder);

/** What each action on a sync finding is (#4423). */
export const syncFindingActionDefinitions: ProviderSyncFindingActionDefinitionReader = staticDefinitionReader(PROVIDER_SYNC_FINDING_ACTION_DEFINITIONS, ProviderSyncFindingActionOrder);
