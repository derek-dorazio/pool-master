/** A Season competition's slot as the seats read names it, for a test that builds the seats in memory. */
import { SlotPairing, type SlotKind } from '@poolmaster/shared/domain';
import type { SeasonCompetitionSlot } from '@poolmaster/shared/db';
import { kindDefinitionOf } from './slot-kind-definitions';

export function competitionSlot(slotId: string, kind: SlotKind, over: Partial<SeasonCompetitionSlot> = {}): SeasonCompetitionSlot {
  return { slotId, kindDefinition: kindDefinitionOf(kind), pairing: SlotPairing.FIXED, name: slotId, weekNumber: null, ...over };
}
