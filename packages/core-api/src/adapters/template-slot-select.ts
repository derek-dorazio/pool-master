/**
 * A slot definition as a contest setup lists it (#2010): the sport catalog's select and mapping, for
 * its own read of the definitions a root admin picks and for the contests owner's setup reads, which
 * join it (#3995). Create contest and the event pages read setups with their slots on requests with
 * no database call to spare, and a setup's slots are read with every setup.
 */
import type { ContestTemplateSlot, MatchFormat, SlotKind } from '@poolmaster/shared/domain';
import { SLOT_PLACE_SELECT, slotPlaceOf, type SlotPlaceRow } from './slot-place-select';

/** A slot definition as a template lists it (#2010), with where it sits in play (#2153). */
export const TEMPLATE_SLOT_DEFINITION_SELECT = {
  id: true,
  key: true,
  name: true,
  slotKind: true,
  weekNumber: true,
  matchFormat: true,
  ...SLOT_PLACE_SELECT,
} as const;

/** A slot definition row selected with `TEMPLATE_SLOT_DEFINITION_SELECT`. */
export interface TemplateSlotDefinitionRow extends SlotPlaceRow {
  id: string;
  key: string;
  name: string | null;
  slotKind: SlotKind;
  weekNumber: number | null;
  matchFormat: MatchFormat;
}

/** A slot definition row as a setup lists it. */
export function mapTemplateSlot(row: TemplateSlotDefinitionRow): ContestTemplateSlot {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    slotKind: row.slotKind,
    weekNumber: row.weekNumber,
    ...slotPlaceOf(row),
    matchFormat: row.matchFormat,
  };
}
