/** Prisma adapter for RemapParticipantReader (#3994): the ids a league's teams and players have at the provider it syncs from and the one it moves to. */
import type { RemapParticipantReader, RemapPlayerRow } from '@poolmaster/shared/db';
import { ParticipantType } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';

export class PrismaRemapParticipantReader implements RemapParticipantReader {
  constructor(private readonly prisma: ClientFor<'participants'>) {}

  async findTeamIdsAt(sportLeagueId: string, providerIds: readonly string[]): Promise<Array<{ providerId: string; externalId: string; participantId: string }>> {
    return this.prisma.sportLeagueParticipantProviderMapping.findMany({
      where: { sportLeagueId, participantType: ParticipantType.TEAM, providerId: { in: [...providerIds] } },
      select: { providerId: true, externalId: true, participantId: true },
    });
  }

  async findPlayersNotAt({ sportLeagueId, sportLeagueSeasonId }: { sportLeagueId: string; sportLeagueSeasonId: string | null }, fromProviderId: string, toProviderId: string): Promise<RemapPlayerRow[]> {
    const rows = await this.prisma.sportLeagueParticipantProviderMapping.findMany({
      where: { sportLeagueId, providerId: fromProviderId, participantType: ParticipantType.INDIVIDUAL, participant: { providerMappings: { none: { providerId: toProviderId, sportLeagueId, participantType: ParticipantType.INDIVIDUAL } } } },
      select: {
        externalId: true,
        participant: {
          select: {
            id: true,
            name: true,
            // One row a Season (its unique key); none matches when the league has no Season to ask about.
            rosterRows: { where: sportLeagueSeasonId === null ? { sportLeagueSeasonId: { in: [] } } : { sportLeagueSeasonId }, take: 1, select: { seasonTeamId: true } },
          },
        },
      },
      orderBy: { participantId: 'asc' },
    });
    return rows.map(({ externalId, participant }) => ({ participantId: participant.id, name: participant.name, currentExternalId: externalId, seasonTeamId: participant.rosterRows[0]?.seasonTeamId ?? null }));
  }

  async findPlayerExternalIds(sportLeagueId: string, providerId: string): Promise<string[]> {
    const rows = await this.prisma.sportLeagueParticipantProviderMapping.findMany({ where: { sportLeagueId, providerId, participantType: ParticipantType.INDIVIDUAL }, select: { externalId: true } });
    return rows.map((row) => row.externalId);
  }
}
