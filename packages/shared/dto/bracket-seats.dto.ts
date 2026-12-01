/**
 * A postseason slot's Season bracket seats (#2182), as the event's slot dialog reads them and a
 * root admin sets them from the published bracket. The feed fills a seat where it sends seeds;
 * seeds are never worked out.
 */
import { z } from 'zod';
import { registerSchema } from './schema-registry';

const SlotSeatGroupDtoSchema = z.object({
  id: z.uuid().describe('The seed group: a conference of the competition, or the whole league.'),
  name: z.string().describe('The group\'s name as the league publishes its bracket: "West", "American League", "League".'),
  choices: z.array(z.uuid()).describe('The field rows (SportEventParticipantDto.id) a seat of the group can take: the event\'s active teams in the group\'s conference, every active team for a league-wide group, in field order.'),
}).describe('One seed group of a slot\'s seats.');

const SlotSeatDtoSchema = z.object({
  id: z.uuid().describe('The Season seat: what a root admin sets.'),
  seedGroupId: z.uuid().describe('Its seed group, one of the slot\'s `groups`.'),
  seed: z.number().int().min(1).describe('The seed it holds in its group.'),
  matchNumber: z.number().int().min(1).nullable().describe('The slot\'s match it starts in; null for a seat that waits out a reseeded round (the NFL\'s 1 seeds).'),
  filled: z.boolean().describe('Whether a team holds it.'),
  sportEventParticipantId: z.uuid().nullable().describe('The field row of the team that holds it; null while it is empty, or while its team is not in the field.'),
}).describe('One seat of a slot.');

const SlotBracketSeatsDtoSchema = z.object({
  seasonSlotId: z.uuid().describe('The Season slot, as the event\'s slots name it (SportLeagueSeasonSlotDto.id).'),
  editable: z.boolean().describe('Whether a root admin can set its seats now: only while the event is a draft.'),
  groups: z.array(SlotSeatGroupDtoSchema).describe('The seed groups of its seats, in bracket order.'),
  seats: z.array(SlotSeatDtoSchema).describe('Its seats, by group and seed.'),
}).describe('A slot\'s bracket seats.');
export type SlotBracketSeatsDto = z.infer<typeof SlotBracketSeatsDtoSchema>;

export const SlotBracketSeatsResponseSchema = z.object({
  slot: SlotBracketSeatsDtoSchema,
});
export type SlotBracketSeatsResponse = z.infer<typeof SlotBracketSeatsResponseSchema>;

const SetSlotBracketSeatsRequestSchema = z.object({
  seats: z.array(z.object({
    seatId: z.uuid().describe('One of the slot\'s seats (SlotSeatDto.id).'),
    sportEventParticipantId: z.uuid().nullable().describe('One of the seat\'s group `choices`, or null to empty the seat.'),
  })).min(1).describe('The seats to set, each once; seats left out keep their team.'),
});
export type SetSlotBracketSeatsRequest = z.infer<typeof SetSlotBracketSeatsRequestSchema>;

registerSchema('SlotSeatGroupDto', SlotSeatGroupDtoSchema);
registerSchema('SlotSeatDto', SlotSeatDtoSchema);
registerSchema('SlotBracketSeatsDto', SlotBracketSeatsDtoSchema);
registerSchema('SlotBracketSeatsResponse', SlotBracketSeatsResponseSchema);
registerSchema('SetSlotBracketSeatsRequest', SetSlotBracketSeatsRequestSchema);
