import { SlotWindowStatus } from '@poolmaster/shared/domain';
import { z } from 'zod';
import type { SetSeasonSlotWindowRequest, SportLeagueSeasonSlotDto } from '@/lib/api';
import { dateTimeLocalValueToIso, toDateTimeLocalValue } from '@/features/shared/ui';

/**
 * A Season slot's date window as its dialog's Edit form holds it (#2149): from and to as typed in the
 * viewer's time zone, and whether it is the published dates. Whether it ends after it starts is the
 * API's to say (422 SEASON_SLOT_WINDOW_INVALID).
 */
export const slotWindowSchema = z.object({
  startsAt: z.string().min(1, 'A start is required'),
  endsAt: z.string().min(1, 'An end is required'),
  status: z.enum(SlotWindowStatus),
});
export type SlotWindowValues = z.infer<typeof slotWindowSchema>;

/** The form's starting values: the slot's window, or blanks and Confirmed for a slot with none yet. */
export function slotWindowValuesOf(slot: SportLeagueSeasonSlotDto, timeZone: string): SlotWindowValues {
  return {
    startsAt: toDateTimeLocalValue(slot.window?.startsAt ?? null, timeZone),
    endsAt: toDateTimeLocalValue(slot.window?.endsAt ?? null, timeZone),
    status: slot.window?.status ?? SlotWindowStatus.CONFIRMED,
  };
}

/** The window as the PATCH takes it, the typed wall clock read in the viewer's time zone. */
export function slotWindowRequestBody(values: SlotWindowValues, timeZone: string): SetSeasonSlotWindowRequest {
  return {
    startsAt: dateTimeLocalValueToIso(values.startsAt, timeZone) ?? values.startsAt,
    endsAt: dateTimeLocalValueToIso(values.endsAt, timeZone) ?? values.endsAt,
    status: values.status,
  };
}
