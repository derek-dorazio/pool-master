/** Bracket seats mapper (#2182, #2053): a Season slot's seats and its seed groups' choices, and a Season's teams (10h.2c.5), to their DTOs. */
import type { SeasonSlotBracketSeatsDto, SeasonTeamListResponse } from '@poolmaster/shared/dto';
import type { SeasonTeamView } from '@poolmaster/shared/db';
import type { SeasonSlotSeats } from '../modules/events/bracket-seat-service';

export function toSeasonSlotBracketSeatsDto(slot: SeasonSlotSeats): SeasonSlotBracketSeatsDto {
  return {
    seasonSlotId: slot.seasonSlotId,
    editable: slot.editable,
    groups: slot.groups.map((group) => ({ id: group.id, name: group.name, conferenceId: group.conferenceId })),
    teams: slot.teams.map((team) => ({ participantId: team.participantId, name: team.name })),
    seats: slot.seats.map((seat) => ({ id: seat.id, seedGroupId: seat.seedGroupId, seed: seat.seed, matchNumber: seat.matchNumber, participantId: seat.participantId })),
    providerSeeds: slot.providerSeeds,
  };
}

export function toSeasonTeamListResponse(teams: readonly SeasonTeamView[]): SeasonTeamListResponse {
  return { teams: teams.map((team) => ({ participantId: team.participantId, name: team.name, conferenceId: team.conferenceId, divisionId: team.divisionId })) };
}
