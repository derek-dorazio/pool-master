/**
 * Prisma adapter for ParticipantRepository port.
 */

import { Prisma } from '@prisma/client';
import type {
  FedParticipantsAdd,
  FedParticipantsRefresh,
  ParticipantEdit,
  ParticipantFactsWrite,
  ParticipantFeedId,
  ParticipantRanking,
  ParticipantRepository,
  ParticipantSearchFilters,
} from '@poolmaster/shared/db';
import { ParticipantType, type BackgroundJobRequest, type Participant, type ParticipantStatus } from '@poolmaster/shared/domain';
import { backgroundJobsInsert, insertBackgroundJobs } from './prisma-background-job-repository';
import { applyAdminOverrideSyncEffects } from './prisma-admin-override-repository';
import { mayFailOnConstraint } from '../core/unit-of-work';
import type { RepositoryClient, RepositoryTransactionClient } from '../core/repository-client';
import type { RowLocks } from './row-locks';
import { ourKeysMappingsOfLeague, ourKeysParticipantRows } from './prisma-sync-provider';

export class PrismaParticipantRepository implements ParticipantRepository {
  constructor(private readonly prisma: RepositoryClient, private readonly locks: RowLocks) {}

  async findById(id: string): Promise<Participant | null> {
    const row = await this.prisma.participant.findUnique({ where: { id } });
    return row ? mapToParticipant(row) : null;
  }

  async search(query: string, filters: ParticipantSearchFilters): Promise<Participant[]> {
    const where: Prisma.ParticipantWhereInput = {
      ...(filters.sportLeagueId && { sportLeagueId: filters.sportLeagueId }),
    };
    if (!query.trim()) {
      const rows = await this.prisma.participant.findMany({ where, orderBy: { name: 'asc' } });
      return rows.map(mapToParticipant);
    }

    // Full-text search on name fields, each with its trigram index.
    const matches = await this.prisma.participant.findMany({
      where: {
        ...where,
        OR: [
          { name: { contains: query, mode: 'insensitive' } },
          { firstName: { contains: query, mode: 'insensitive' } },
          { lastName: { contains: query, mode: 'insensitive' } },
          { shortName: { contains: query, mode: 'insensitive' } },
          { abbreviation: { contains: query, mode: 'insensitive' } },
        ],
      },
      orderBy: { name: 'asc' },
    });
    // A player is also found by their team on their league's current Season's roster (#2025): the
    // teams' rows in their league's current Season (#2337) with those rows' players, by the Season
    // team index, then those players. A few more statements, only when a team matched.
    const teamsByLeague = new Map<string, string[]>();
    for (const team of matches) {
      if (team.participantType !== ParticipantType.TEAM) continue;
      teamsByLeague.set(team.sportLeagueId, [...(teamsByLeague.get(team.sportLeagueId) ?? []), team.id]);
    }
    if (teamsByLeague.size === 0) return matches.map(mapToParticipant);
    const seasonTeams = await this.prisma.sportLeagueSeasonTeam.findMany({
      // By league and team, so the Season team list's team index serves it.
      where: { OR: [...teamsByLeague].map(([sportLeagueId, teamIds]) => ({ sportLeagueId, participantId: { in: teamIds } })), season: { currentOf: { isNot: null } } },
      select: { rosterRows: { select: { participantId: true } } },
    });
    const found = new Set(matches.map((participant) => participant.id));
    const playerIds = [...new Set(seasonTeams.flatMap((team) => team.rosterRows.map((row) => row.participantId)))].filter((id) => !found.has(id));
    if (playerIds.length === 0) return matches.map(mapToParticipant);
    const players = await this.prisma.participant.findMany({ where: { ...where, id: { in: playerIds } } });
    return [...matches, ...players]
      .sort((left, right) => left.name.localeCompare(right.name))
      .map(mapToParticipant);
  }

  async findBySportLeague(sportLeagueId: string, testData = false): Promise<Participant[]> {
    const rows = await this.prisma.participant.findMany({
      // The roster holds no test participant (#2096); a test event's field picks from the test ones.
      where: { sportLeagueId, isTestData: testData },
      orderBy: [{ ranking: { sort: 'asc', nulls: 'last' } }, { name: 'asc' }],
    });
    return rows.map(mapToParticipant);
  }

  async findFieldCandidates(input: { sportLeagueId: string; sportLeagueSeasonId: string; testData: boolean }): Promise<Participant[]> {
    const rows = await this.prisma.participant.findMany({
      // A player the Season's roster holds at a position no field picks is the league's, but no field's (#3715).
      where: {
        sportLeagueId: input.sportLeagueId,
        isTestData: input.testData,
        rosterRows: { none: { sportLeagueSeasonId: input.sportLeagueSeasonId, position: { isFieldEligible: false } } },
      },
      orderBy: [{ ranking: { sort: 'asc', nulls: 'last' } }, { name: 'asc' }],
    });
    return rows.map(mapToParticipant);
  }

  /**
   * Writes only the rankings that change, one update per ranking value, in one transaction (#3122,
   * as the participants grid save does, #1308). Scoped to the sport league so a participant of
   * another league is never re-ranked: a ranking for one is an error, read before anything is
   * written, and leaves every ranking as it was.
   */
  async updateRankings(sportLeagueId: string, rankings: readonly ParticipantRanking[]): Promise<void> {
    // A participant ranked twice keeps the later ranking, as two updates in a row would leave it.
    const latest = new Map(rankings.map((entry) => [entry.participantId, entry.ranking]));
    if (latest.size === 0) return;
    await this.prisma.$transaction(async (tx) => {
      const stored = await tx.participant.findMany({
        where: { id: { in: [...latest.keys()] }, sportLeagueId },
        select: { id: true, ranking: true },
      });
      if (stored.length !== latest.size) {
        throw new Error(`Only ${stored.length} of the ${latest.size} participants to rank are in sport league ${sportLeagueId}.`);
      }
      const current = new Map(stored.map((row) => [row.id, row.ranking]));
      const idsByRanking = new Map<number | null, string[]>();
      for (const [id, ranking] of latest) {
        if (current.get(id) === ranking) continue;
        idsByRanking.set(ranking, [...(idsByRanking.get(ranking) ?? []), id]);
      }
      for (const [ranking, ids] of idsByRanking) {
        // poolmaster-allow-query-in-loop: one update per changed ranking value, in one transaction; different values per row in one statement need the Prisma upgrade (waits on #2837)
        await tx.participant.updateMany({ where: { id: { in: ids }, sportLeagueId }, data: { ranking } });
      }
    });
  }

  async countBySportLeagues(sportLeagueIds: readonly string[]): Promise<Map<string, number>> {
    const groups = await this.prisma.participant.groupBy({
      by: ['sportLeagueId'],
      where: { sportLeagueId: { in: [...sportLeagueIds] }, isTestData: false },
      _count: { _all: true },
    });
    const counts = new Map(sportLeagueIds.map((id) => [id, 0]));
    for (const group of groups) counts.set(group.sportLeagueId, group._count._all);
    return counts;
  }

  async findByIds(ids: readonly string[]): Promise<Participant[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.participant.findMany({ where: { id: { in: [...ids] } }, orderBy: { name: 'asc' } });
    return rows.map(mapToParticipant);
  }

  async create(participant: Omit<Participant, 'id' | 'createdAt' | 'updatedAt'>): Promise<Participant> {
    const row = await this.prisma.participant.create({ data: toParticipantCreateData(participant) });
    return mapToParticipant(row);
  }


  async createWithProviderMapping(
    participant: Omit<Participant, 'id' | 'createdAt' | 'updatedAt'>,
    feedId: ParticipantFeedId,
    jobs: readonly BackgroundJobRequest[] = [],
  ): Promise<Participant | null> {
    try {
      const row = await mayFailOnConstraint(() => this.prisma.$transaction(async (tx) => {
        const created = await tx.participant.create({ data: toParticipantCreateData(participant) });
        const made = { participantId: created.id, sportLeagueId: participant.sportLeagueId, participantType: participant.participantType };
        // Its feed's id, and its own id at every other provider naming our keys the league reads (#3288 slice c3).
        await tx.participantProviderMapping.createMany({
          data: [
            { ...made, providerId: feedId.providerId, externalId: feedId.externalId },
            ...ourKeysParticipantRows(await ourKeysMappingsOfLeague(tx, participant.sportLeagueId), [made], feedId.providerId),
          ],
        });
        if (jobs.length > 0) await backgroundJobsInsert(tx, jobs);
        return created;
      }));
      return mapToParticipant(row);
    } catch (error) {
      // P2002: another participant of the league already holds the feed id.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return null;
      throw error;
    }
  }

  /** A root admin's edit of the columns no feed writes. */
  async edit(id: string, edit: ParticipantEdit): Promise<Participant> {
    const row = await this.prisma.participant.update({
      where: { id },
      data: {
        ...(edit.shortName !== undefined && { shortName: edit.shortName }),
        ...(edit.ranking !== undefined && { ranking: edit.ranking }),
      },
    });
    return mapToParticipant(row);
  }

  /**
   * A participant's own facts as their source writes them (#3285). Any status may follow any
   * (`PARTICIPANT_STATUS_MOVES`), so it is written whatever it was. A feed's write records what it
   * did to the standing overrides it met in the same unit of work.
   */
  async writeFacts({ participantId, values, enterableFacts }: ParticipantFactsWrite): Promise<void> {
    await this.prisma.participant.update({
      where: { id: participantId },
      data: {
        ...(values.name !== undefined && { name: values.name }),
        ...(values.firstName !== undefined && { firstName: values.firstName }),
        ...(values.lastName !== undefined && { lastName: values.lastName }),
        ...(values.nationality !== undefined && { nationality: values.nationality }),
        ...(values.status !== undefined && { status: values.status }),
      },
    });
    await applyAdminOverrideSyncEffects(this.prisma, enterableFacts.overrideEffects, enterableFacts.at);
  }

  async deleteUnlessOnAField(id: string): Promise<number | null> {
    return this.prisma.$transaction(async (tx) => {
      // FOR UPDATE conflicts with the FOR KEY SHARE a field row's insert takes on the participant:
      // one added meanwhile either committed first and is counted, or waits and then fails.
      if (!(await this.locks.participant(id))) return null;
      const fieldEntries = await tx.sportEventParticipant.count({ where: { participantId: id } });
      if (fieldEntries > 0) return fieldEntries;
      // The overrides of the participant's own facts removed first as a named step (#3285): their
      // key refuses the delete otherwise. Their findings go with them.
      await tx.adminOverride.deleteMany({ where: { participantId: id } });
      // So are its box score stats' overrides (#3284): their key refuses the cascade to its stat rows.
      await tx.adminOverride.deleteMany({ where: { playerStat: { player: { id } } } });
      await tx.participantProviderMapping.deleteMany({ where: { participantId: id } });
      await tx.participant.delete({ where: { id } });
      return 0;
    });
  }

  async refreshFedParticipants(refresh: FedParticipantsRefresh): Promise<void> {
    for (const { participantId, values } of refresh.changed) {
      // poolmaster-allow-query-in-loop: the changed participants of one provider feed, each row its own value (waits on #2835)
      await this.prisma.participant.update({ where: { id: participantId }, data: values });
    }
    // What the values did to the standing overrides of the participants' own facts (#3285), with them.
    await applyAdminOverrideSyncEffects(this.prisma, refresh.enterableFacts.overrideEffects, refresh.enterableFacts.at);
    // Every mapped participant the feed listed was seen now (#1865), in one statement for the whole field.
    if (refresh.seenMappingIds.length > 0) {
      await this.prisma.participantProviderMapping.updateMany({
        where: { id: { in: [...refresh.seenMappingIds] } },
        data: { lastSeenAt: refresh.seenAt },
      });
    }
  }

  async addFedParticipants(add: FedParticipantsAdd, jobs: readonly BackgroundJobRequest[]): Promise<void> {
    if (add.participants.length === 0) return;
    const { sportLeague, seenAt } = add;
    await this.prisma.participant.createMany({
      data: add.participants.map(({ participantId, values }) => ({
        id: participantId,
        sportLeagueId: sportLeague.id,
        participantType: sportLeague.participantType,
        ...values,
      })),
    });
    // Each its feed's id, and its own id at every other provider naming our keys the league reads (#3288 slice c3).
    const ourKeys = await ourKeysMappingsOfLeague(this.prisma, sportLeague.id);
    await this.prisma.participantProviderMapping.createMany({
      data: add.participants.flatMap(({ participantId, providerRowId, externalId }) => {
        const made = { participantId, sportLeagueId: sportLeague.id, participantType: sportLeague.participantType };
        return [{ ...made, providerId: providerRowId, externalId, lastSeenAt: seenAt }, ...ourKeysParticipantRows(ourKeys, [made], providerRowId)];
      }),
    });
    await insertBackgroundJobs(this.prisma, jobs);
  }
}

export function mapToParticipant(row: {
  id: string;
  sportLeagueId: string;
  ranking: number | null;
  name: string;
  participantType: ParticipantType;
  firstName: string | null;
  lastName: string | null;
  shortName: string | null;
  nationality: string | null;
  abbreviation: string | null;
  status: ParticipantStatus;
  isTestData: boolean;
  createdAt: Date;
  updatedAt: Date;
}): Participant {
  return {
    id: row.id,
    sportLeagueId: row.sportLeagueId,
    ranking: row.ranking,
    name: row.name,
    participantType: row.participantType,
    firstName: row.firstName ?? undefined,
    lastName: row.lastName ?? undefined,
    shortName: row.shortName ?? undefined,
    nationality: row.nationality ?? undefined,
    abbreviation: row.abbreviation ?? undefined,
    status: row.status,
    isTestData: row.isTestData,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * The writes of a participant's row from outside this file (#3160): its status is the feed's or
 * the root admin's word, and `PARTICIPANT_STATUS_MOVES` lets any status follow any, so these take
 * it with the other columns. This file is the one writer of `Participant` rows.
 */
export function createParticipants(db: RepositoryClient | RepositoryTransactionClient, rows: readonly Prisma.ParticipantCreateManyInput[]): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.participant.createMany({ data: [...rows] });
}

/** Writes one participant's columns, its status among them when the feed states one; answers the unsent statement. */
export function updateParticipant(db: RepositoryClient | RepositoryTransactionClient, id: string, data: Prisma.ParticipantUncheckedUpdateManyInput): Prisma.PrismaPromise<{ id: string }> {
  return db.participant.update({ where: { id }, data, select: { id: true } });
}

function toParticipantCreateData(participant: Omit<Participant, 'id' | 'createdAt' | 'updatedAt'>): Prisma.ParticipantCreateManyInput {
  return {
    sportLeagueId: participant.sportLeagueId,
    ranking: participant.ranking,
    name: participant.name,
    participantType: participant.participantType,
    firstName: participant.firstName ?? null,
    lastName: participant.lastName ?? null,
    shortName: participant.shortName ?? null,
    nationality: participant.nationality ?? null,
    abbreviation: participant.abbreviation ?? null,
    status: participant.status,
    isTestData: participant.isTestData,
  };
}
