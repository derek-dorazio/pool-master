/**
 * A postseason slot's Season bracket seats (#2182, #2053), as a root admin reads and sets them from
 * the published bracket, before or after the postseason's event exists, or loads with one press
 * from a provider that sends seeds. Nothing seeds a seat on its own; seeds are never worked out.
 */
import { z } from 'zod';
import { ProviderPlayoffSeeds } from '../domain/enums';
import { registerSchema } from './schema-registry';

const SeasonSlotSeatTeamDtoSchema = z.object({
  participantId: z.uuid().describe('The team (ParticipantDto.id).'),
  name: z.string().describe('The team\'s name.'),
}).describe('One of the Season\'s teams, which a seat can take.');

const SeasonSlotSeatGroupDtoSchema = z.object({
  id: z.uuid().describe('The seed group: a conference of the competition, or the whole league.'),
  name: z.string().describe('The group\'s name as the league publishes its bracket: "West", "American League", "League".'),
  conferenceId: z.uuid().nullable().describe('The conference whose teams its seats take (SportLeagueConferenceDto.id); null for a league-wide group, whose seats take any Season team.'),
}).describe('One seed group of a Season slot\'s seats.');

const SeasonSlotSeatDtoSchema = z.object({
  id: z.uuid().describe('The Season seat: what a root admin sets.'),
  seedGroupId: z.uuid().describe('Its seed group, one of the slot\'s `groups`.'),
  seed: z.number().int().min(1).describe('The seed it holds in its group.'),
  matchNumber: z.number().int().min(1).nullable().describe('The slot\'s match it starts in; null for a seat that waits out a reseeded round (the NFL\'s 1 seeds).'),
  participantId: z.uuid().nullable().describe('The team that holds it; null while it is empty.'),
}).describe('One seat of a Season slot.');

const SeasonSlotBracketSeatsDtoSchema = z.object({
  seasonSlotId: z.uuid().describe('The Season slot (SportLeagueSeasonSlotDto.id).'),
  editable: z.boolean().describe('Whether a root admin can set its seats now: until the event playing the slot is released.'),
  groups: z.array(SeasonSlotSeatGroupDtoSchema).describe('The seed groups of its seats, in bracket order.'),
  teams: z.array(SeasonSlotSeatTeamDtoSchema).describe('Every team of the Season, by name: what a seat can take. A seat of a conference group takes a team of that conference this Season (422 BRACKET_SEAT_TEAM_NOT_IN_GROUP otherwise).'),
  seats: z.array(SeasonSlotSeatDtoSchema).describe('Its seats, by group and seed.'),
  providerSeeds: z.enum(ProviderPlayoffSeeds).describe('Whether the league\'s provider sends its playoff seeds: SENT seeds a root admin can load with one press (POST .../bracket-seats/provider-seeds), then review; NOT_SENT seeds are keyed in or pasted.'),
}).describe('A Season slot\'s bracket seats, set before or after its event exists.');
export type SeasonSlotBracketSeatsDto = z.infer<typeof SeasonSlotBracketSeatsDtoSchema>;

export const SeasonSlotBracketSeatsResponseSchema = z.object({
  slot: SeasonSlotBracketSeatsDtoSchema,
});
export type SeasonSlotBracketSeatsResponse = z.infer<typeof SeasonSlotBracketSeatsResponseSchema>;

const SetSeasonSlotBracketSeatsRequestSchema = z.object({
  seats: z.array(z.object({
    seatId: z.uuid().describe('One of the slot\'s seats (SeasonSlotSeatDto.id).'),
    participantId: z.uuid().nullable().describe('One of the slot\'s `teams`, or null to empty the seat.'),
  })).min(1).describe('The seats to set, each once; seats left out keep their team.'),
  teamsSetAt: z.iso.datetime().optional().describe(
    'When the bracket was announced, for a past Season\'s seats (the test data file carries it): each seat whose team changes takes it. Left out, the time of this write. A game between two seated teams is their match\'s game only if it kicks off after both were set, so a past Season\'s games link only when this is stated.',
  ),
});
export type SetSeasonSlotBracketSeatsRequest = z.infer<typeof SetSeasonSlotBracketSeatsRequestSchema>;

const SeasonTeamDtoSchema = z.object({
  participantId: z.uuid().describe('The team (ParticipantDto.id).'),
  name: z.string().describe('The team\'s name.'),
  conferenceId: z.uuid().nullable().describe('Its conference this Season (SportLeagueConferenceDto.id); null in a league with no conferences, or for a team in none.'),
  divisionId: z.uuid().nullable().describe('Its division in that conference this Season; null when it has none.'),
}).describe('One team of a Season, in its conference where it has one: what a bracket seat can hold.');

export const SeasonTeamListResponseSchema = z.object({
  teams: z.array(SeasonTeamDtoSchema).describe('Every team of the Season, by name.'),
});
export type SeasonTeamListResponse = z.infer<typeof SeasonTeamListResponseSchema>;

const SetSeasonTeamsRequestSchema = z.object({
  teams: z.array(z.object({
    participantId: z.uuid().describe('One of the Season\'s league\'s teams (ParticipantDto.id), each once.'),
    conferenceId: z.uuid().nullable().describe('One of the league\'s conferences (SportLeagueConferenceDto.id), or null for a team in none.'),
    divisionId: z.uuid().nullable().describe('One of that conference\'s divisions, or null; null when the conference is.'),
  })).min(1).describe('The teams to set; teams left out keep their rows.'),
});
export type SetSeasonTeamsRequest = z.infer<typeof SetSeasonTeamsRequestSchema>;

registerSchema('SeasonTeamDto', SeasonTeamDtoSchema);
registerSchema('SeasonTeamListResponse', SeasonTeamListResponseSchema);
registerSchema('SetSeasonTeamsRequest', SetSeasonTeamsRequestSchema);
registerSchema('SeasonSlotSeatTeamDto', SeasonSlotSeatTeamDtoSchema);
registerSchema('SeasonSlotSeatGroupDto', SeasonSlotSeatGroupDtoSchema);
registerSchema('SeasonSlotSeatDto', SeasonSlotSeatDtoSchema);
registerSchema('SeasonSlotBracketSeatsDto', SeasonSlotBracketSeatsDtoSchema);
registerSchema('SeasonSlotBracketSeatsResponse', SeasonSlotBracketSeatsResponseSchema);
registerSchema('SetSeasonSlotBracketSeatsRequest', SetSeasonSlotBracketSeatsRequestSchema);
