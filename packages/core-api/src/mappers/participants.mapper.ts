import type { SportLeagueParticipant, SportLeagueParticipantProviderMapping } from '@poolmaster/shared/domain';
import type { SportLeagueParticipantDto, SportLeagueParticipantProviderMappingDto } from '@poolmaster/shared/dto/participants.dto';

/** A participant as the API answers it; the declared type is the check that every DTO field is mapped. */
export function mapSportLeagueParticipantToDto(participant: SportLeagueParticipant): SportLeagueParticipantDto {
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
    createdAt: participant.createdAt.toISOString(),
    updatedAt: participant.updatedAt.toISOString(),
  };
}

export function mapSportLeagueParticipantProviderMappingToDto(mapping: SportLeagueParticipantProviderMapping): SportLeagueParticipantProviderMappingDto {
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
