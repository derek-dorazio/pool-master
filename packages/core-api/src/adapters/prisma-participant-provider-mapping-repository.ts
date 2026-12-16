/**
 * Prisma adapter for ParticipantProviderMappingRepository port.
 */

import { Prisma } from '@prisma/client';
import type { FedParticipantMapping, ParticipantProviderMappingRepository, ProviderMappingScope } from '@poolmaster/shared/db';
import { ProviderSyncKind, ParticipantType, type BackgroundJobRequest, type ParticipantProviderMapping, type ProviderCode, type ProviderRowRef } from '@poolmaster/shared/domain';
import { backgroundJobsInsert } from './prisma-background-job-repository';
import { mayFailOnConstraint } from '../core/unit-of-work';
import type { RepositoryClient } from '../core/repository-client';
import { kindMappingOf, kindSyncSelect } from './prisma-sync-provider';

/** The Provider's name, read with each mapping, which the API returns beside its id. */
const WITH_PROVIDER_NAME = { provider: { select: { name: true } } } as const;

export class PrismaParticipantProviderMappingRepository implements ParticipantProviderMappingRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async findByParticipant(participantId: string): Promise<ParticipantProviderMapping[]> {
    const rows = await this.prisma.participantProviderMapping.findMany({
      where: { participantId },
      include: WITH_PROVIDER_NAME,
    });
    return rows.map(mapToMapping);
  }

  async findByParticipantIds(participantIds: readonly string[]): Promise<ParticipantProviderMapping[]> {
    if (participantIds.length === 0) return [];
    const rows = await this.prisma.participantProviderMapping.findMany({
      where: { participantId: { in: [...participantIds] } },
      include: WITH_PROVIDER_NAME,
    });
    return rows.map(mapToMapping);
  }

  async findByProviderExternalIds(providerCode: ProviderCode, scope: ProviderMappingScope, externalIds: readonly string[]): Promise<ParticipantProviderMapping[]> {
    if (externalIds.length === 0) return [];
    const rows = await this.prisma.participantProviderMapping.findMany({
      where: {
        provider: { code: providerCode },
        externalId: { in: [...externalIds] },
        sportLeague: { seasons: { some: { sportEvents: { some: { id: scope.sportEventId } } } } },
        // A league's own competitors only, in the same statement: a team league's rostered players
        // (#2025) carry feed ids too, and the provider may number a player as it numbers a team.
        OR: Object.values(ParticipantType).map((participantType) => ({ participantType, sportLeague: { participantType } })),
      },
      include: WITH_PROVIDER_NAME,
    });
    return rows.map(mapToMapping);
  }

  async findByProviderAndSportLeague(providerId: string, sportLeagueId: string): Promise<ParticipantProviderMapping[]> {
    const rows = await this.prisma.participantProviderMapping.findMany({
      where: { providerId, sportLeagueId },
      include: WITH_PROVIDER_NAME,
      orderBy: { externalId: 'asc' },
    });
    return rows.map(mapToMapping);
  }

  async findSyncProvider(sportLeagueId: string): Promise<ProviderRowRef | null | undefined> {
    const league = await this.prisma.sportLeague.findUnique({
      where: { id: sportLeagueId },
      // A participant's feed id is the field's provider's (#3288): the FIELD sync makes and maps participants.
      select: { syncProviders: kindSyncSelect(ProviderSyncKind.FIELD, { providerLeague: { select: { provider: { select: { id: true, code: true } } } } }) },
    });
    if (league === null) return undefined;
    return kindMappingOf(league.syncProviders)?.providerLeague.provider ?? null;
  }

  async findProvider(providerId: string): Promise<ProviderRowRef | null> {
    return this.prisma.provider.findUnique({ where: { id: providerId }, select: { id: true, code: true } });
  }

  async bind(
    mapping: Omit<ParticipantProviderMapping, 'id' | 'createdAt' | 'updatedAt' | 'providerName'>,
    jobs: readonly BackgroundJobRequest[] = [],
  ): Promise<ParticipantProviderMapping | null> {
    const binding = {
      participantId: mapping.participantId,
      mappedAt: mapping.mappedAt,
    };
    const identity = {
      providerId: mapping.providerId,
      externalId: mapping.externalId,
      sportLeagueId: mapping.sportLeagueId,
      participantType: mapping.participantType,
    };
    try {
      const upsert = this.prisma.participantProviderMapping.upsert({
        where: { providerId_externalId_sportLeagueId_participantType: identity },
        create: { ...binding, ...identity },
        update: binding,
        include: WITH_PROVIDER_NAME,
      });
      const row = await mayFailOnConstraint(async () => (jobs.length === 0 ? await upsert : (await this.prisma.$transaction([upsert, backgroundJobsInsert(this.prisma, jobs)]))[0]));
      return mapToMapping(row);
    } catch (error) {
      // P2003: the provider id names no Provider row (the participant was read by the caller).
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') return null;
      throw error;
    }
  }

  async findFedMappings(sportLeague: { id: string; participantType: ParticipantType }, externalIdsByCode: ReadonlyMap<ProviderCode, readonly string[]>): Promise<FedParticipantMapping[]> {
    if (externalIdsByCode.size === 0) return [];
    const rows = await this.prisma.participantProviderMapping.findMany({
      where: {
        sportLeagueId: sportLeague.id,
        participantType: sportLeague.participantType,
        OR: [...externalIdsByCode].map(([code, externalIds]) => ({ provider: { code }, externalId: { in: [...externalIds] } })),
      },
      select: {
        id: true,
        participantId: true,
        externalId: true,
        provider: { select: { code: true } },
        participant: { select: { name: true, firstName: true, lastName: true, nationality: true, abbreviation: true, status: true } },
      },
    });
    return rows.map(({ provider, ...row }) => ({ ...row, providerCode: provider.code }));
  }
}

/** The mappings in a lookup's scope: the league's own column, or the league reached by its event or sport, in the same read. */
function mapToMapping(row: {
  id: string;
  participantId: string;
  sportLeagueId: string;
  participantType: ParticipantType;
  providerId: string;
  externalId: string;
  mappedAt: Date;
  createdAt: Date;
  updatedAt: Date;
  provider: { name: string };
}): ParticipantProviderMapping {
  return {
    id: row.id,
    participantId: row.participantId,
    sportLeagueId: row.sportLeagueId,
    participantType: row.participantType,
    providerId: row.providerId,
    providerName: row.provider.name,
    externalId: row.externalId,
    mappedAt: row.mappedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
