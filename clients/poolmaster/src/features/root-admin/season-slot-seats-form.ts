import { formText } from '@/features/shared/ui/form-text';
import type { SeasonSlotBracketSeatsDto, SeasonSlotSeatDto, SeasonSlotSeatGroupDto } from '@/lib/api';

/** The seats form: each seat's id to the team chosen for it, blank for empty. */
export type SeatValues = Record<string, string>;

/** A seat as the form shows it: its seed group's name as the API gives it and its seed, "West 7". */
export function seatLabel(seat: SeasonSlotSeatDto, group: SeasonSlotSeatGroupDto | undefined): string {
  // A play-in seat with no seed line (a First Four seat) is named by its game and side.
  if (seat.seed === null) return `Game ${String(seat.matchNumber ?? '')} · side ${String(seat.startingSideNumber ?? '')}`;
  return group === undefined ? `Seed ${String(seat.seed)}` : `${group.shownName} ${String(seat.seed)}`;
}

/** The region names form: each seed group named per Season, by id, to its name this Season, blank while unset. */
export type GroupNameValues = Record<string, string>;

/** The groups a root admin names each Season (a March Madness region), in bracket order. */
export function namedGroupsOf(seats: SeasonSlotBracketSeatsDto): SeasonSlotSeatGroupDto[] {
  return seats.groups.filter((group) => group.namedPerSeason);
}

/** The names form's values as they stand. */
export function groupNameValuesOf(seats: SeasonSlotBracketSeatsDto): GroupNameValues {
  return Object.fromEntries(namedGroupsOf(seats).map((group) => [group.id, group.seasonName ?? '']));
}

/** The names a Save sends: only those that changed, trimmed, blank as cleared. */
export function groupNameChanges(values: GroupNameValues, current: GroupNameValues): { seedGroupId: string; name: string | null }[] {
  return Object.entries(values).flatMap(([seedGroupId, name]) => (
    formText().parse(name) === (current[seedGroupId] ?? '') ? [] : [{ seedGroupId, name: formText().parse(name) === '' ? null : formText().parse(name) }]
  ));
}

/** The form's values as the seats stand: each seat's team, blank while empty. */
export function seatValuesOf(seats: SeasonSlotBracketSeatsDto): SeatValues {
  return Object.fromEntries(seats.seats.map((seat) => [seat.id, seat.participantId ?? '']));
}

/** The groups form: each seat whose group the Season sets (a World Cup third's), by id, to its group, blank while unset. */
export type SeatGroupValues = Record<string, string>;

/** The groups form's values as the seats stand. */
export function seatGroupValuesOf(seats: SeasonSlotBracketSeatsDto): SeatGroupValues {
  return Object.fromEntries(seats.seats.filter((seat) => seat.groupSetPerSeason).map((seat) => [seat.id, seat.seedGroupId ?? '']));
}

/**
 * The seats a Save sends: only those whose team, or group where the Season sets it, changed, blank
 * as empty. A seat whose group the Season sets sends its group with its team.
 */
export function seatChanges(
  values: SeatValues,
  current: SeatValues,
  groups: SeatGroupValues,
  currentGroups: SeatGroupValues,
): { seatId: string; participantId: string | null; seedGroupId?: string | null }[] {
  return Object.entries(values).flatMap(([seatId, participantId]) => {
    const teamChanged = participantId !== current[seatId];
    if (!Object.hasOwn(groups, seatId)) return teamChanged ? [{ seatId, participantId: participantId === '' ? null : participantId }] : [];
    const group = groups[seatId];
    if (!teamChanged && group === currentGroups[seatId]) return [];
    return [{ seatId, participantId: participantId === '' ? null : participantId, seedGroupId: group === '' ? null : group }];
  });
}

/** How many of a slot's seats hold a team, as the slot dialog's Seeds fact says it: "12 of 16 set". */
export function seatsFilledText(seats: SeasonSlotBracketSeatsDto): string {
  return `${String(seats.seats.filter((seat) => seat.participantId !== null).length)} of ${String(seats.seats.length)} set`;
}
