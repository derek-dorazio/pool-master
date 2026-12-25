/**
 * Prisma adapter for SportLeagueParticipantRepository port.
 */

import { type Prisma } from '@prisma/client';
import type {
  FedParticipantsAdd,
  FedParticipantsRefresh,
  ParticipantEdit,
  ParticipantFactsWrite,
  ParticipantRanking,
  SportLeagueParticipantRepository,
} from '@poolmaster/shared/db';
import { type ParticipantType, type BackgroundJobRequest, type SportLeagueParticipant, type ParticipantStatus } from '@poolmaster/shared/domain';
import { insertBackgroundJobs } from './prisma-background-job-repository';
import { applyAdminOverrideSyncEffects } from './prisma-admin-override-repository';
import type { RepositoryClient, RepositoryTransactionClient } from '../core/repository-client';
import type { RowLocks } from './row-locks';
import { ourKeysMappingsOfLeague, ourKeysParticipantRows } from './prisma-sync-provider';

export class PrismaSportLeagueParticipantRepository implements SportLeagueParticipantRepository {
  constructor(private readonly prisma: RepositoryClient, private readonly locks: RowLocks) {}

  async findById(id: string): Promise<SportLeagueParticipant | null> {
    const row = await this.prisma.sportLeagueParticipant.findUnique({ where: { id } });
    return row ? mapToSportLeagueParticipant(row) : null;
  }

  async findBySportLeague(sportLeagueId: string): Promise<SportLeagueParticipant[]> {
    const rows = await this.prisma.sportLeagueParticipant.findMany({
      where: { sportLeagueId },
      orderBy: [{ ranking: { sort: 'asc', nulls: 'last' } }, { name: 'asc' }],
    });
    return rows.map(mapToSportLeagueParticipant);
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
      const stored = await tx.sportLeagueParticipant.findMany({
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
        await tx.sportLeagueParticipant.updateMany({ where: { id: { in: ids }, sportLeagueId }, data: participantFactsData({ ranking }) });
      }
    });
  }

  async countBySportLeagues(sportLeagueIds: readonly string[]): Promise<Map<string, number>> {
    const groups = await this.prisma.sportLeagueParticipant.groupBy({
      by: ['sportLeagueId'],
      where: { sportLeagueId: { in: [...sportLeagueIds] } },
      _count: { _all: true },
    });
    const counts = new Map(sportLeagueIds.map((id) => [id, 0]));
    for (const group of groups) counts.set(group.sportLeagueId, group._count._all);
    return counts;
  }

  async findByIds(ids: readonly string[]): Promise<SportLeagueParticipant[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.sportLeagueParticipant.findMany({ where: { id: { in: [...ids] } }, orderBy: { name: 'asc' } });
    return rows.map(mapToSportLeagueParticipant);
  }


  /** A root admin's edit of the columns no feed writes. */
  async edit(id: string, edit: ParticipantEdit, jobs: readonly BackgroundJobRequest[]): Promise<SportLeagueParticipant> {
    const row = await this.prisma.sportLeagueParticipant.update({
      where: { id },
      data: participantFactsData({
        ...(edit.shortName !== undefined && { shortName: edit.shortName }),
        ...(edit.ranking !== undefined && { ranking: edit.ranking }),
      }),
    });
    await insertBackgroundJobs(this.prisma, jobs);
    return mapToSportLeagueParticipant(row);
  }

  /**
   * A participant's own facts as their source writes them (#3285). Any status may follow any
   * (`PARTICIPANT_STATUS_MOVES`), so it is written whatever it was. A feed's write records what it
   * did to the standing overrides it met in the same unit of work.
   */
  async writeFacts({ participantId, values, enterableFacts, jobs }: ParticipantFactsWrite): Promise<void> {
    await this.prisma.sportLeagueParticipant.update({
      where: { id: participantId },
      data: participantFactsData({
        ...(values.name !== undefined && { name: values.name }),
        ...(values.firstName !== undefined && { firstName: values.firstName }),
        ...(values.lastName !== undefined && { lastName: values.lastName }),
        ...(values.nationality !== undefined && { nationality: values.nationality }),
        ...(values.status !== undefined && { status: values.status }),
      }),
    });
    await applyAdminOverrideSyncEffects(this.prisma, enterableFacts.overrideEffects, enterableFacts.at);
    await insertBackgroundJobs(this.prisma, jobs);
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
      await tx.sportLeagueParticipantProviderMapping.deleteMany({ where: { participantId: id } });
      await tx.sportLeagueParticipant.delete({ where: { id } });
      return 0;
    });
  }

  async refreshFedParticipants(refresh: FedParticipantsRefresh): Promise<void> {
    for (const { participantId, values } of refresh.changed) {
      // poolmaster-allow-query-in-loop: the changed participants of one provider feed, each row its own value (waits on #2835)
      await this.prisma.sportLeagueParticipant.update({ where: { id: participantId }, data: participantFactsData(values) });
    }
    // What the values did to the standing overrides of the participants' own facts (#3285), with them.
    await applyAdminOverrideSyncEffects(this.prisma, refresh.enterableFacts.overrideEffects, refresh.enterableFacts.at);
    await insertBackgroundJobs(this.prisma, refresh.jobs);
    // Every mapped participant the feed listed was seen now (#1865), in one statement for the whole field.
    if (refresh.seenMappingIds.length > 0) {
      await this.prisma.sportLeagueParticipantProviderMapping.updateMany({
        where: { id: { in: [...refresh.seenMappingIds] } },
        data: { lastSeenAt: refresh.seenAt },
      });
    }
  }

  async addFedParticipants(add: FedParticipantsAdd, jobs: readonly BackgroundJobRequest[]): Promise<void> {
    if (add.participants.length === 0) return;
    const { sportLeague, seenAt } = add;
    await this.prisma.sportLeagueParticipant.createMany({
      data: add.participants.map(({ participantId, values }) => ({
        id: participantId,
        sportLeagueId: sportLeague.id,
        participantType: sportLeague.participantType,
        ...values,
      })),
    });
    // Each its feed's id, and its own id at every other provider naming our keys the league reads (#3288 slice c3).
    const ourKeys = await ourKeysMappingsOfLeague(this.prisma, sportLeague.id);
    await this.prisma.sportLeagueParticipantProviderMapping.createMany({
      data: add.participants.flatMap(({ participantId, providerRowId, externalId }) => {
        const made = { participantId, sportLeagueId: sportLeague.id, participantType: sportLeague.participantType };
        return [{ ...made, providerId: providerRowId, externalId, lastSeenAt: seenAt }, ...ourKeysParticipantRows(ourKeys, [made], providerRowId)];
      }),
    });
    await insertBackgroundJobs(this.prisma, jobs);
  }
}

export function mapToSportLeagueParticipant(row: {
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
  createdAt: Date;
  updatedAt: Date;
}): SportLeagueParticipant {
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
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * The writes of a participant's row from outside this file (#3160): its status is the feed's or
 * the root admin's word, and `PARTICIPANT_STATUS_MOVES` lets any status follow any, so these take
 * it with the other columns. This file is the one writer of `SportLeagueParticipant` rows.
 */
export function createParticipants(db: RepositoryClient | RepositoryTransactionClient, rows: readonly Prisma.SportLeagueParticipantCreateManyInput[]): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.sportLeagueParticipant.createMany({ data: [...rows] });
}

/** Writes one participant's columns, its status among them when the feed states one; answers the unsent statement. */
export function updateParticipant(db: RepositoryClient | RepositoryTransactionClient, id: string, data: Prisma.SportLeagueParticipantUncheckedUpdateManyInput): Prisma.PrismaPromise<{ id: string }> {
  return db.sportLeagueParticipant.update({ where: { id }, data: participantFactsData(data), select: { id: true } });
}

/**
 * The data of every update of a participant's row, with the one more `version` (#3688) that tells
 * each event's field cache the participant's facts moved. Each write of a `SportLeagueParticipant` row in this
 * file goes through it, so no write can change a fact and leave the version where it was; a new
 * write method passes its data through it too. A caller writes only what changed (the bulk syncs
 * send only the changed rows), so an unchanged participant keeps its version.
 */
function participantFactsData<Data extends Omit<Prisma.SportLeagueParticipantUncheckedUpdateManyInput, 'version'>>(data: Data): Data & { version: { increment: 1 } } {
  return { ...data, version: { increment: 1 } };
}
