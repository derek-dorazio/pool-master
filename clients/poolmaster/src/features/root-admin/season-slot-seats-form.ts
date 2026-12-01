import type { SeasonSlotBracketSeatsDto, SeasonSlotSeatDto, SeasonSlotSeatGroupDto } from '@/lib/api';

/** The seats form: each seat's id to the team chosen for it, blank for empty. */
export type SeatValues = Record<string, string>;

/** A seat as the form shows it: its seed group's name and its seed, "West 7". */
export function seatLabel(seat: SeasonSlotSeatDto, group: SeasonSlotSeatGroupDto | undefined): string {
  return group === undefined ? `Seed ${String(seat.seed)}` : `${group.name} ${String(seat.seed)}`;
}

/** The form's values as the seats stand: each seat's team, blank while empty. */
export function seatValuesOf(seats: SeasonSlotBracketSeatsDto): SeatValues {
  return Object.fromEntries(seats.seats.map((seat) => [seat.id, seat.participantId ?? '']));
}

/** The seats a Save sends: only those whose choice changed, blank as empty. */
export function seatChanges(values: SeatValues, current: SeatValues): { seatId: string; participantId: string | null }[] {
  return Object.entries(values).flatMap(([seatId, participantId]) => (
    participantId === current[seatId] ? [] : [{ seatId, participantId: participantId === '' ? null : participantId }]
  ));
}

/** How many of a slot's seats hold a team, as the slot dialog's Seeds fact says it: "12 of 16 set". */
export function seatsFilledText(seats: SeasonSlotBracketSeatsDto): string {
  return `${String(seats.seats.filter((seat) => seat.participantId !== null).length)} of ${String(seats.seats.length)} set`;
}
