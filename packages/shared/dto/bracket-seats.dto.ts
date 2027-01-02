/**
 * A postseason slot's Season bracket seats (#2182, #2053), as a root admin reads and sets them from
 * the published bracket, before or after the postseason's event exists, or loads with one press
 * from a provider that sends seeds. Nothing seeds a seat on its own; seeds are never worked out.
 */
import { z } from 'zod';
import { NAME_MAX_LENGTH } from '../domain/text-lengths';
import { PlayInOutcome, ProviderPlayoffSeeds } from '@poolmaster/contract';
import { SportEventRoundSlotDtoSchema } from './bracket.dto';
import { registerSchema } from './schema-registry';
import { namedRef } from './summary-detail';

const SeasonSlotSeatTeamDtoSchema = z.object({
  participantId: z.uuid().describe('The team (SportLeagueParticipantDto.id).'),
  name: z.string().describe('The team\'s name.'),
}).describe('One of the Season\'s teams, which a seat can take.');

const SeasonSlotSeatGroupDtoSchema = z.object({
  id: z.uuid().describe('The seed group: a conference of the competition, a region of its bracket, or the whole league.'),
  code: z.string().describe('The group\'s code in its competition (AFC, REGION_1): what a test bracket names it by.'),
  name: z.string().describe('The group\'s own name: "West", "American League", "Region 1". A group named each Season shows `seasonName` instead once set.'),
  conferenceId: z.uuid().nullable().describe('The conference whose teams its seats take (SportLeagueConferenceDto.id); null for a league-wide group, whose seats take any Season team.'),
  namedPerSeason: z.boolean().describe('Whether the group takes a name each Season (a March Madness region): its seats\' SEATS_FILLED ready check waits for it.'),
  seasonName: z.string().nullable().describe('Its name this Season ("East", "Fort Worth 1"); null while unset, and always for a group not named per Season.'),
  shownName: z.string().describe('The name to show for it: `seasonName` once set, else `name`.'),
}).describe('One seed group of a Season slot\'s competition.');

const SeasonSlotSeatGroupChoicesDtoSchema = z.object({
  seedGroupId: z.uuid().describe('One of the slot\'s `groups`.'),
  choices: z.array(SeasonSlotSeatTeamDtoSchema).describe('The teams of that group the seat can take now, by the Season teams\' order: the group\'s teams (any Season team for a league-wide group) that hold none of the competition\'s other seats this Season, and the team it holds itself where it is in the group. Empty where another of the slot\'s seats already holds this seat\'s seed in the group.'),
}).describe('A seat\'s choices with one seed group, on a seat whose group the Season sets.');

const SeasonSlotSeatDtoSchema = z.object({
  id: z.uuid().describe('The Season seat: what a root admin sets.'),
  seedGroupId: z.uuid().nullable().describe('Its seed group, one of the slot\'s `groups`; null, with `seed`, for a seat with no seed line: a play-in seat (the NCAA\'s First Four), whose team takes the seed of the seat its match\'s winner is linked to, or an unseeded main-round place (#3695, a committee-placed first-round team), whose team plays with no seed; null with a `seed` on a seat whose group the Season sets (`groupSetPerSeason`) until it is set.'),
  groupSetPerSeason: z.boolean().describe('Whether the seat takes its group each Season with its team (a World Cup round-of-32 seat for a third-placed team, whose group depends on which thirds qualify): a PUT sets `seedGroupId` with `participantId` on it, and the seat counts as filled only once both are set.'),
  seed: z.number().int().min(1).nullable().describe('The seed it holds in its group; null, with `seedGroupId`, only for a seat with no seed line: a play-in seat, or an unseeded main-round place.'),
  matchNumber: z.number().int().min(1).nullable().describe('The slot\'s match it starts in; null for a seat that waits out a reseeded round (the NFL\'s 1 seeds).'),
  startingSideNumber: z.number().int().min(1).max(2).nullable().describe('The side of that match it starts on (the side sense, never home or away); null with `matchNumber`.'),
  participantId: z.uuid().nullable().describe('The team that holds it; null while it is empty.'),
  choices: z.array(SeasonSlotSeatTeamDtoSchema).describe('The teams it can take now, by the Season teams\' order (#3295): its group\'s teams (any Season team for a league-wide group, a seat with no seed line or a seat whose group the Season sets) that hold none of the competition\'s other seats this Season, and the team it holds itself. Empty for a seat a play-in link fills. What the Seeds dialog offers: it shrinks as teams are placed.'),
  groupChoices: z.array(SeasonSlotSeatGroupChoicesDtoSchema).describe('On a seat whose group the Season sets (`groupSetPerSeason`), one entry per group of the slot\'s `groups`, in their order (#3363): the teams it can take with that group, each of which saves when sent with it. What the Seeds dialog offers once a group is picked. Empty on every other seat.'),
}).describe('One seat of a Season slot.');

const PlayInLinkDtoSchema = z.object({
  matchNumber: z.number().int().min(1).describe('The play-in match, by its number in the slot: a match a seat starts in (`SeasonSlotSeatDto.matchNumber`) or another link\'s `toMatchNumber`.'),
  outcome: z.enum(PlayInOutcome).describe('Which result goes on: the WINNER, or the LOSER (only ever to another match of the slot).'),
  toSeatId: z.uuid().nullable().describe('The main-round Season seat the winner fills (a round-of-64 seat, from another slot\'s `seats`), which holds no team of its own; null for a match target.'),
  toMatchNumber: z.number().int().min(1).nullable().describe('Another match of the same play-in slot whose side it fills; null for a seat target.'),
  toSideNumber: z.number().int().min(1).max(2).nullable().describe('That match\'s side; null with `toMatchNumber`.'),
}).describe('Where one play-in match\'s winner or loser goes this Season: a seat, or a side of another play-in match (exactly one).');

const SeasonBracketSideDtoSchema = z.object({
  sideNumber: z.number().int().min(1).max(2),
  seatId: z.uuid().nullable().describe('The Season seat that starts on this side; null on a side an earlier game\'s winner or loser fills.'),
  choosableSeatId: z.uuid().nullable().describe('That seat while a root admin can set it with this slot\'s PUT: it is one of this slot\'s `seats`, the slot is `editable`, and no play-in fills it. Null on every other side: a line to draw and not to press.'),
  seed: z.number().int().min(1).nullable().describe('The seed the side\'s team plays with; null for a side with no seat, and for a seat with no seed yet.'),
  team: namedRef('The team that holds the seat, its id the `participantId` of `teams`.').nullable().describe('The team that holds the seat, its id the `participantId` of `teams`; null while it is empty.'),
  playInTeams: z.array(namedRef('A team seated in the play-in.')).describe('On a seat a play-in fills, the teams seated in that play-in: "Howard / Wagner". Empty on every other side.'),
}).describe('One side of a bracket game.');

/** A Season slot as a round is named by it. */
const CompetitionSlotSchema = SportEventRoundSlotDtoSchema.omit({ periods: true });

const SeasonBracketGameDtoSchema = z.object({
  slot: CompetitionSlotSchema.describe('The Season slot the game is played in: what its round is called.'),
  roundNumber: z.number().int().min(1).describe('The round the game is in: its slot\'s place in the competition\'s play order, which is how an event played in these slots numbers its rounds.'),
  matchNumber: z.number().int().min(1).describe('The game\'s number within its round: its drawing order, and with `roundNumber` its one name.'),
  isFinal: z.boolean().describe('Whether the game is the competition\'s final.'),
  seedGroup: namedRef('The seed group the game is played inside.').nullable().describe('The seed group (a bracket region, a conference) the game is played inside, with its name to show ("East"); null where groups meet.'),
  sides: z.array(SeasonBracketSideDtoSchema).describe('Side 1 then side 2, the order a bracket is drawn in.'),
}).describe('One game of the bracket the seats make.');

const SeasonSlotBracketSeatsDtoSchema = z.object({
  seasonSlotId: z.uuid().describe('The Season slot (SportLeagueSeasonSlotDto.id).'),
  editable: z.boolean().describe('Whether a root admin can set its seats now: until the event playing the slot is released, and never once the Season\'s championship year is closing or settled.'),
  namesEditable: z.boolean().describe('Whether a root admin can name its seed groups for the Season now (PUT .../bracket-seats, seedGroupNames): even after the event playing the slot is released, and never once the Season\'s championship year is closing or settled.'),
  groups: z.array(SeasonSlotSeatGroupDtoSchema).describe('The seed groups of its seats, in bracket order: every group of the competition where a seat\'s group is set each Season, since such a seat can take any of them.'),
  teams: z.array(SeasonSlotSeatTeamDtoSchema).describe('Every team of the Season, by name: what a seat can take. A seat of a conference group takes a team of that conference this Season (422 BRACKET_SEAT_TEAM_NOT_IN_GROUP otherwise).'),
  seats: z.array(SeasonSlotSeatDtoSchema).describe('Its seats, by group and seed; a seat with no seed line (a play-in seat, an unseeded place) by its match and side.'),
  playInLinks: z.array(PlayInLinkDtoSchema).describe('Where a PLAY_IN slot\'s matches send their winners and losers this Season, set by PUT .../play-in-links; empty for any other slot.'),
  providerSeeds: z.enum(ProviderPlayoffSeeds).describe('Whether the league\'s provider sends its playoff seeds: SENT seeds a root admin can load with one press (POST .../bracket-seats/provider-seeds), then review; NOT_SENT seeds are keyed in or pasted.'),
  bracketGames: z.array(SeasonBracketGameDtoSchema).describe('The bracket the seats of the slot\'s whole competition make this Season, first round to final, in round then match order, before or after an event plays it: which seats meet and in which round, by the rule the event\'s own bracket is loaded with. A seat that waits for a reseeded round (`matchNumber` null in `seats`, the NFL\'s 1 seeds) is in no game. Not the whole bracket while `bracketUnreadableSlot` names a slot.'),
  bracketUnreadableSlot: CompetitionSlotSchema.nullable().describe('The Season slot whose seats do not make a round of a bracket, such as an odd number of teams: `bracketGames` then holds only the games that could be read, and is never drawn as the whole bracket. Null when the bracket is whole, and for a competition with no seats.'),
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
    seedGroupId: z.uuid().nullable().optional().describe('On a seat whose group the Season sets (`groupSetPerSeason`), its group, one of the slot\'s `groups`, set with the team (422 BRACKET_SEAT_GROUP_REQUIRED for one without the other), or null with a null team to empty it. Left out or null on every other seat (422 BRACKET_SEAT_GROUP_FIXED otherwise).'),
  })).min(1).optional().describe('The seats to set, each once; seats left out keep their team. Left out, no seat changes, so a released event\'s slot (409 SPORT_EVENT_BRACKET_LOCKED for seats) can still have its group names corrected.'),
  seedGroupNames: z.array(z.object({
    seedGroupId: z.uuid().describe('A seed group of the slot\'s competition that takes a name each Season (SeasonSlotSeatGroupDto.id).'),
    name: z.string().trim().min(1).max(NAME_MAX_LENGTH).nullable().describe('Its name this Season as the league publishes it ("East"), or null to clear it.'),
  })).min(1).optional().describe('Seed groups to name this Season, each once, written before the seats; groups left out keep their name.'),
  teamsSetAt: z.iso.datetime().optional().describe(
    'When the bracket was announced, for a past Season\'s seats (the test data file carries it): each seat whose team changes takes it. Left out, the time of this write. A game between two seated teams is their match\'s game only if it kicks off after both were set, so a past Season\'s games link only when this is stated.',
  ),
});
export type SetSeasonSlotBracketSeatsRequest = z.infer<typeof SetSeasonSlotBracketSeatsRequestSchema>;

const SetSeasonSlotPlayInLinksRequestSchema = z.object({
  links: z.array(PlayInLinkDtoSchema).describe('Every link of the play-in slot, replacing its links; an empty list clears them.'),
});
export type SetSeasonSlotPlayInLinksRequest = z.infer<typeof SetSeasonSlotPlayInLinksRequestSchema>;

export const SeasonSeedGroupListResponseSchema = z.object({
  groups: z.array(SeasonSlotSeatGroupDtoSchema).describe('Every seed group of the slot\'s competition, in bracket order, with its name this Season.'),
});
export type SeasonSeedGroupListResponse = z.infer<typeof SeasonSeedGroupListResponseSchema>;

registerSchema('SeasonSeedGroupListResponse', SeasonSeedGroupListResponseSchema);
registerSchema('SeasonSlotSeatTeamDto', SeasonSlotSeatTeamDtoSchema);
registerSchema('SeasonSlotSeatGroupDto', SeasonSlotSeatGroupDtoSchema);
registerSchema('SeasonSlotSeatGroupChoicesDto', SeasonSlotSeatGroupChoicesDtoSchema);
registerSchema('SeasonSlotSeatDto', SeasonSlotSeatDtoSchema);
registerSchema('SeasonBracketSideDto', SeasonBracketSideDtoSchema);
registerSchema('SeasonBracketGameDto', SeasonBracketGameDtoSchema);
registerSchema('SeasonSlotBracketSeatsDto', SeasonSlotBracketSeatsDtoSchema);
registerSchema('SeasonSlotBracketSeatsResponse', SeasonSlotBracketSeatsResponseSchema);
registerSchema('SetSeasonSlotBracketSeatsRequest', SetSeasonSlotBracketSeatsRequestSchema);
registerSchema('PlayInLinkDto', PlayInLinkDtoSchema);
registerSchema('SetSeasonSlotPlayInLinksRequest', SetSeasonSlotPlayInLinksRequestSchema);
