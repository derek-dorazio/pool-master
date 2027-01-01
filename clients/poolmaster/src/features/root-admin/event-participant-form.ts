import { formText } from '@/features/shared/ui';
import { z } from 'zod';
import type { SportEventTierDto } from '@/lib/api';
import {
  EVENT_FIELD_NUMERIC_VALIDATORS,
  type EventFieldEntry,
  type EventFieldNumericKey,
  type EventFieldPatch,
} from './event-field-patch';

const NUMERIC_MESSAGES: Record<EventFieldNumericKey, string> = {
  ranking: 'Rank is a whole number from 1, or blank',
  seedNumber: 'Seed is a whole number from 1, or blank',
};

function numeric(key: EventFieldNumericKey) {
  return formText().refine((raw) => raw === '' || EVENT_FIELD_NUMERIC_VALIDATORS[key](raw), NUMERIC_MESSAGES[key]);
}

/** The field participant dialog's Edit form: every value as typed, blank for none. */
export const participantSchema = z.object({
  /** The tier's key; blank while untiered. */
  tierKey: z.string(),
  ranking: numeric('ranking'),
  seedNumber: numeric('seedNumber'),
  /** Why a value is set by hand: the API asks for it on every event (#3870). */
  note: formText(),
});
export type ParticipantValues = z.infer<typeof participantSchema>;

function typed(value: number | null): string {
  return value === null ? '' : String(value);
}

export function participantValuesOf(entry: EventFieldEntry, tiers: readonly SportEventTierDto[]): ParticipantValues {
  const tierId = entry.valuation?.sportEventTierId ?? null;
  const tier = tierId === null ? undefined : tiers.find((candidate) => candidate.id === tierId);
  return {
    tierKey: tier?.tierKey ?? '',
    ranking: typed(entry.ranking),
    seedNumber: typed(entry.seedNumber),
    note: '',
  };
}

/** What the dialog may correct: tier until release; rank and seed only where no feed sets them. */
export type ParticipantEditable = { tier: boolean; orderValues: boolean };

/** The Edit button's words: what the form corrects, so the view says it before the form opens. */
export function participantEditLabel(editable: ParticipantEditable): string {
  if (editable.tier && editable.orderValues) return 'Change tier, correct seed and rank';
  if (editable.tier) return 'Change tier';
  return 'Correct seed and rank';
}

/**
 * The one patch a Save sends, or null when nothing changed: each value only when it changed
 * (blank clears), and the move into another tier, which the server places last in it, all in
 * one write. A tier can't be cleared here: blank means the participant stays untiered.
 */
export function participantCorrection(
  values: ParticipantValues,
  current: ParticipantValues,
  entry: EventFieldEntry,
  editable: ParticipantEditable,
): EventFieldPatch | null {
  const keys: readonly EventFieldNumericKey[] = editable.orderValues ? ['ranking', 'seedNumber'] : [];
  const changes: Partial<Record<EventFieldNumericKey, number | null>> = {};
  for (const key of keys) {
    if (values[key] !== current[key]) {
      changes[key] = values[key] === '' ? null : Number(values[key]);
    }
  }
  const tierKey = editable.tier && values.tierKey !== '' && values.tierKey !== current.tierKey ? values.tierKey : undefined;
  if (Object.keys(changes).length === 0 && tierKey === undefined) return null;
  return { sportEventParticipantId: entry.id, ...changes, ...(tierKey !== undefined && { tierKey }) };
}
