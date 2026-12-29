/**
 * Prisma adapter for ContestEntryRepository port.
 */

import type { Prisma } from '@prisma/client';
import type {
  ContestEntryCreate,
  ContestEntryEdit,
  ContestEntryCreateLimits,
  ContestEntryCreateResult,
  ContestEntryDeleteResult,
  ContestEntryRepository,
  ContestEntrySummaryRow,
  ListedContestEntryRow,
  ContestEntryWithSquad,
  EntryName,
  EntryNameWithSquad,
  EntryOfSquad,
  EntryToRemind,
  StandingsEmailPosition,
  StandingsEmailPositionRepository,
} from '@poolmaster/shared/db';
import { contestHasEntryRoom, squadHasEntryRoom, type ContestEntry, ContestEntryStatus, type ContestEntrySlotStatus } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import { createEntrySlotsAndReturn, SUBMITTED_ENTRY_WHERE, writeEntryTiebreaker } from './contest-entry-slot-status';
import { refusingTakenKeys, UniqueKey, type UniqueIndexKey } from '../core/unique-key-taken';
import type { RepositoryClient, RepositoryTransactionClient } from '../core/repository-client';
import type { RowLocks } from './row-locks';

/** An entry's name is unique among its team's entries in a contest, case ignored (citext, #3151). */
const ENTRY_NAME_KEYS: readonly UniqueIndexKey[] = [{ columns: ['contest_id', 'squad_id', 'name'], key: UniqueKey.CONTEST_ENTRY_NAME }];

/** Every entry read carries its row for each covered slot it has one for (#2016). */
const ENTRY_SLOTS = { slots: { select: { contestSeasonSlotId: true, status: true, submittedAt: true, tiebreakerValue: true } } } as const;

const SQUAD_NAME = { select: { name: true } } as const;

/** An entry with its slot rows and its squad's name (`ContestEntryWithSquad`). */
const SQUAD_AND_SLOTS = { squad: SQUAD_NAME, ...ENTRY_SLOTS } as const satisfies Prisma.ContestEntryInclude;

/** Whose entry it is, with none of its slots. */
const ENTRY_OF_SQUAD = { id: true, squadId: true } as const satisfies Prisma.ContestEntrySelect;

const ENTRY_NAME = { ...ENTRY_OF_SQUAD, entryNumber: true, name: true } as const satisfies Prisma.ContestEntrySelect;

const ENTRY_ORDER = [{ entryNumber: 'asc' }, { createdAt: 'asc' }] satisfies Prisma.ContestEntryOrderByWithRelationInput[];

/** An entry's row on its contest's entry list (`ContestEntrySummaryRow`). */
const ENTRY_SUMMARY = { ...ENTRY_OF_SQUAD, name: true, squad: SQUAD_NAME } as const satisfies Prisma.ContestEntrySelect;

function toEntrySummaryRow({ squad, ...row }: Prisma.ContestEntryGetPayload<{ select: typeof ENTRY_SUMMARY }>): ContestEntrySummaryRow {
  return { ...row, squadName: squad.name };
}

/** Creation order, then id: the order a selection room lists entries in (#324). */
const ROOM_ORDER = [{ createdAt: 'asc' }, { id: 'asc' }] satisfies Prisma.ContestEntryOrderByWithRelationInput[];

/** The contest's entries that submitted one of its covered slots. */
function submittedSlotWhere(contestId: string, contestSeasonSlotId: string) {
  return { contestId, slots: { some: { contestSeasonSlotId, status: ContestEntryStatus.SUBMITTED } } } satisfies Prisma.ContestEntryWhereInput;
}

export class PrismaContestEntryRepository implements ContestEntryRepository {
  constructor(private readonly prisma: RepositoryClient, private readonly locks: RowLocks) {}

  async findById(id: string): Promise<ContestEntry | null> {
    const row = await this.prisma.contestEntry.findUnique({ where: { id }, include: ENTRY_SLOTS });
    return row ? mapToEntry(row) : null;
  }

  async findByIdWithSquad(id: string): Promise<ContestEntryWithSquad | null> {
    const row = await this.prisma.contestEntry.findUnique({
      where: { id },
      include: SQUAD_AND_SLOTS,
    });
    return row ? mapToEntryWithSquad(row) : null;
  }

  async findByContestWithSquad(contestId: string): Promise<ContestEntryWithSquad[]> {
    const rows = await this.prisma.contestEntry.findMany({ where: { contestId }, include: SQUAD_AND_SLOTS, orderBy: ENTRY_ORDER });
    return rows.map(mapToEntryWithSquad);
  }

  async findSubmittedWithSquad(contestId: string): Promise<ContestEntryWithSquad[]> {
    const rows = await this.prisma.contestEntry.findMany({ where: { contestId, ...SUBMITTED_ENTRY_WHERE }, include: SQUAD_AND_SLOTS, orderBy: ENTRY_ORDER });
    return rows.map(mapToEntryWithSquad);
  }

  async findSubmittedForSlot(contestId: string, contestSeasonSlotId: string): Promise<ContestEntryWithSquad[]> {
    const rows = await this.prisma.contestEntry.findMany({ where: submittedSlotWhere(contestId, contestSeasonSlotId), include: SQUAD_AND_SLOTS, orderBy: ENTRY_ORDER });
    return rows.map(mapToEntryWithSquad);
  }

  async findToSettleSlot(contestId: string, contestSeasonSlotId: string): Promise<ContestEntry[]> {
    const rows = await this.prisma.contestEntry.findMany({ where: submittedSlotWhere(contestId, contestSeasonSlotId), include: ENTRY_SLOTS, orderBy: ENTRY_ORDER });
    return rows.map(mapToEntry);
  }

  async findToSettleWeeks(contestId: string): Promise<ContestEntry[]> {
    const rows = await this.prisma.contestEntry.findMany({ where: { contestId, ...SUBMITTED_ENTRY_WHERE }, include: ENTRY_SLOTS, orderBy: ENTRY_ORDER });
    return rows.map(mapToEntry);
  }

  async findNamesByContest(contestId: string): Promise<EntryName[]> {
    return this.prisma.contestEntry.findMany({ where: { contestId }, select: ENTRY_NAME, orderBy: ENTRY_ORDER });
  }

  async findNameInContest(contestId: string, entryId: string): Promise<EntryName | null> {
    return this.prisma.contestEntry.findUnique({ where: { id: entryId, contestId }, select: ENTRY_NAME });
  }

  async findNamesByContestWithSquad(contestId: string): Promise<EntryNameWithSquad[]> {
    const rows = await this.prisma.contestEntry.findMany({ where: { contestId }, select: { ...ENTRY_NAME, squad: SQUAD_NAME }, orderBy: ENTRY_ORDER });
    return rows.map(({ squad, ...entry }) => ({ ...entry, squadName: squad.name }));
  }

  async findToRemind(contestId: string): Promise<EntryToRemind[]> {
    return this.prisma.contestEntry.findMany({
      where: { contestId },
      select: { ...ENTRY_OF_SQUAD, slots: { select: { contestSeasonSlotId: true, status: true } } },
    });
  }

  async findSummariesListedTo(contestId: string, viewerSquadId: string | null): Promise<ListedContestEntryRow[]> {
    const rows = await this.prisma.contestEntry.findMany({
      where: {
        contestId,
        ...(viewerSquadId === null ? SUBMITTED_ENTRY_WHERE : { OR: [SUBMITTED_ENTRY_WHERE, { squadId: viewerSquadId }] }),
      },
      // The submitted slots are counted inside the entries' statement, so no slot row is read. Naming
      // the contest again keeps the count to its own slots: without it every contest's are grouped.
      select: { ...ENTRY_SUMMARY, _count: { select: { slots: { where: { contestId, ...SUBMITTED_ENTRY_WHERE.slots.some } } } } },
      orderBy: ENTRY_ORDER,
    });
    return rows.map(({ _count, ...row }) => ({ ...toEntrySummaryRow(row), hasEntered: _count.slots > 0 }));
  }

  async findSummariesOfAll(contestId: string): Promise<ContestEntrySummaryRow[]> {
    const rows = await this.prisma.contestEntry.findMany({ where: { contestId }, select: ENTRY_SUMMARY, orderBy: ENTRY_ORDER });
    return rows.map(toEntrySummaryRow);
  }

  async findSummariesOnGrid(contestId: string, viewerSquadId: string | null): Promise<ListedContestEntryRow[]> {
    const holdsABox = { squares: { some: {} } } satisfies Prisma.ContestEntryWhereInput;
    const rows = await this.prisma.contestEntry.findMany({
      where: { contestId, ...(viewerSquadId === null ? holdsABox : { OR: [holdsABox, { squadId: viewerSquadId }] }) },
      // Counted inside the entries' statement over this contest's boxes, as `findSummariesListedTo` counts slots.
      select: { ...ENTRY_SUMMARY, _count: { select: { squares: { where: { contestId } } } } },
      orderBy: ENTRY_ORDER,
    });
    return rows.map(({ _count, ...row }) => ({ ...toEntrySummaryRow(row), hasEntered: _count.squares > 0 }));
  }

  async findEntrants(contestId: string): Promise<EntryOfSquad[]> {
    return this.prisma.contestEntry.findMany({ where: { contestId, ...SUBMITTED_ENTRY_WHERE }, select: ENTRY_OF_SQUAD });
  }

  async findEntrantsOfSlot(contestSeasonSlotId: string): Promise<EntryOfSquad[]> {
    return this.prisma.contestEntry.findMany({
      where: { slots: { some: { contestSeasonSlotId, status: ContestEntryStatus.SUBMITTED } } },
      select: ENTRY_OF_SQUAD,
    });
  }

  async findWithTiebreakerGuessOnSlot(contestSeasonSlotId: string): Promise<EntryOfSquad[]> {
    return this.prisma.contestEntry.findMany({
      where: { slots: { some: { contestSeasonSlotId, tiebreakerValue: { not: null } } } },
      select: ENTRY_OF_SQUAD,
    });
  }

  async findByContestsWithSquad(contestIds: readonly string[]): Promise<ContestEntryWithSquad[]> {
    if (contestIds.length === 0) return [];
    const rows = await this.prisma.contestEntry.findMany({
      where: { contestId: { in: [...contestIds] } },
      include: SQUAD_AND_SLOTS,
      orderBy: [{ contestId: 'asc' }, { entryNumber: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map(mapToEntryWithSquad);
  }

  async findSubmittedByContestsWithSquad(contestIds: readonly string[]): Promise<ContestEntryWithSquad[]> {
    if (contestIds.length === 0) return [];
    const rows = await this.prisma.contestEntry.findMany({
      where: { contestId: { in: [...contestIds] }, ...SUBMITTED_ENTRY_WHERE },
      include: SQUAD_AND_SLOTS,
      orderBy: [{ contestId: 'asc' }, { entryNumber: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map(mapToEntryWithSquad);
  }

  async countAllOfContest(contestId: string): Promise<number> {
    return this.prisma.contestEntry.count({ where: { contestId } });
  }

  async countByContests(contestIds: readonly string[]): Promise<Map<string, number>> {
    const counts = new Map(contestIds.map((contestId) => [contestId, 0]));
    if (!contestIds.length) return counts;
    const rows = await this.prisma.contestEntry.groupBy({
      by: ['contestId'],
      where: { contestId: { in: [...contestIds] } },
      _count: { _all: true },
    });
    for (const row of rows) counts.set(row.contestId, row._count._all);
    return counts;
  }

  async countSubmittedByContests(contestIds: readonly string[]): Promise<Map<string, number>> {
    const counts = new Map(contestIds.map((contestId) => [contestId, 0]));
    if (!contestIds.length) return counts;
    const rows = await this.prisma.contestEntry.groupBy({
      by: ['contestId'],
      where: { contestId: { in: [...contestIds] }, ...SUBMITTED_ENTRY_WHERE },
      _count: { _all: true },
    });
    for (const row of rows) counts.set(row.contestId, row._count._all);
    return counts;
  }

  async findByContest(contestId: string): Promise<ContestEntry[]> {
    const rows = await this.prisma.contestEntry.findMany({ where: { contestId }, orderBy: ROOM_ORDER, include: ENTRY_SLOTS });
    return rows.map(mapToEntry);
  }

  async findToDeal(contestId: string): Promise<ContestEntry[]> {
    const rows = await this.prisma.contestEntry.findMany({ where: { contestId }, include: ENTRY_SLOTS });
    return rows.map(mapToEntry);
  }

  async findByContestAndSquad(contestId: string, squadId: string): Promise<ContestEntry[]> {
    // The (contest, squad, entry number) unique key serves it: no scan of the squad's other contests.
    const rows = await this.prisma.contestEntry.findMany({
      where: { contestId, squadId },
      orderBy: { entryNumber: 'asc' },
      include: ENTRY_SLOTS,
    });
    return rows.map(mapToEntry);
  }

  async findIdsByContestAndSquad(contestId: string, squadId: string): Promise<string[]> {
    // One read on the (contest, squad, entry number) unique key, with no event rows to join.
    const rows = await this.prisma.contestEntry.findMany({
      where: { contestId, squadId },
      orderBy: { entryNumber: 'asc' },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  async findBySquadAndContests(squadId: string, contestIds: readonly string[]): Promise<ContestEntryWithSquad[]> {
    if (!contestIds.length) return [];
    // The squad_id index serves it: a squad holds few entries, whatever the league's size.
    const rows = await this.prisma.contestEntry.findMany({
      where: { squadId, contestId: { in: [...contestIds] } },
      orderBy: [{ contestId: 'asc' }, { entryNumber: 'asc' }],
      include: SQUAD_AND_SLOTS,
    });
    return rows.map(mapToEntryWithSquad);
  }

  async lockLeagueAndEnteredTeams(contestId: string): Promise<boolean> {
    // The contest's league and entered teams, read just before their locks (a contest being settled
    // takes no new entries).
    const contest = await this.prisma.contest.findUnique({ where: { id: contestId }, select: { leagueId: true, entries: { select: { squadId: true } } } });
    if (contest === null) return false;
    // A team gone while this waited took its entries with it, so the settle never reads them.
    const held = await this.locks.leagueAndTeams(contest.leagueId, [...new Set(contest.entries.map((entry) => entry.squadId))]);
    return held.league;
  }

  /** Refused once the contest is drawn or full, or the team is gone; waits for a draw being recorded (#644). */
  async create(entry: ContestEntryCreate, limits: ContestEntryCreateLimits): Promise<ContestEntryCreateResult> {
    // A new entry's name can be one the team already gave another entry by renaming it.
    return refusingTakenKeys(ENTRY_NAME_KEYS, () => this.prisma.$transaction(async (tx) => {
      // The team before the contest, the one lock order (architecture-rules §5): the entry's
      // foreign key would take the team's key-share lock after the contest's, against a team
      // delete that holds the team and waits for the contest (#3532).
      // A team deleted while this waited on it is gone: the contest is never taken for it.
      if (!(await this.locks.squadForEntry(entry.squadId))) return { status: 'squadGone' };
      await this.locks.contest(entry.contestId);
      if (await isContestDrawn(tx, entry.contestId)) return { status: 'contestDrawn' };
      // The cap from the contest's expansion, both read under the lock (#980); an expansion
      // takes the same lock, so it is either here or lands after this entry.
      const expansion = await tx.contestExpansion.aggregate({
        where: { contestId: entry.contestId },
        _max: { entriesPerContest: true },
      });
      const entriesPerContest = limits.entriesPerContest(expansion._max.entriesPerContest);
      // Counted under the lock: every entry, drafts included (#947).
      if (entriesPerContest !== null
        && !contestHasEntryRoom(await tx.contestEntry.count({ where: { contestId: entry.contestId } }), entriesPerContest)) {
        return { status: 'contestFull', entriesPerContest };
      }
      // The team's own entries, read under the lock: its limit, and its next number past the
      // highest it holds (leaving deletes an entry and keeps the later ones, so a count would
      // reuse a number still taken).
      const own = await tx.contestEntry.aggregate({
        where: { contestId: entry.contestId, squadId: entry.squadId },
        _count: { _all: true },
        _max: { entryNumber: true },
      });
      if (limits.entriesPerSquad !== null && !squadHasEntryRoom(own._count._all, limits.entriesPerSquad)) {
        return { status: 'squadLimitReached', entriesPerSquad: limits.entriesPerSquad };
      }
      const entryNumber = (own._max.entryNumber ?? 0) + 1;
      const row = await tx.contestEntry.create({
        data: { contestId: entry.contestId, squadId: entry.squadId, entryNumber, name: entry.nameOf(entryNumber) },
      });
      // Its rows are the entry slot owner's to write (#3223). A roster contest's tiebreaker goes on its one row (#2016).
      const slots = await createEntrySlotsAndReturn(tx, entry.contestSeasonSlotIds.map((contestSeasonSlotId) => ({
        contestEntryId: row.id,
        contestId: entry.contestId,
        contestSeasonSlotId,
        tiebreakerValue: entry.tiebreakerValue ?? null,
      })), ENTRY_SLOTS.slots.select);
      return { status: 'created', entry: mapToEntry({ ...row, slots }) };
    }));
  }

  async edit(id: string, updates: ContestEntryEdit): Promise<ContestEntry> {
    // A roster contest's tiebreaker is kept on the entry's one slot row (#2016), which the entry
    // slot owner writes (#3223), in the same transaction as the name.
    const update = this.prisma.contestEntry.update({
      where: { id },
      data: { ...(updates.name !== undefined && { name: updates.name }) },
      include: ENTRY_SLOTS,
    });
    const { tiebreakerValue } = updates;
    const row = await refusingTakenKeys(ENTRY_NAME_KEYS, async () => (tiebreakerValue === undefined
      ? update
      : (await this.prisma.$transaction([writeEntryTiebreaker(this.prisma, id, tiebreakerValue), update]))[1]));
    return mapToEntry(row);
  }

  /** Refused once the contest is drawn; waits for a draw being recorded (#644). */
  async delete(id: string): Promise<ContestEntryDeleteResult> {
    return this.prisma.$transaction(async (tx) => {
      const { contestId } = await tx.contestEntry.findUniqueOrThrow({ where: { id }, select: { contestId: true } });
      await this.locks.contest(contestId);
      if (await isContestDrawn(tx, contestId)) return { status: 'contestDrawn' };
      // A roster pick holds its entry without a cascade, so a withdrawn entry's picks go first, in
      // the same change (#2673); its slots, predictions and boxes cascade with it.
      await tx.contestEntryPick.deleteMany({ where: { entryId: id } });
      await tx.contestEntrySeasonTeamPick.deleteMany({ where: { entryId: id } });
      await tx.contestEntry.delete({ where: { id } });
      return { status: 'deleted' };
    });
  }
}

/** Whether the contest is drawn: a random draw has dealt (#601), or squares' digits are drawn (#711). */
async function isContestDrawn(tx: RepositoryTransactionClient, contestId: string): Promise<boolean> {
  const [deals, digits] = await Promise.all([
    tx.contestDraw.count({ where: { contestId } }),
    tx.contestSquaresDraw.count({ where: { contestId } }),
  ]);
  return deals + digits > 0;
}

/**
 * Prisma adapter for StandingsEmailPositionRepository: the place is its own row beside the entry
 * (#877, #3122), so recording it leaves the entry, and the update time its receipts read, as it was.
 */
export class PrismaStandingsEmailPositionRepository implements StandingsEmailPositionRepository {
  constructor(private readonly prisma: ClientFor<'contests'>) {}

  async findByContest(contestId: string): Promise<Map<string, number>> {
    const rows = await this.prisma.contestEntryStandingsEmailPosition.findMany({
      where: { contestEntry: { contestId } },
      select: { contestEntryId: true, position: true },
    });
    return new Map(rows.map((row) => [row.contestEntryId, row.position]));
  }

  /**
   * Replaces the place of every entry named, in two statements whatever the board's size: the
   * named entries' places go, and the placed ones are written again; an entry placed null keeps none.
   */
  async record(positions: readonly StandingsEmailPosition[]): Promise<void> {
    if (positions.length === 0) return;
    // A board names each entry once; were one named twice, the later place stands.
    const latest = new Map(positions.map((row) => [row.contestEntryId, row.position]));
    const placed = [...latest].flatMap(([contestEntryId, position]) => (position === null ? [] : [{ contestEntryId, position }]));
    await this.prisma.$transaction(async (tx) => {
      await tx.contestEntryStandingsEmailPosition.deleteMany({ where: { contestEntryId: { in: [...latest.keys()] } } });
      // Two records of one contest at once: the second's delete waits on the first's rows and then
      // finds none, so its inserts would meet the first's; skipping them keeps the first's places
      // rather than failing after the emails are queued.
      if (placed.length > 0) await tx.contestEntryStandingsEmailPosition.createMany({ data: placed, skipDuplicates: true });
    });
  }
}

function mapToEntryWithSquad(row: Prisma.ContestEntryGetPayload<{ include: typeof SQUAD_AND_SLOTS }>): ContestEntryWithSquad {
  return { ...mapToEntry(row), squadName: row.squad.name };
}

function mapToEntry(row: {
  id: string;
  contestId: string;
  squadId: string;
  entryNumber: number;
  name: string;
  slots: Parameters<typeof toEntrySlotStatus>[0][];
  createdAt: Date;
  updatedAt: Date;
}): ContestEntry {
  return {
    id: row.id,
    contestId: row.contestId,
    squadId: row.squadId,
    entryNumber: row.entryNumber,
    name: row.name,
    slots: row.slots.map(toEntrySlotStatus),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** An entry's row for one covered slot, as every read of an entry's slots maps it. */
export function toEntrySlotStatus(row: {
  contestSeasonSlotId: string;
  status: ContestEntryStatus;
  submittedAt: Date | null;
  tiebreakerValue: number | null;
}): ContestEntrySlotStatus {
  return {
    contestSeasonSlotId: row.contestSeasonSlotId,
    status: row.status,
    submittedAt: row.submittedAt ?? undefined,
    tiebreakerValue: row.tiebreakerValue ?? undefined,
  };
}
