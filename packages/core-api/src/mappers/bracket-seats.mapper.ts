/** Bracket seats mapper (#2182): a slot's Season seats and their seed groups to their DTO. */
import type { SlotBracketSeatsDto } from '@poolmaster/shared/dto';
import type { SlotSeats } from '../modules/events/bracket-seat-service';

export function toSlotBracketSeatsDto(slot: SlotSeats): SlotBracketSeatsDto {
  return {
    seasonSlotId: slot.seasonSlotId,
    editable: slot.editable,
    groups: slot.groups.map((group) => ({ id: group.id, name: group.name, choices: [...group.choices] })),
    seats: slot.seats.map((seat) => ({
      id: seat.id,
      seedGroupId: seat.seedGroupId,
      seed: seat.seed,
      matchNumber: seat.matchNumber,
      filled: seat.filled,
      sportEventParticipantId: seat.sportEventParticipantId,
    })),
  };
}
