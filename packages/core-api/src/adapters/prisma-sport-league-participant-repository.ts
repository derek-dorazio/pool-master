/**
 * Prisma adapter for SportLeagueParticipantRepository port.
 */

import { type Prisma } from '@prisma/client';
import type {
  SportLeaguePageParticipant,
  AdminOverrideSyncEffectWriter,
  BackgroundJobRepository,
  FedParticipantsAdd,
  FedParticipantsRefresh,
  ParticipantEdit,
  ParticipantFactsWrite,
  ParticipantRanking,
  SportLeagueParticipantRepository,
} from '@poolmaster/shared/db';
import { type ParticipantType, type BackgroundJobRequest, type SportLeagueParticipant, type ParticipantStatus } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import type { RowLocks } from './row-locks';
import { ourKeysParticipantRows } from './prisma-sync-provider';

/** What the participants owner's fact writers are handed of other owners, each called in the write's own unit of work. */
export interface ParticipantWriterDeps {
  /** The locks on the participants' and their roster rows. */
  readonly locks: Pick<RowLocks, 'participant' | 'participantsForOverrides' | 'rosterRows' | 'seasonRosterRowsOfPlayers'>;
  /** The job queue owner's write of what follows a change. */
  readonly jobQueue: Pick<BackgroundJobRepository, 'enqueueAll'>;
  /** The admin overrides owner's write of what a feed's values do to the overrides they met. */
  readonly overrideSyncEffects: AdminOverrideSyncEffectWriter;
}

export class PrismaSportLeagueParticipantRepository implements SportLeagueParticipantRepository {
  constructor(private readonly prisma: ClientFor<'participants'>, private readonly deps: ParticipantWriterDeps) {}

  async findById(id: string): Promise<SportLeagueParticipant | null> {
    const row = await this.prisma.sportLeagueParticipant.findUnique({ where: { id } });
    return row ? mapToSportLeagueParticipant(row) : null;
  }

  async findForLeaguePage(sportLeagueId: string): Promise<Array<SportLeaguePageParticipant['participant']>> {
    return this.prisma.sportLeagueParticipant.findMany({
      where: { sportLeagueId },
      select: { id: true, name: true, participantType: true, shortName: true, nationality: true, abbreviation: true, ranking: true, createdAt: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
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
        await tx.sportLeagueParticipant.updateMany({ where: { id: { in: ids }, sportLeagueId }, data: { ranking } });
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

  async findNamesInOrder(ids: readonly string[]): Promise<Array<{ id: string; name: string }>> {
    if (ids.length === 0) return [];
    return this.prisma.sportLeagueParticipant.findMany({ where: { id: { in: [...ids] } }, select: { id: true, name: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }] });
  }

  async findIdsInLeague(sportLeagueId: string, ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.prisma.sportLeagueParticipant.findMany({ where: { sportLeagueId, id: { in: [...new Set(ids)] } }, select: { id: true } });
    return new Set(rows.map((row) => row.id));
  }

  /** A root admin's edit of the columns no feed writes. */
  async edit(id: string, edit: ParticipantEdit, jobs: readonly BackgroundJobRequest[]): Promise<SportLeagueParticipant> {
    const row = await this.prisma.sportLeagueParticipant.update({
      where: { id },
      data: {
        ...(edit.shortName !== undefined && { shortName: edit.shortName }),
        ...(edit.ranking !== undefined && { ranking: edit.ranking }),
      },
    });
    await this.deps.jobQueue.enqueueAll(jobs);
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
      data: {
        ...(values.name !== undefined && { name: values.name }),
        ...(values.firstName !== undefined && { firstName: values.firstName }),
        ...(values.lastName !== undefined && { lastName: values.lastName }),
        ...(values.nationality !== undefined && { nationality: values.nationality }),
        ...(values.status !== undefined && { status: values.status }),
      },
    });
    await this.deps.overrideSyncEffects.applySyncEffects(enterableFacts.overrideEffects, enterableFacts.at);
    await this.deps.jobQueue.enqueueAll(jobs);
  }

  async lockForDelete(id: string): Promise<boolean> {
    // FOR UPDATE conflicts with the FOR KEY SHARE a field row's insert takes on the participant:
    // one added meanwhile either committed first and is counted by the caller, or waits and then fails.
    return this.deps.locks.participant(id);
  }

  async delete(id: string): Promise<void> {
    await this.prisma.sportLeagueParticipantProviderMapping.deleteMany({ where: { participantId: id } });
    await this.prisma.sportLeagueParticipant.delete({ where: { id } });
  }

  async lockForFacts(ids: readonly string[]): Promise<void> {
    await this.deps.locks.participantsForOverrides(ids);
  }

  async refreshFedParticipants(refresh: FedParticipantsRefresh): Promise<void> {
    for (const { participantId, values } of refresh.changed) {
      // poolmaster-allow-query-in-loop: the changed participants of one provider feed, each row its own value (waits on #2835)
      await this.prisma.sportLeagueParticipant.update({ where: { id: participantId }, data: values });
    }
    // What the values did to the standing overrides of the participants' own facts (#3285), with them.
    await this.deps.overrideSyncEffects.applySyncEffects(refresh.enterableFacts.overrideEffects, refresh.enterableFacts.at);
    await this.deps.jobQueue.enqueueAll(refresh.jobs);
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
    const { sportLeague, ourKeysProviderIds, seenAt } = add;
    await this.prisma.sportLeagueParticipant.createMany({
      data: add.participants.map(({ participantId, values }) => ({
        id: participantId,
        sportLeagueId: sportLeague.id,
        participantType: sportLeague.participantType,
        ...values,
      })),
    });
    // Each its feed's id, and its own id at every other provider naming our keys the league reads (#3288 slice c3).
    await this.prisma.sportLeagueParticipantProviderMapping.createMany({
      data: add.participants.flatMap(({ participantId, providerRowId, externalId }) => {
        const made = { participantId, sportLeagueId: sportLeague.id, participantType: sportLeague.participantType };
        return [{ ...made, providerId: providerRowId, externalId, lastSeenAt: seenAt }, ...ourKeysParticipantRows(ourKeysProviderIds, [made], providerRowId)];
      }),
    });
    await this.deps.jobQueue.enqueueAll(jobs);
  }
}

/**
 * Who a row's competitor is (#3993): what a row of an event's field may join up to. Select it as
 * `participant`; read it with `competitorNameOf`.
 * Don't use for: the competitor's ids at a provider (`SportLeagueParticipantProviderMappingRepository`).
 */
export const COMPETITOR_NAME_SELECT = { select: { id: true, name: true, shortName: true } } as const satisfies Prisma.SportLeagueParticipantDefaultArgs;

/** The order rows naming a competitor are listed in: by its name. */
export const COMPETITOR_NAME_ORDER = { participant: { name: 'asc' } } as const;

/** A competitor's id and names, from a row selected with `COMPETITOR_NAME_SELECT`. */
export function competitorNameOf({ shortName, ...row }: Prisma.SportLeagueParticipantGetPayload<typeof COMPETITOR_NAME_SELECT>) {
  return { ...row, shortName: shortName ?? undefined };
}

/**
 * A competitor's own row, for a field row or another row that shows the whole competitor. Select it
 * as `participant`; read it with `mapToSportLeagueParticipant`.
 * Don't use for: only naming the competitor (`COMPETITOR_NAME_SELECT`), or its ids at a provider
 * (`SportLeagueParticipantProviderMappingRepository`).
 */
export const COMPETITOR_SELECT = {
  select: {
    id: true, sportLeagueId: true, ranking: true, name: true, participantType: true, firstName: true, lastName: true,
    shortName: true, nationality: true, abbreviation: true, status: true, createdAt: true, updatedAt: true,
  },
} as const satisfies Prisma.SportLeagueParticipantDefaultArgs;

/** A competitor, from its row or one selected with `COMPETITOR_SELECT`. */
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
export function createParticipants(db: ClientFor<'participants'>, rows: readonly Prisma.SportLeagueParticipantCreateManyInput[]): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.sportLeagueParticipant.createMany({ data: [...rows] });
}

/** Writes one participant's columns, its status among them when the feed states one; answers the unsent statement. */
export function updateParticipant(db: ClientFor<'participants'>, id: string, data: Prisma.SportLeagueParticipantUncheckedUpdateManyInput): Prisma.PrismaPromise<{ id: string }> {
  return db.sportLeagueParticipant.update({ where: { id }, data, select: { id: true } });
}
