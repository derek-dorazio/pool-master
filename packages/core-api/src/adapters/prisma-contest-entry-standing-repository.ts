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
  SettledSlot,
} from '@poolmaster/shared/db';
import { RosterPickPool } from '@poolmaster/shared/db';
import { insertBackgroundJobs } from './prisma-background-job-repository';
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
      correctPickCount: row.correctPickCount,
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
    // Each stored standing with its champion pick (#3969), so an unchanged write writes nothing.
    const stored = new Map((await this.prisma.contestEntryStanding.findMany({ where: { contestId }, include: { bracket: { select: { championPredictionId: true } } } }))
      .map((row) => [row.contestEntryId, row]));
    const { creates, updates } = planStandingWrites(writes, (write) => stored.get(write.contestEntryId));
    const survivors = writes.flatMap((write) => (write.survivor === null ? [] : [{ contestEntryId: write.contestEntryId, ...write.survivor }]));
    // The contest's champion rows are replaced whole with its standings, by none when no entry has
    // a pick on the final any more (#3969): a stored row the writes no longer name goes, and a row
    // that stays as it was is left alone.
    const champions = new Map(writes.flatMap((write) => (write.bracket === null ? [] : [[write.contestEntryId, write.bracket.championPredictionId] as const])));
    const staleChampionStandingIds = [...stored.values()]
      .filter((row) => row.bracket !== null && champions.get(row.contestEntryId) !== row.bracket.championPredictionId)
      .map((row) => row.id);
    const newChampions = [...champions].filter(([contestEntryId, championPredictionId]) => stored.get(contestEntryId)?.bracket?.championPredictionId !== championPredictionId);
    const formatRows = survivors.length > 0 || newChampions.length > 0;
    if (creates.length === 0 && updates.length === 0 && !formatRows && staleChampionStandingIds.length === 0) return;
    await this.prisma.$transaction(async (tx) => {
      if (staleChampionStandingIds.length > 0) await tx.contestEntryBracketStanding.deleteMany({ where: { contestId, contestEntryStandingId: { in: staleChampionStandingIds } } });
      if (creates.length > 0 || updates.length > 0) {
        // Skipping duplicates keeps two settlements of the event at once safe, as the per-row upsert's
        // ON CONFLICT was: both read no row, and both would create the same frozen standing.
        await Promise.all(updates.map(({ id, write: { contestEntryId: _entry, survivor: _survivor, bracket: _bracket, ...standing } }) =>
          // poolmaster-allow-query-in-loop: only the changed rows, sent together in one transaction (#1172), each row its own value (waits on #2837)
          tx.contestEntryStanding.update({ where: { id }, data: standing })));
        if (creates.length > 0) await tx.contestEntryStanding.createMany({ data: creates.map(({ survivor: _survivor, bracket: _bracket, ...standing }) => standing), skipDuplicates: true });
      }
      if (!formatRows) return;
      // A format's own season rows are replaced whole with the standings they belong to (#3969).
      const idOf = new Map((await tx.contestEntryStanding.findMany({ where: { contestId }, select: { id: true, contestEntryId: true } }))
        .map((row) => [row.contestEntryId, row.id]));
      if (survivors.length > 0) {
        await tx.contestEntrySurvivorStanding.deleteMany({ where: { contestId } });
        await tx.contestEntrySurvivorStanding.createMany({
          data: survivors.map(({ contestEntryId, weeksSurvived, outContestSeasonSlotId }) => ({
            contestEntryStandingId: standingIdOf(idOf, contestEntryId),
            contestId,
            weeksSurvived,
            outContestSeasonSlotId,
          })),
        });
      }
      if (newChampions.length > 0) {
        await tx.contestEntryBracketStanding.createMany({
          data: newChampions.map(([contestEntryId, championPredictionId]) => ({ contestEntryStandingId: standingIdOf(idOf, contestEntryId), contestId, championPredictionId })),
        });
      }
    });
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
      correctPickCount: row.correctPickCount,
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

  async upsertMany(contestId: string, contestSeasonSlotIds: readonly string[], writes: readonly ContestEntrySlotStandingWrite[], jobs: readonly BackgroundJobRequest[]): Promise<void> {
    assertOfContest(contestId, writes);
    const slotIds = [...new Set(contestSeasonSlotIds)];
    const outside = writes.find((write) => !slotIds.includes(write.contestSeasonSlotId));
    if (outside !== undefined) throw new Error(`A slot standing of slot ${outside.contestSeasonSlotId} was written, but that slot is not one being replaced`);
    // With no slot to replace, the jobs are the only write: one insert needs no transaction.
    if (slotIds.length === 0) {
      await insertBackgroundJobs(this.prisma, jobs);
      return;
    }
    const keyOf = (standing: { contestEntryId: string; contestSeasonSlotId: string }) => `${standing.contestEntryId}:${standing.contestSeasonSlotId}`;
    const stored = new Map((await this.prisma.contestEntrySlotStanding.findMany({
      where: { contestId, contestSeasonSlotId: { in: slotIds } },
    })).map((row) => [keyOf(row), row]));
    const { creates, updates } = planStandingWrites(writes, (write) => stored.get(keyOf(write)));
    // Each named slot's standings are replaced: an entry the write leaves out (a corrected
    // result put it out before that week) has no row left in that slot, even when none is written.
    const written = new Set(writes.map(keyOf));
    const staleIds = [...stored.entries()].filter(([key]) => !written.has(key)).map(([, row]) => row.id);
    const survivors = writes.flatMap((write) => (write.survivor === null ? [] : [{ key: keyOf(write), ...write.survivor }]));
    const rosters = writes.flatMap((write) => (write.rosterPicks === null ? [] : [{ key: keyOf(write), ...write.rosterPicks }]));
    if (creates.length === 0 && updates.length === 0 && staleIds.length === 0 && survivors.length === 0 && rosters.length === 0) {
      await insertBackgroundJobs(this.prisma, jobs);
      return;
    }
    await this.prisma.$transaction(async (tx) => {
      if (staleIds.length > 0) await tx.contestEntrySlotStanding.deleteMany({ where: { id: { in: staleIds } } });
      await Promise.all(updates.map(({ id, write: { contestEntryId: _entry, contestSeasonSlotId: _slot, survivor: _survivor, rosterPicks: _rosterPicks, ...standing } }) =>
        // poolmaster-allow-query-in-loop: only the changed rows, sent together in one transaction (#1172), each row its own value (waits on #2837)
        tx.contestEntrySlotStanding.update({ where: { id }, data: standing })));
      if (creates.length > 0) await tx.contestEntrySlotStanding.createMany({ data: creates.map(({ survivor: _survivor, rosterPicks: _rosterPicks, ...standing }) => standing), skipDuplicates: true });
      await insertBackgroundJobs(tx, jobs);
      if (survivors.length === 0 && rosters.length === 0) return;
      const idOf = new Map((await tx.contestEntrySlotStanding.findMany({
        where: { contestId, contestSeasonSlotId: { in: slotIds } },
        select: { id: true, contestEntryId: true, contestSeasonSlotId: true },
      })).map((row) => [keyOf(row), row.id]));
      const ofSlots = { slotStanding: { contestId, contestSeasonSlotId: { in: slotIds } } };
      if (survivors.length > 0) {
        // Survivor's week rows of the written slots are replaced whole with their standings (#3969).
        await tx.contestEntrySlotSurvivorStanding.deleteMany({ where: ofSlots });
        await tx.contestEntrySlotSurvivorStanding.createMany({
          data: survivors.map(({ key, outcome, cause, livesLost }) => ({ contestEntrySlotStandingId: standingIdOf(idOf, key), outcome, cause, livesLost })),
        });
      }
      // A roster contest's pick results are replaced whole with their standings too (#3970), in the
      // table of the pool its picks are of.
      const resultsIn = (pool: RosterPickPool) => rosters.filter((roster) => roster.pool === pool)
        .map(({ key, picks }) => ({ contestEntrySlotStandingId: standingIdOf(idOf, key), picks }));
      const [eventField, seasonTeams] = [resultsIn(RosterPickPool.EVENT_FIELD), resultsIn(RosterPickPool.SEASON_TEAMS)];
      if (eventField.length > 0) {
        await tx.contestEntryPickResult.deleteMany({ where: ofSlots });
        await tx.contestEntryPickResult.createMany({
          data: eventField.flatMap(({ contestEntrySlotStandingId, picks }) => picks.map(({ pickId, result, scoredValue }) => ({ contestEntryPickId: pickId, contestEntrySlotStandingId, result, scoredValue }))),
        });
      }
      if (seasonTeams.length > 0) {
        await tx.contestEntrySeasonTeamPickResult.deleteMany({ where: ofSlots });
        await tx.contestEntrySeasonTeamPickResult.createMany({
          data: seasonTeams.flatMap(({ contestEntrySlotStandingId, picks }) => picks.map(({ pickId, result, scoredValue }) => ({ contestEntrySeasonTeamPickId: pickId, contestEntrySlotStandingId, result, scoredValue }))),
        });
      }
    });
  }

  async saveSettledSlots(contestId: string, slots: readonly SettledSlot[]): Promise<void> {
    if (slots.length === 0) return;
    // One statement per distinct pair of values, never one per slot.
    const groups = new Map<string, { values: Omit<SettledSlot, 'contestSeasonSlotId'>; slotIds: string[] }>();
    for (const { contestSeasonSlotId, ...values } of slots) {
      const key = `${values.tiebreakerActual ?? ''}:${values.countedGameCount ?? ''}`;
      const group = groups.get(key);
      if (group) group.slotIds.push(contestSeasonSlotId);
      else groups.set(key, { values, slotIds: [contestSeasonSlotId] });
    }
    await this.prisma.$transaction([...groups.values()].map(({ values, slotIds }) => settledSlotsUpdate(this.prisma, contestId, slotIds, values)));
  }
}

/** The one statement that saves the same settled values on several of a contest's covered slots (#3969). */
function settledSlotsUpdate(prisma: RepositoryClient, contestId: string, contestSeasonSlotIds: readonly string[], values: Omit<SettledSlot, 'contestSeasonSlotId'>) {
  return prisma.contestSeasonSlot.updateMany({ where: { contestId, id: { in: [...contestSeasonSlotIds] } }, data: values });
}

/** The id of a standing the same transaction wrote, which is there: its write precedes this read. */
function standingIdOf(idOf: ReadonlyMap<string, string>, key: string): string {
  const id = idOf.get(key);
  if (id === undefined) throw new Error(`The standing ${key} was written but is not there to hang its format's row on`);
  return id;
}

/** What a standing's settlement sets, compared to tell whether a write changes the stored row. */
const SETTLED_FIELDS = [
  'position',
  'displayPosition',
  'scoredPickCount',
  'correctPickCount',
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
