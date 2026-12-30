/**
 * Prisma adapter for SportLeagueParticipantProviderMappingRepository port.
 */

import { Prisma } from '@prisma/client';
import type { BackgroundJobRepository, FedParticipantMapping, ParticipantAtProvider, ParticipantProviderIdRow, ParticipantWithoutProviderId, ShownProviderId, SportLeagueParticipantProviderMappingRepository } from '@poolmaster/shared/db';
import { ParticipantType, type BackgroundJobRequest, type SportLeagueParticipantProviderMapping, type ProviderCode } from '@poolmaster/shared/domain';
import { mayFailOnConstraint } from '../core/unit-of-work';
import type { ClientFor } from '../composition/model-owners';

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
  constructor(
    private readonly prisma: ClientFor<'participants'>,
    private readonly jobQueue: Pick<BackgroundJobRepository, 'enqueueAll'>,
  ) {}

  async findShownIdsOfLeague(sportLeagueId: string): Promise<ReadonlyMap<string, ShownProviderId>> {
    return this.shownIds({ sportLeagueId });
  }

  async findShownIds(sportLeagueId: string, participantIds: readonly string[]): Promise<ReadonlyMap<string, ShownProviderId>> {
    return participantIds.length === 0 ? new Map() : this.shownIds({ sportLeagueId, participantId: { in: [...participantIds] } });
  }

  /** Oldest made first, so the latest made of a participant's ids is the one kept. */
  private async shownIds(where: Prisma.SportLeagueParticipantProviderMappingWhereInput): Promise<ReadonlyMap<string, ShownProviderId>> {
    const mappings = await this.prisma.sportLeagueParticipantProviderMapping.findMany({ where, select: { participantId: true, externalId: true, lastSeenAt: true }, orderBy: [{ mappedAt: 'asc' }, { id: 'desc' }] });
    return new Map(mappings.map(({ participantId, ...shown }) => [participantId, shown]));
  }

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

  async findTeamFeedIds(participantIds: readonly string[], sportLeagueProviderMappingId: string): Promise<ReadonlyMap<string, string>> {
    // The lowest id last, so it is the one kept.
    return new Map((await this.findEveryTeamFeedId(participantIds, sportLeagueProviderMappingId)).map((row) => [row.participantId, row.externalId]));
  }

  async findFeedIdsInLeague(providerCode: ProviderCode, sportLeagueId: string, participantIds: readonly string[]): Promise<Array<{ participantId: string; externalId: string }>> {
    if (participantIds.length === 0) return [];
    return this.prisma.sportLeagueParticipantProviderMapping.findMany({
      where: { provider: { code: providerCode }, sportLeagueId, participantId: { in: [...new Set(participantIds)] } },
      select: { participantId: true, externalId: true },
      orderBy: { externalId: 'asc' },
    });
  }

  async findFeedIdOfEach(providerCode: ProviderCode, participantIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (participantIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueParticipantProviderMapping.findMany({
      where: { provider: { code: providerCode }, participantId: { in: [...new Set(participantIds)] } },
      select: { participantId: true, externalId: true },
      orderBy: { externalId: 'desc' },
    });
    // The lowest id last, so it is the one kept.
    return new Map(rows.map((row) => [row.participantId, row.externalId]));
  }

  async findEveryTeamFeedId(participantIds: readonly string[], sportLeagueProviderMappingId: string): Promise<Array<{ participantId: string; externalId: string }>> {
    if (participantIds.length === 0) return [];
    return this.prisma.sportLeagueParticipantProviderMapping.findMany({
      where: {
        participantId: { in: [...new Set(participantIds)] },
        participantType: ParticipantType.TEAM,
        provider: { leagues: { some: { sportLeagues: { some: { id: sportLeagueProviderMappingId } } } } },
      },
      select: { participantId: true, externalId: true },
      orderBy: { externalId: 'desc' },
    });
  }

  async findTeamsOfFeedIds({ sportLeagueId, sportLeagueProviderMappingId }: { sportLeagueId: string; sportLeagueProviderMappingId: string }, externalIds: readonly string[]): Promise<Array<{ externalId: string; participantId: string; name: string }>> {
    if (externalIds.length === 0) return [];
    const rows = await this.prisma.sportLeagueParticipantProviderMapping.findMany({
      relationLoadStrategy: 'join',
      where: {
        sportLeagueId,
        externalId: { in: [...new Set(externalIds)] },
        participantType: ParticipantType.TEAM,
        provider: { leagues: { some: { sportLeagues: { some: { id: sportLeagueProviderMappingId } } } } },
      },
      select: { externalId: true, participantId: true, participant: { select: { name: true } } },
    });
    return rows.map(({ participant, ...row }) => ({ ...row, name: participant.name }));
  }

  async hasMapping(participantId: string): Promise<boolean> {
    return (await this.prisma.sportLeagueParticipantProviderMapping.findFirst({ where: { participantId }, select: { id: true } })) !== null;
  }

  async findByParticipant(participantId: string): Promise<SportLeagueParticipantProviderMapping[]> {
    const rows = await this.prisma.sportLeagueParticipantProviderMapping.findMany({ where: { participantId } });
    return rows.map(mapToMapping);
  }

  async findOfKindInLeague({ sportLeagueId, providerCode, participantType, externalIds }: { sportLeagueId: string; providerCode: ProviderCode; participantType: ParticipantType; externalIds: readonly string[] }): Promise<ReadonlyMap<string, string>> {
    if (externalIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueParticipantProviderMapping.findMany({
      where: { sportLeagueId, provider: { code: providerCode }, participantType, externalId: { in: [...new Set(externalIds)] } },
      select: PARTICIPANT_AT_PROVIDER,
    });
    return new Map(rows.map((row) => [row.externalId, row.participantId]));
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
      orderBy: { externalId: 'asc' },
    });
    return rows.map(mapToMapping);
  }

  async bind(
    mapping: Omit<SportLeagueParticipantProviderMapping, 'id' | 'createdAt' | 'updatedAt'>,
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
      const row = await mayFailOnConstraint(() => this.prisma.sportLeagueParticipantProviderMapping.upsert({
        where: { providerId_externalId_sportLeagueId_participantType: identity },
        create: { ...binding, ...identity },
        update: binding,
      }));
      await this.jobQueue.enqueueAll(jobs);
      return mapToMapping(row);
    } catch (error) {
      // P2003: the provider id names no Provider row (the participant was read by the caller).
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') return null;
      throw error;
    }
  }

  async findFedMappings(sportLeague: { id: string; participantType: ParticipantType }, externalIdsByProviderId: ReadonlyMap<string, readonly string[]>): Promise<FedParticipantMapping[]> {
    if (externalIdsByProviderId.size === 0) return [];
    return this.prisma.sportLeagueParticipantProviderMapping.findMany({
      where: {
        sportLeagueId: sportLeague.id,
        participantType: sportLeague.participantType,
        OR: [...externalIdsByProviderId].map(([providerId, externalIds]) => ({ providerId, externalId: { in: [...externalIds] } })),
      },
      select: { id: true, participantId: true, providerId: true, externalId: true },
    });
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
}): SportLeagueParticipantProviderMapping {
  return {
    id: row.id,
    participantId: row.participantId,
    sportLeagueId: row.sportLeagueId,
    participantType: row.participantType,
    providerId: row.providerId,
    externalId: row.externalId,
    mappedAt: row.mappedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
