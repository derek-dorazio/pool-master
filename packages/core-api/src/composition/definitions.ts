/**
 * Where each set of definitions gets its one reader (#4418;
 * `rules/domain-model-conventions-rules.md` §17 *A fixed set of facts is a definition, read
 * through a port*). The only file that imports a `static-data/` list's value: it hands each list
 * to the static adapter, and `owners.ts` and `services.ts` hand the reader on to the adapters and
 * services that ask it. A new set is one line here.
 *
 * Test builders read the same readers from here, so no test writes a definition by hand.
 */
import { BackgroundJobTypeOrder, ContestTypeOrder } from '@poolmaster/contract';
import type { BackgroundJobTypeDefinitionReader, ContestTypeDefinitionReader } from '@poolmaster/shared/db';
import { BACKGROUND_JOB_TYPE_DEFINITIONS } from '@poolmaster/shared/domain/static-data/background-job-type-definition';
import { CONTEST_TYPE_DEFINITIONS } from '@poolmaster/shared/domain/static-data/contest-type-definition';
import { staticDefinitionReader } from '../adapters/static-definition-reader';

/** What each contest type is (#4419). */
export const contestTypeDefinitions: ContestTypeDefinitionReader = staticDefinitionReader(CONTEST_TYPE_DEFINITIONS, ContestTypeOrder);

/** What each background job type is (#4422). */
export const backgroundJobTypeDefinitions: BackgroundJobTypeDefinitionReader = staticDefinitionReader(BACKGROUND_JOB_TYPE_DEFINITIONS, BackgroundJobTypeOrder);
