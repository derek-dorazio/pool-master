/**
 * ContestEntryPickService — the single insert path for roster picks: the selection room goes
 * through `changeEntryPick`, and a draw through `recordDraw`, instead of touching
 * `prisma.contestEntryPick.create` directly. Each takes the locks its write needs. The pick
 * table's unique index keeps a participant to one pick per entry (#2042).
 */

import { Prisma, type PrismaClient } from '@prisma/client';
import { ContestEntryStatus, contestEntryStatusMoveTo, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { FastifyBaseLogger } from 'fastify';
import type {
  ContestDrawRecordInput,
  EntryChangeResult,
  EntryEventSettleInput,
  EntryPickChangeInput,
  LockedEntryEvent,
  LockedEntryPick,
} from './types';
// This service still holds Prisma (#3004). Move B slice 3 puts its transaction behind a port, and
// these adapter imports, the entry status owner's two functions included, move there with it:
// do not copy this import into another module.
import { COVERED_SLOT_ORDER, COVERED_SLOT_PLAY_ORDER_SELECT, inPlayOrder, insertBackgroundJobs, lockContestEntryRow, lockContestRow, moveEntrySlotStatus, moveEntrySlotStatusOf } from '../../adapters';
import { forgettingReads, ReadMemoKey } from '../../core/request-read-memo';
import { mayFailOnConstraint } from '../../core/unit-of-work';

export class ContestEntryPickEntryMissingError extends Error {
  constructor(entryId: string) {
    super(`ContestEntry ${entryId} not found; cannot create pick.`);
    this.name = 'ContestEntryPickEntryMissingError';
  }
}

export class ContestEntryPickContestMissingError extends Error {
  constructor(contestId: string) {
    super(`Contest ${contestId} not found; cannot record its draw.`);
    this.name = 'ContestEntryPickContestMissingError';
  }
}

/** A second draw of a contest already drawn: the contest's one draw row already exists (#601). */
export class ContestDrawAlreadyRunError extends Error {
  constructor(contestId: string) {
    super(`Contest ${contestId} has already been drawn.`);
    this.name = 'ContestDrawAlreadyRunError';
  }
}

/** The contest's entries are no longer the ones the draw dealt to (#601). Nothing was written. */
export class ContestDrawEntriesChangedError extends Error {
  constructor(contestId: string) {
    super(`Contest ${contestId}'s entries changed while it was being drawn.`);
    this.name = 'ContestDrawEntriesChangedError';
  }
}

/** The one insert path for roster picks and draws; never create a pick row directly. */
export class ContestEntryPickService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly logger?: FastifyBaseLogger,
  ) {}

  /**
   * Changes one entry's roster picks in one event (#1259): removes a pick, adds one, or both for
   * a swap, then settles the entry's status there, in one transaction. The entry's row lock is
   * taken first and its picks and status read under it, so `decide` and `settle` see every
   * change that committed before this one, a submit included (#1300), and none can slip in
   * between the decision and the write. The added pick is ordered by when it was made; the pick
   * table's unique index keeps a participant to one pick per entry.
   */
  async changeEntryPick(input: EntryPickChangeInput): Promise<EntryChangeResult> {
    const { entryId, sportEventId, contestSeasonSlotId, at, decide, settle, jobs = [] } = input;
    const result = await this.prisma.$transaction(async (tx) => {
      const locked = await readLockedEntry(tx, entryId, { sportEventId, contestSeasonSlotId });
      const write = decide(locked.picks);
      // The lineup the write leaves, built from the locked read rather than read again.
      let picks = locked.picks;
      if (write?.removePickId) {
        await tx.contestEntryPick.delete({ where: { id: write.removePickId } });
        picks = picks.filter((pick) => pick.id !== write.removePickId);
      }
      if (write?.add) {
        // A member's pick has no sequence (#2630): only a draw's deal has an order to keep, and a
        // member's picks are ordered by when they were made.
        const created = await tx.contestEntryPick.create({
          data: {
            entryId,
            sportEventParticipantId: write.add.sportEventParticipantId,
            lineupSlot: write.add.lineupSlot,
            isAutoPicked: false,
          },
          select: { id: true },
        });
        picks = [...picks, {
          id: created.id,
          sportEventParticipantId: write.add.sportEventParticipantId,
          participantId: write.add.participantId,
          lineupSlot: write.add.lineupSlot,
        }];
      }
      const picksChanged = write !== null;
      const settled = await settleStatus(tx, locked, settle({ picks, status: locked.status, picksChanged }), at, jobs);
      return { ...settled, picksChanged, contestId: locked.contestId, write };
    });

    if (result.picksChanged) {
      this.logger?.info(
        {
          action: 'contestEntryPick.change.success',
          data: {
            entryId,
            contestId: result.contestId,
            removedPickId: result.write?.removePickId ?? null,
            addedSportEventParticipantId: result.write?.add?.sportEventParticipantId ?? null,
          },
        },
        'Changed a contest entry pick',
      );
    }
    return { picksChanged: result.picksChanged, status: result.status, submittedAt: result.submittedAt, statusChanged: result.statusChanged };
  }

  /**
   * Settles one entry's status in one event under the entry's row lock, writing no pick: a
   * submit (#1300). `settle` judges the lineup as it stands once locked, so a pick change in
   * flight finishes first and its lineup is the one judged.
   */
  async settleEntryEvent(input: EntryEventSettleInput): Promise<EntryChangeResult> {
    const { entryId, sportEventId, contestSeasonSlotId, at, settle, jobs = [] } = input;
    return this.prisma.$transaction(async (tx) => {
      const locked = await readLockedEntry(tx, entryId, { sportEventId, contestSeasonSlotId });
      const settled = await settleStatus(tx, locked, settle({ picks: locked.picks, status: locked.status }), at, jobs);
      return { ...settled, picksChanged: false };
    });
  }

  /**
   * Records a random draw (#601) in one transaction: the draw row, every dealt pick, and every
   * entry submitted. All or nothing, so a contest is never half dealt. The draw row is marked as
   * owing its entries their receipts, which the next receipts sweep sends (#1171).
   *
   * The draw row's unique contest key is the guard against two draws racing: the second
   * insert fails, and nothing of it is written. The entries are re-read inside the
   * transaction, so an entry added or removed after the deal was worked out stops the write
   * instead of leaving an entry with no picks. Each pick's `lineupSlot` is its
   * round of the deal, and its `pickSequence` its place in the deal across the contest.
   *
   * Answers with the draw's time, the contest's `drawnAt` and every entry's submit time, so the
   * caller can show the dealt room without reading the contest and its entries again (#1196).
   *
   * Unguarded: under the contest's row lock, which every entry write takes, the draw submits every
   * dealt entry, whatever its status.
   */
  async recordDraw(input: ContestDrawRecordInput): Promise<{ drawnAt: Date }> {
    const { contestId } = input;
    // The contest's read carries its draw time, so the request's remembered contests are forgotten.
    const drawnAt = await forgettingReads(ReadMemoKey.contest, () => this.prisma.$transaction(async (tx) => {
      // Entry writes take the same lock, so the entry set read below cannot change before commit (#644).
      await lockContestRow(tx, contestId);
      const contest = await tx.contest.findUnique({ where: { id: contestId }, select: { id: true } });
      if (!contest) throw new ContestEntryPickContestMissingError(contestId);

      const currentEntries = await tx.contestEntry.findMany({ where: { contestId }, select: { id: true } });
      const dealtEntryIds = new Set(input.entries.map((entry) => entry.entryId));
      if (currentEntries.length !== dealtEntryIds.size || currentEntries.some((entry) => !dealtEntryIds.has(entry.id))) {
        throw new ContestDrawEntriesChangedError(contestId);
      }

      // The dealt event's first covered slot, in play order, is the one the receipts are owed on (#2014).
      const dealtSlot = inPlayOrder(await tx.contestSeasonSlot.findMany({
        where: { contestId, seasonSlot: { eventSlot: { sportEventId: input.sportEventId } } },
        orderBy: COVERED_SLOT_ORDER,
        select: { id: true, seasonSlot: { select: COVERED_SLOT_PLAY_ORDER_SELECT } },
      })).at(0);
      let draw: { drawnAt: Date };
      try {
        draw = await mayFailOnConstraint(() => tx.contestDraw.create({
          data: {
            contestId,
            seed: input.seed,
            fieldOrder: [...input.fieldOrder],
            entryOrder: [...input.entryOrder],
            drawnByUserId: input.drawnByUserId,
            // The dealt entries' receipts go out on the next receipts sweep (#1171).
            receiptsPendingContestSeasonSlotId: dealtSlot?.id ?? null,
          },
          select: { drawnAt: true },
        }));
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw new ContestDrawAlreadyRunError(contestId);
        }
        throw error;
      }

      const entryCount = input.entries.length;
      await tx.contestEntryPick.createMany({
        data: input.entries.flatMap((entry, entryIndex) =>
          entry.sportEventParticipantIds.map((sportEventParticipantId, round) => ({
            entryId: entry.entryId,
            sportEventParticipantId,
            lineupSlot: round + 1,
            pickSequence: round * entryCount + entryIndex + 1,
            isAutoPicked: true,
          }))),
      });

      // A random draw keeps one row per entry (#2016), so that row is the one submitted.
      await moveEntrySlotStatus(tx, { contestEntryIds: [...dealtEntryIds] }, contestEntryStatusMoveTo(ContestEntryStatus.SUBMITTED), draw.drawnAt);
      // Every entry is submitted, so the follow-ups of those moves commit with the draw (#1969).
      await insertBackgroundJobs(tx, input.jobs ?? []);
      return draw.drawnAt;
    }));

    this.logger?.info(
      {
        action: 'contestEntryPick.recordDraw.success',
        data: { contestId, entryCount: input.entries.length, fieldSize: input.fieldOrder.length },
      },
      'Recorded a random draw and its dealt picks',
    );
    return { drawnAt };
  }
}

interface LockedEntry extends LockedEntryEvent {
  entryId: string;
  sportEventId: string;
  contestSeasonSlotId: string;
  contestId: string;
  submittedAt: Date | null;
}

/** Locks the entry's row, then reads its contest, its status on its row for the slot and its picks in the event. */
async function readLockedEntry(
  tx: Prisma.TransactionClient,
  entryId: string,
  { sportEventId, contestSeasonSlotId }: { sportEventId: string; contestSeasonSlotId: string },
): Promise<LockedEntry> {
  await lockContestEntryRow(tx, entryId);
  const entry = await tx.contestEntry.findUnique({
    where: { id: entryId },
    select: {
      contestId: true,
      slots: { where: { contestSeasonSlotId }, select: { contestSeasonSlotId: true, status: true, submittedAt: true } },
    },
  });
  if (!entry) throw new ContestEntryPickEntryMissingError(entryId);
  // At most one row: (entry, slot) is unique. Found by its slot, not by its place in the list.
  const slot = entry.slots.find((row) => row.contestSeasonSlotId === contestSeasonSlotId);
  return {
    entryId,
    sportEventId,
    contestSeasonSlotId,
    contestId: entry.contestId,
    status: slot?.status ?? ContestEntryStatus.DRAFT,
    submittedAt: slot?.submittedAt ?? null,
    picks: await readEventPicks(tx, entryId, sportEventId),
  };
}

async function readEventPicks(tx: Prisma.TransactionClient, entryId: string, sportEventId: string): Promise<LockedEntryPick[]> {
  const rows = await tx.contestEntryPick.findMany({
    where: { entryId, sportEventParticipant: { sportEventId } },
    select: { id: true, sportEventParticipantId: true, lineupSlot: true, sportEventParticipant: { select: { participantId: true } } },
    orderBy: [{ pickedAt: 'asc' }, { id: 'asc' }],
  });
  return rows.map((row) => ({
    id: row.id,
    sportEventParticipantId: row.sportEventParticipantId,
    participantId: row.sportEventParticipant.participantId,
    lineupSlot: row.lineupSlot,
  }));
}

/**
 * Writes the status `settle` chose, when it differs, with the move's follow-up `jobs` (#1969); a
 * SUBMITTED event is stamped `at`. The write is the status's one writer's (#3160), a declared
 * move guarded by the status it starts from.
 */
async function settleStatus(
  tx: Prisma.TransactionClient,
  locked: LockedEntry,
  next: ContestEntryStatus | null,
  at: Date,
  jobs: readonly BackgroundJobRequest[],
): Promise<Pick<EntryChangeResult, 'status' | 'submittedAt' | 'statusChanged'>> {
  if (next === null || next === locked.status) {
    return { status: locked.status, submittedAt: locked.submittedAt, statusChanged: false };
  }
  const moved = await moveEntrySlotStatusOf(
    tx,
    { contestEntryId: locked.entryId, contestId: locked.contestId, contestSeasonSlotId: locked.contestSeasonSlotId },
    contestEntryStatusMoveTo(next),
    at,
  );
  // The entry is locked and `next` differs from the status read behind that lock, so the move wins.
  if (moved === null) throw new Error(`Entry ${locked.entryId} is not in a status its move to ${next} starts from.`);
  await insertBackgroundJobs(tx, jobs);
  return { status: moved.status, submittedAt: moved.submittedAt, statusChanged: true };
}
