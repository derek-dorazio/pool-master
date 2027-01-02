/**
 * Participant DTOs — request/response schemas for participant endpoints.
 */
import { z } from 'zod';
import { NAME_MAX_LENGTH, NOTE_MAX_LENGTH } from '../domain/text-lengths';
import { registerSchema } from './schema-registry';
import {
  ParticipantStatus,
  ParticipantType,
} from '@poolmaster/contract';
import { DateTimeSchema } from './common.dto';

/** An admin-managed roster state: RETIRED and SUSPENDED are set by hand on the player page. */
const ParticipantStatusDtoSchema = z.enum(ParticipantStatus);

// --- Response Sub-schemas ---

export const SportLeagueParticipantDtoSchema = z.object({
  id: z.string().describe('Participant identifier.'),
  sportLeagueId: z.uuid().describe('The one sport league the participant competes in; the sport is the league\'s.'),
  ranking: z.number().int().nullable().describe('Current rank in the sport league; 1 is best. Null when unranked.'),
  name: z.string().describe('Primary participant display name.'),
  participantType: z
    .enum([ParticipantType.INDIVIDUAL, ParticipantType.TEAM])
    .describe('Whether the participant is an individual or team.'),
  externalId: z.string().optional().describe('Deprecated (#2040): never sent; removed after 2027-03-01. A participant\'s feed ids are its provider mappings.'),
  firstName: z.string().optional().describe('First name when the participant is a person.'),
  lastName: z.string().optional().describe('Last name when the participant is a person.'),
  shortName: z.string().optional().describe('Short-form display name for compact UI surfaces.'),
  nationality: z.string().optional().describe('Participant nationality or country code when known.'),
  abbreviation: z.string().nullable().optional().describe('A team\'s abbreviation as its feed sends it (KC); null for a player and for a team its feed gives none. A player\'s team and position are their roster row\'s.'),
  status: ParticipantStatusDtoSchema.describe('Current participant lifecycle or availability status.'),
  createdAt: DateTimeSchema.describe('When the participant record was created.'),
  updatedAt: DateTimeSchema.describe('When the participant record was last updated.'),
}).describe('Participant summary returned by participant-search and detail APIs.');
export type SportLeagueParticipantDto = z.infer<typeof SportLeagueParticipantDtoSchema>;

// --- Responses ---

export const SportLeagueParticipantListResponseSchema = z.object({
  participants: z.array(SportLeagueParticipantDtoSchema).describe('Every participant matching the filters, ordered by name.'),
}).describe('Participant-list response.');
export type SportLeagueParticipantListResponse = z.infer<typeof SportLeagueParticipantListResponseSchema>;

export const SportLeagueParticipantResponseSchema = z.object({
  participant: SportLeagueParticipantDtoSchema,
}).describe('Single-participant detail response.');

// --- Requests ---

const UpdateParticipantRequestSchema = z.object({
  name: z.string().min(1).max(500).optional().describe('Primary participant display name.'),
  firstName: z.string().max(255).optional().describe('First name when the participant is a person.'),
  lastName: z.string().max(255).optional().describe('Last name when the participant is a person.'),
  shortName: z.string().max(NAME_MAX_LENGTH).optional().describe('Short-form display name for compact UI surfaces.'),
  nationality: z.string().max(10).optional().describe('Participant nationality or country code.'),
  status: ParticipantStatusDtoSchema.optional().describe('Participant lifecycle or availability status.'),
  ranking: z.number().int().nullable().optional().describe('Rank in the sport league; null unranks.'),
  note: z.string().trim().min(1).max(NOTE_MAX_LENGTH).optional().describe('Why the name, nationality or status is corrected (#3285): required when any of them is sent, as each is a root admin\'s correction of the fed value, held over the feed until it agrees or the correction is removed. Refused (422 ADMIN_OVERRIDE_NOTE_UNUSED) when the edit records no override: sent alone or only beside a short name or rank, or on a participant no feed writes.'),
}).describe('Fields to change on a participant. Omitted fields keep their current values. A name, nationality or status sent is a root admin\'s correction (an AdminOverride) of what the feed writes, with the note saying why.');
export type UpdateParticipantRequest = z.infer<typeof UpdateParticipantRequestSchema>;

export const SportLeagueParticipantProviderMappingDtoSchema = z.object({
  id: z.uuid(),
  participantId: z.uuid(),
  sportLeagueId: z.uuid().describe('The participant\'s sport league: a feed id names one participant per sport league.'),
  participantType: z.enum(ParticipantType).describe('The participant\'s kind: a team id and a player id the feed numbers alike never collide.'),
  providerId: z.uuid().describe('The Provider that knows the participant by externalId.'),
  providerName: z.string().describe('That provider\'s name.'),
  externalId: z.string().describe('The provider\'s own id for the participant, never prefixed.'),
  mappedAt: DateTimeSchema,
}).describe('A provider\'s identifier for a participant — how synced data finds them.');
export type SportLeagueParticipantProviderMappingDto = z.infer<typeof SportLeagueParticipantProviderMappingDtoSchema>;

export const SportLeagueParticipantProviderMappingListResponseSchema = z.object({
  providerMappings: z.array(SportLeagueParticipantProviderMappingDtoSchema),
}).describe('A participant\'s provider identities.');
export type SportLeagueParticipantProviderMappingListResponse = z.infer<typeof SportLeagueParticipantProviderMappingListResponseSchema>;

export const SportLeagueProviderMappingListQuerySchema = z.object({
  providerId: z.uuid().describe('The Provider whose identities to list.'),
  sportLeagueId: z.uuid().describe('Only the identities of this sport league\'s participants.'),
}).describe('Whose provider identities to list: one provider\'s, in one sport league.');
export type SportLeagueProviderMappingListQuery = z.infer<typeof SportLeagueProviderMappingListQuerySchema>;

// --- Published contract (#192) -------------------------------------------------
registerSchema('SportLeagueParticipantProviderMappingDto', SportLeagueParticipantProviderMappingDtoSchema);
registerSchema('SportLeagueParticipantProviderMappingListResponse', SportLeagueParticipantProviderMappingListResponseSchema);
registerSchema('SportLeagueProviderMappingListQuery', SportLeagueProviderMappingListQuerySchema);
registerSchema('SportLeagueParticipantDto', SportLeagueParticipantDtoSchema);
registerSchema('SportLeagueParticipantListResponse', SportLeagueParticipantListResponseSchema);
registerSchema('SportLeagueParticipantResponse', SportLeagueParticipantResponseSchema);
registerSchema('UpdateParticipantRequest', UpdateParticipantRequestSchema);
