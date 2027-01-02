/** Bracket seats mapper (#2182, #2053): a Season slot's seats and its seed groups' choices, and a Season's teams (10h.2c.5), to their DTOs. */
import type { SeasonSeedGroupListResponse, SeasonSlotBracketSeatsDto, SetSeasonSlotBracketSeatsRequest } from '@poolmaster/shared/dto';
import type { SeasonSeedGroup } from '@poolmaster/shared/db';
import { PlayInLinkTargetKind, seedGroupNameOf, type PlayInLink } from '@poolmaster/shared/domain';
import type { SeasonSlotSeats } from '../modules/events/bracket-seat-service';
import type { SeasonSeatChange } from '../modules/events/seeded-bracket';

export function toSeasonSlotBracketSeatsDto(slot: SeasonSlotSeats): SeasonSlotBracketSeatsDto {
  return {
    seasonSlotId: slot.seasonSlotId,
    editable: slot.editable,
    namesEditable: slot.namesEditable,
    groups: slot.groups.map(toSeasonSeedGroupDto),
    teams: slot.teams.map((team) => ({ participantId: team.participantId, name: team.name })),
    seats: slot.seats.map((seat) => ({ id: seat.id, seedGroupId: seat.seedGroupId, groupSetPerSeason: seat.groupSetPerSeason, seed: seat.seed, matchNumber: seat.matchNumber, startingSideNumber: seat.startingSideNumber, participantId: seat.participantId, choices: seat.choices.map((team) => ({ participantId: team.participantId, name: team.name })),
      groupChoices: seat.groupChoices.map((group) => ({ seedGroupId: group.seedGroupId, choices: group.choices.map((team) => ({ participantId: team.participantId, name: team.name })) })) })),
    seatsWithTeamCount: slot.seatsWithTeamCount,
    playInLinks: slot.playInLinks.map(toPlayInLinkDto),
    providerSeeds: slot.providerSeeds,
  };
}

function toPlayInLinkDto(link: PlayInLink): SeasonSlotBracketSeatsDto['playInLinks'][number] {
  const { target } = link;
  return {
    matchNumber: link.matchNumber,
    outcome: link.outcome,
    toSeatId: target.kind === PlayInLinkTargetKind.SEAT ? target.seatId : null,
    toMatchNumber: target.kind === PlayInLinkTargetKind.SIDE ? target.matchNumber : null,
    toSideNumber: target.kind === PlayInLinkTargetKind.SIDE ? target.sideNumber : null,
  };
}

function toSeasonSeedGroupDto(group: SeasonSeedGroup): SeasonSlotBracketSeatsDto['groups'][number] {
  return { id: group.id, code: group.code, name: group.name, conferenceId: group.conferenceId, namedPerSeason: group.namedPerSeason, seasonName: group.seasonName, shownName: seedGroupNameOf(group.name, group.seasonName) };
}

export function toSeasonSeedGroupListResponse(groups: readonly SeasonSeedGroup[]): SeasonSeedGroupListResponse {
  return { groups: groups.map(toSeasonSeedGroupDto) };
}

/** A seats save's seats as the seat service's changes: a seat with no seed group named has none. */
export function toSeasonSeatChanges(seats: NonNullable<SetSeasonSlotBracketSeatsRequest['seats']>): SeasonSeatChange[] {
  return seats.map((seat) => ({ seatId: seat.seatId, participantId: seat.participantId, seedGroupId: seat.seedGroupId ?? null }));
}
