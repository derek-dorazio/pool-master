import type { SlotBracketSeatsDto, SlotSeatDto, SlotSeatGroupDto } from '@/lib/api';

/** The seats form: each seat's id to the field row chosen for it, blank for empty. */
export type SeatValues = Record<string, string>;

/** A seat as the form shows it: its seed group's name and its seed, "West 7". */
export function seatLabel(seat: SlotSeatDto, group: SlotSeatGroupDto | undefined): string {
  return group === undefined ? `Seed ${String(seat.seed)}` : `${group.name} ${String(seat.seed)}`;
}

/** The form's values as the seats stand: each seat's team's field row, blank while empty or its team is not in the field. */
export function seatValuesOf(seats: SlotBracketSeatsDto): SeatValues {
  return Object.fromEntries(seats.seats.map((seat) => [seat.id, seat.sportEventParticipantId ?? '']));
}

/** The seats a Save sends: only those whose choice changed, blank as empty. */
export function seatChanges(values: SeatValues, current: SeatValues): { seatId: string; sportEventParticipantId: string | null }[] {
  return Object.entries(values).flatMap(([seatId, rowId]) => (
    rowId === current[seatId] ? [] : [{ seatId, sportEventParticipantId: rowId === '' ? null : rowId }]
  ));
}

/** How many of a slot's seats hold a team, as the slot dialog's Seeds fact says it: "12 of 16 set". */
export function seatsFilledText(seats: SlotBracketSeatsDto): string {
  return `${String(seats.seats.filter((seat) => seat.filled).length)} of ${String(seats.seats.length)} set`;
}
