/** Bracket seats mapper (#2182, #2053): a Season slot's seats and its seed groups' choices, and a Season's teams (10h.2c.5), to their DTOs. */
import type { SeasonSeedGroupListResponse, SeasonSlotBracketSeatsDto, SetSeasonSlotBracketSeatsRequest } from '@poolmaster/shared/dto';
import type { SeasonSeedGroup } from '@poolmaster/shared/db';
import { PlayInLinkTargetKind, seedGroupNameOf, type PlayInLink } from '@poolmaster/shared/domain';
import type { SeasonSlotSeats } from '../modules/events/bracket-seat-service';
import type { SeasonBracketGame, SeasonBracketSide, SeasonSeatChange } from '../modules/events/seeded-bracket';

export function toSeasonSlotBracketSeatsDto(slot: SeasonSlotSeats): SeasonSlotBracketSeatsDto {
  return {
    seasonSlotId: slot.seasonSlotId,
    editable: slot.editable,
    namesEditable: slot.namesEditable,
    groups: slot.groups.map(toSeasonSeedGroupDto),
    teams: slot.teams.map((team) => ({ participantId: team.participantId, name: team.name })),
    seats: slot.seats.map((seat) => ({ id: seat.id, seedGroupId: seat.seedGroupId, groupSetPerSeason: seat.groupSetPerSeason, seed: seat.seed, matchNumber: seat.matchNumber, startingSideNumber: seat.startingSideNumber, participantId: seat.participantId, choices: seat.choices.map((team) => ({ participantId: team.participantId, name: team.name })),
      groupChoices: seat.groupChoices.map((group) => ({ seedGroupId: group.seedGroupId, choices: group.choices.map((team) => ({ participantId: team.participantId, name: team.name })) })) })),
    playInLinks: slot.playInLinks.map(toPlayInLinkDto),
    providerSeeds: slot.providerSeeds,
    bracketGames: slot.bracket.games.map(toSeasonBracketGameDto),
    bracketUnreadableSlot: slot.bracket.unreadableSlot === null ? null : toCompetitionSlotDto(slot.bracket.unreadableSlot),
  };
}

const toCompetitionSlotDto = (slot: SeasonBracketGame['slot']) => ({ seasonSlotId: slot.slotId, name: slot.name, slotKind: slot.kindDefinition.code, weekNumber: slot.weekNumber });

const teamRefOf = (team: SeasonBracketSide['playInTeams'][number]) => ({ id: team.participantId, name: team.name });

function toSeasonBracketGameDto({ slot, seedGroup, ...game }: SeasonBracketGame): SeasonSlotBracketSeatsDto['bracketGames'][number] {
  return {
    slot: toCompetitionSlotDto(slot),
    roundNumber: game.roundNumber,
    matchNumber: game.matchNumber,
    isFinal: game.isFinal,
    seedGroup: seedGroup === null ? null : { id: seedGroup.id, name: seedGroupNameOf(seedGroup.name, seedGroup.seasonName) },
    sides: game.sides.map((side) => ({ sideNumber: side.sideNumber, seatId: side.seatId, choosableSeatId: side.choosableSeatId, seed: side.seed, team: side.team === null ? null : teamRefOf(side.team), playInTeams: side.playInTeams.map(teamRefOf) })),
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
