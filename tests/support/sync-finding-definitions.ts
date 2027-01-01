/**
 * Sync finding kind and action definitions for tests (#4423): the readers the app's composition
 * root builds, so no test writes a definition by hand
 * (`packages/shared/domain/static-data/README.md`).
 */
import type { ProviderSyncFinding } from '@poolmaster/shared/domain';
import { syncFindingActionDefinitions, syncFindingKindDefinitions } from '../../packages/core-api/src/composition/definitions';

export { syncFindingActionDefinitions, syncFindingKindDefinitions };

/** A finding built by a test, with its kind's definition on it as the adapter attaches it. */
export function withKindDefinition<Finding extends Pick<ProviderSyncFinding, 'kind'>>(finding: Finding): Finding & Pick<ProviderSyncFinding, 'kindDefinition'> {
  return { ...finding, kindDefinition: syncFindingKindDefinitions.definitionOf(finding.kind) };
}
