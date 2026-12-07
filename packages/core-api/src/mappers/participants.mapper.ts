import type { Participant, ParticipantProviderMapping } from '@poolmaster/shared/domain';
import type { ParticipantDto, ParticipantProviderMappingDto } from '@poolmaster/shared/dto/participants.dto';

/** A participant as the API answers it; the declared type is the check that every DTO field is mapped. */
export function mapParticipantToDto(participant: Participant): ParticipantDto {
  return {
    id: participant.id,
    sportLeagueId: participant.sportLeagueId,
    ranking: participant.ranking,
    name: participant.name,
    participantType: participant.participantType,
    firstName: participant.firstName,
    lastName: participant.lastName,
    shortName: participant.shortName,
    nationality: participant.nationality,
    abbreviation: participant.abbreviation ?? null,
    status: participant.status,
    // Deprecated and always empty (#2040): kept so the response keeps its shape.
    externalIds: {},
    createdAt: participant.createdAt.toISOString(),
    updatedAt: participant.updatedAt.toISOString(),
  };
}

export function mapParticipantProviderMappingToDto(mapping: ParticipantProviderMapping): ParticipantProviderMappingDto {
  return {
    id: mapping.id,
    participantId: mapping.participantId,
    sportLeagueId: mapping.sportLeagueId,
    participantType: mapping.participantType,
    providerId: mapping.providerId,
    providerName: mapping.providerName,
    externalId: mapping.externalId,
    mappedAt: mapping.mappedAt.toISOString(),
  };
}
