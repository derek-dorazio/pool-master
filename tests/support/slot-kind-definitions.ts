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

/** A slot's kind with its definition, as the adapters attach it (#4515): what a slot built by hand states of its kind. */
export function ofKind<Kind extends SlotKind>(slotKind: Kind): { slotKind: Kind; kindDefinition: SlotKindDefinition } {
  return { slotKind, kindDefinition: kindDefinitionOf(slotKind) };
}
