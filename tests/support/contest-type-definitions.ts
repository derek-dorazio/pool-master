/**
 * Contest type definitions for tests (#4419): the reader the app's composition root builds, so no
 * test writes a definition by hand (`packages/shared/domain/static-data/README.md`).
 */
import type { ContestType, ContestTypeDefinition } from '@poolmaster/shared/domain';
import { contestTypeDefinitions } from '../../packages/core-api/src/composition/definitions';

export { contestTypeDefinitions };

/** What a contest type is, from the app's reader. */
export function typeDefinitionOf(contestType: ContestType): ContestTypeDefinition {
  return contestTypeDefinitions.definitionOf(contestType);
}

/** A hand-built contest, template or setup with its type's definition attached, as its adapter attaches it. */
export function withTypeDefinition<Holder extends { contestType: ContestType }>(holder: Holder): Holder & { typeDefinition: ContestTypeDefinition } {
  return { ...holder, typeDefinition: typeDefinitionOf(holder.contestType) };
}
