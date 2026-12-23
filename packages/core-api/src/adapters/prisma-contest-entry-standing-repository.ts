/**
 * Prisma adapter for ContestEntryStandingRepository: the frozen entry standing (#246), with the
 * settled total every scoring family stores on the one row (#695).
 */

import { ContestStatus, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type {
  ContestEntrySlotStandingRepository,
  ContestEntrySlotStandingResult,
  ContestEntrySlotStandingWrite,
  ContestEntryStandingRepository,
  ContestEntryStandingResult,
  ContestEntryStandingWrite,
  ContestWinner,
} from '@poolmaster/shared/db';
import { backgroundJobsInsert, insertBackgroundJobs } from './prisma-background-job-repository';
import type { RepositoryClient } from '../core/repository-client';

export class PrismaContestEntryStandingRepository implements ContestEntryStandingRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async findByContest(contestId: string): Promise<ContestEntryStandingResult[]> {
    const rows = await this.prisma.contestEntryStanding.findMany({
      where: { contestId },
      orderBy: [{ position: { sort: 'asc', nulls: 'last' } }, { contestEntryId: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      contestId: row.contestId,
      contestEntryId: row.contestEntryId,
      position: row.position,
      displayPosition: row.displayPosition,
      scoredPickCount: row.scoredPickCount,
      asOf: row.asOf,
      settledAt: row.settledAt,
      totalScore: row.totalScore,
    }));
  }

  countFinishedPlacesOfSquad(squadId: string): Promise<number> {
    return this.prisma.contestEntryStanding.count({
      where: { contestEntry: { squadId }, contest: { status: ContestStatus.COMPLETED }, position: { not: null } },
    });
  }

  async findWinnersByContests(contestIds: readonly string[]): Promise<ContestWinner[]> {
    if (contestIds.length === 0) return [];
    const rows = await this.prisma.contestEntryStanding.findMany({
      where: { contestId: { in: [...new Set(contestIds)] }, position: 1 },
      select: { contestId: true, contestEntry: { select: { name: true } } },
      orderBy: [{ contestId: 'asc' }, { contestEntry: { entryNumber: 'asc' } }, { contestEntry: { name: 'asc' } }],
    });
    return rows.map((row) => ({ contestId: row.contestId, entryName: row.contestEntry.name }));
  }

  async upsertMany(contestId: string, writes: readonly ContestEntryStandingWrite[]): Promise<void> {
    assertOfContest(contestId, writes);
    if (writes.length === 0) return;
    const stored = new Map((await this.prisma.contestEntryStanding.findMany({ where: { contestId } }))
      .map((row) => [row.contestEntryId, row]));
    const { creates, updates } = planStandingWrites(writes, (write) => stored.get(write.contestEntryId));
    if (creates.length === 0 && updates.length === 0) return;
    // Skipping duplicates keeps two settlements of the event at once safe, as the per-row upsert's
    // ON CONFLICT was: both read no row, and both would create the same frozen standing.
    await this.prisma.$transaction([
      ...updates.map(({ id, write: { contestEntryId: _entry, ...standing } }) =>
        // poolmaster-allow-query-in-loop: only the changed rows, sent together in one transaction (#1172), each row its own value (waits on #2837)
        this.prisma.contestEntryStanding.update({ where: { id }, data: standing })),
      ...(creates.length > 0 ? [this.prisma.contestEntryStanding.createMany({ data: creates, skipDuplicates: true })] : []),
    ]);
  }
}

/** Prisma adapter for the per-slot entry standing (#713, #2016), the same columns narrowed to a covered slot. */
export class PrismaContestEntrySlotStandingRepository implements ContestEntrySlotStandingRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  findByContest(contestId: string): Promise<ContestEntrySlotStandingResult[]> {
    return this.findByContests([contestId]);
  }

  async findByContests(contestIds: readonly string[]): Promise<ContestEntrySlotStandingResult[]> {
    if (contestIds.length === 0) return [];
    const rows = await this.prisma.contestEntrySlotStanding.findMany({
      where: { contestId: { in: [...contestIds] } },
      orderBy: [{ contestId: 'asc' }, { contestSeasonSlotId: 'asc' }, { position: { sort: 'asc', nulls: 'last' } }, { contestEntryId: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      contestId: row.contestId,
      contestEntryId: row.contestEntryId,
      contestSeasonSlotId: row.contestSeasonSlotId,
      position: row.position,
      displayPosition: row.displayPosition,
      scoredPickCount: row.scoredPickCount,
      asOf: row.asOf,
      settledAt: row.settledAt,
      totalScore: row.totalScore,
    }));
  }

  async findSlotsSettled(slots: readonly { contestId: string; contestSeasonSlotId: string }[]): Promise<Set<string>> {
    if (slots.length === 0) return new Set();
    const rows = await this.prisma.contestEntrySlotStanding.findMany({
      where: {
        contestId: { in: [...new Set(slots.map((slot) => slot.contestId))] },
        contestSeasonSlotId: { in: [...new Set(slots.map((slot) => slot.contestSeasonSlotId))] },
      },
      distinct: ['contestSeasonSlotId'],
      select: { contestSeasonSlotId: true },
    });
    return new Set(rows.map((row) => row.contestSeasonSlotId));
  }

  async upsertMany(contestId: string, writes: readonly ContestEntrySlotStandingWrite[], jobs: readonly BackgroundJobRequest[]): Promise<void> {
    assertOfContest(contestId, writes);
    // With no row to write, the jobs are the only write: one insert needs no transaction.
    if (writes.length === 0) {
      await insertBackgroundJobs(this.prisma, jobs);
      return;
    }
    const keyOf = (standing: { contestEntryId: string; contestSeasonSlotId: string }) => `${standing.contestEntryId}:${standing.contestSeasonSlotId}`;
    const stored = new Map((await this.prisma.contestEntrySlotStanding.findMany({
      where: { contestId, contestSeasonSlotId: { in: [...new Set(writes.map((write) => write.contestSeasonSlotId))] } },
    })).map((row) => [keyOf(row), row]));
    const { creates, updates } = planStandingWrites(writes, (write) => stored.get(keyOf(write)));
    // Each written slot's standings are replaced: an entry the write leaves out (a corrected
    // result put it out before that week) has no row left in that slot.
    const written = new Set(writes.map(keyOf));
    const staleIds = [...stored.entries()].filter(([key]) => !written.has(key)).map(([, row]) => row.id);
    if (creates.length === 0 && updates.length === 0 && staleIds.length === 0) {
      await insertBackgroundJobs(this.prisma, jobs);
      return;
    }
    await this.prisma.$transaction([
      ...(staleIds.length > 0 ? [this.prisma.contestEntrySlotStanding.deleteMany({ where: { id: { in: staleIds } } })] : []),
      ...updates.map(({ id, write: { contestEntryId: _entry, contestSeasonSlotId: _slot, ...standing } }) =>
        // poolmaster-allow-query-in-loop: only the changed rows, sent together in one transaction (#1172), each row its own value (waits on #2837)
        this.prisma.contestEntrySlotStanding.update({ where: { id }, data: standing })),
      ...(creates.length > 0 ? [this.prisma.contestEntrySlotStanding.createMany({ data: creates, skipDuplicates: true })] : []),
      ...(jobs.length > 0 ? [backgroundJobsInsert(this.prisma, jobs)] : []),
    ]);
  }
}

/** What a standing's settlement sets, compared to tell whether a write changes the stored row. */
const SETTLED_FIELDS = [
  'position',
  'displayPosition',
  'scoredPickCount',
  'asOf',
  'settledAt',
  'totalScore',
] as const satisfies readonly (keyof ContestEntryStandingWrite)[];

type SettledFields = Pick<ContestEntryStandingWrite, (typeof SETTLED_FIELDS)[number]>;

/** The writes to create, and the stored rows each changed write updates; an unchanged write is left out. */
function planStandingWrites<W extends SettledFields>(
  writes: readonly W[],
  storedOf: (write: W) => (SettledFields & { id: string }) | undefined,
): { creates: W[]; updates: Array<{ id: string; write: W }> } {
  const creates: W[] = [];
  const updates: Array<{ id: string; write: W }> = [];
  for (const write of writes) {
    const stored = storedOf(write);
    if (!stored) creates.push(write);
    else if (!SETTLED_FIELDS.every((field) => sameValue(stored[field], write[field]))) updates.push({ id: stored.id, write });
  }
  return { creates, updates };
}

function sameValue(stored: SettledFields[keyof SettledFields], written: SettledFields[keyof SettledFields]): boolean {
  return stored instanceof Date && written instanceof Date ? stored.getTime() === written.getTime() : stored === written;
}

function assertOfContest(contestId: string, writes: readonly { contestId: string }[]): void {
  const stray = writes.find((write) => write.contestId !== contestId);
  if (stray) throw new Error(`A standing of contest ${stray.contestId} was written with contest ${contestId}'s`);
}
