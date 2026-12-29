/**
 * Prisma adapter for SportLeagueParticipantProviderMappingRepository port.
 */

import { Prisma } from '@prisma/client';
import type { FedParticipantMapping, ParticipantAtProvider, ParticipantProviderIdRow, ParticipantWithoutProviderId, SportLeagueParticipantProviderMappingRepository } from '@poolmaster/shared/db';
import { ParticipantType, type BackgroundJobRequest, type SportLeagueParticipantProviderMapping, type ProviderCode, type ProviderRowRef } from '@poolmaster/shared/domain';
import { backgroundJobsInsert } from './prisma-background-job-repository';
import { mayFailOnConstraint } from '../core/unit-of-work';
import type { RepositoryClient } from '../core/repository-client';

/** The Provider's name, read with each mapping, which the API returns beside its id. */
const WITH_PROVIDER_NAME = { provider: { select: { name: true } } } as const;

const PARTICIPANT_AT_PROVIDER = { participantId: true, externalId: true } as const satisfies Prisma.SportLeagueParticipantProviderMappingSelect;

/**
 * The mappings of these provider ids to a league's own competitors, in the same statement: a team
 * league's rostered players (#2025) carry feed ids too, and the provider may number a player as it
 * numbers a team.
 */
function competitorsNamedWhere(providerCode: ProviderCode, externalIds: readonly string[]) {
  return {
    provider: { code: providerCode },
    externalId: { in: [...externalIds] },
    OR: Object.values(ParticipantType).map((participantType) => ({ participantType, sportLeague: { participantType } })),
  } satisfies Prisma.SportLeagueParticipantProviderMappingWhereInput;
}

export class PrismaSportLeagueParticipantProviderMappingRepository implements SportLeagueParticipantProviderMappingRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async findWithoutIdAtProviders(sportLeagueId: string, providerIds: readonly string[]): Promise<ParticipantWithoutProviderId[]> {
    const asked = [...new Set(providerIds)];
    const rows = await this.prisma.sportLeagueParticipant.findMany({
      where: { sportLeagueId, OR: asked.map((providerId) => ({ providerMappings: { none: { providerId } } })) },
      // Of the providers asked about, the ones it does hold an id at: what is left is missing.
      select: { id: true, participantType: true, providerMappings: { where: { providerId: { in: asked } }, select: { providerId: true } } },
      orderBy: { id: 'asc' },
    });
    return rows.flatMap(({ id, participantType, providerMappings }) => {
      const held = new Set(providerMappings.map((mapping) => mapping.providerId));
      return asked.filter((providerId) => !held.has(providerId)).map((providerId) => ({ participantId: id, participantType, providerId }));
    });
  }

  async addMissingProviderIds(sportLeagueId: string, rows: readonly ParticipantProviderIdRow[]): Promise<number> {
    if (rows.length === 0) return 0;
    const { count } = await this.prisma.sportLeagueParticipantProviderMapping.createMany({ data: rows.map((row) => ({ ...row, sportLeagueId })), skipDuplicates: true });
    return count;
  }

  async findByParticipant(participantId: string): Promise<SportLeagueParticipantProviderMapping[]> {
    const rows = await this.prisma.sportLeagueParticipantProviderMapping.findMany({
      where: { participantId },
      include: WITH_PROVIDER_NAME,
    });
    return rows.map(mapToMapping);
  }

  async findByExternalIdsOnEvent(sportEventId: string, providerCode: ProviderCode, externalIds: readonly string[]): Promise<ParticipantAtProvider[]> {
    if (externalIds.length === 0) return [];
    return this.prisma.sportLeagueParticipantProviderMapping.findMany({
      where: { ...competitorsNamedWhere(providerCode, externalIds), sportLeague: { seasons: { some: { sportEvents: { some: { id: sportEventId } } } } } },
      select: PARTICIPANT_AT_PROVIDER,
    });
  }

  async findByExternalIdsInLeague(sportLeagueId: string, providerCode: ProviderCode, externalIds: readonly string[]): Promise<ParticipantAtProvider[]> {
    if (externalIds.length === 0) return [];
    return this.prisma.sportLeagueParticipantProviderMapping.findMany({
      where: { ...competitorsNamedWhere(providerCode, externalIds), sportLeagueId },
      select: PARTICIPANT_AT_PROVIDER,
    });
  }

  async findByProviderAndSportLeague(providerId: string, sportLeagueId: string): Promise<SportLeagueParticipantProviderMapping[]> {
    const rows = await this.prisma.sportLeagueParticipantProviderMapping.findMany({
      where: { providerId, sportLeagueId },
      include: WITH_PROVIDER_NAME,
      orderBy: { externalId: 'asc' },
    });
    return rows.map(mapToMapping);
  }

  async findProvider(providerId: string): Promise<ProviderRowRef | null> {
    return this.prisma.provider.findUnique({ where: { id: providerId }, select: { id: true, code: true } });
  }

  async bind(
    mapping: Omit<SportLeagueParticipantProviderMapping, 'id' | 'createdAt' | 'updatedAt' | 'providerName'>,
    jobs: readonly BackgroundJobRequest[] = [],
  ): Promise<SportLeagueParticipantProviderMapping | null> {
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
      const upsert = this.prisma.sportLeagueParticipantProviderMapping.upsert({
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
    const rows = await this.prisma.sportLeagueParticipantProviderMapping.findMany({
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
}): SportLeagueParticipantProviderMapping {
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
