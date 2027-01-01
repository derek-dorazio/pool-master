/**
 * The slot kind definitions for tests (#4424), read from the reader the app builds, so no test
 * writes a definition by hand.
 */
import type { SlotKind, SlotKindDefinition } from '@poolmaster/shared/domain';
import { slotKindDefinitions } from '../../packages/core-api/src/composition/definitions';

export { slotKindDefinitions };

/** The definition of a slot kind. */
export function kindDefinitionOf(kind: SlotKind): SlotKindDefinition {
  return slotKindDefinitions.definitionOf(kind);
}
