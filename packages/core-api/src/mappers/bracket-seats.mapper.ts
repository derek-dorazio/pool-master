/** Bracket seats mapper (#2182, #2053): a Season slot's seats and its seed groups' choices to their DTO. */
import type { SeasonSlotBracketSeatsDto } from '@poolmaster/shared/dto';
import type { SeasonSlotSeats } from '../modules/events/bracket-seat-service';

export function toSeasonSlotBracketSeatsDto(slot: SeasonSlotSeats): SeasonSlotBracketSeatsDto {
  return {
    seasonSlotId: slot.seasonSlotId,
    editable: slot.editable,
    groups: slot.groups.map((group) => ({ id: group.id, name: group.name })),
    teams: slot.teams.map((team) => ({ participantId: team.participantId, name: team.name })),
    seats: slot.seats.map((seat) => ({ id: seat.id, seedGroupId: seat.seedGroupId, seed: seat.seed, matchNumber: seat.matchNumber, participantId: seat.participantId })),
    providerSeeds: slot.providerSeeds,
  };
}
