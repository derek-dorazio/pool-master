/**
 * Prisma adapter for `ContestEntryPickWriter`: the one write path of roster picks and random draws
 * (#247, #3004). Each method is one read or one write; `ContestEntryPickService` calls them in
 * order inside the request's or job's unit of work, so a lock taken here holds until it ends.
 */

import { DrawPool } from '@poolmaster/shared/db';
import type {
  ContestEntryPickWriter,
  ContestEntrySlotKey,
  EntryEventUnderLock,
  MemberPickWrite,
  RandomDrawWrite,
} from '@poolmaster/shared/db';
import type { BackgroundJobRequest, ContestEntryStatus, ContestEntryStatusMove } from '@poolmaster/shared/domain';
import { insertBackgroundJobs } from './prisma-background-job-repository';
import { moveEntrySlotStatus, moveEntrySlotStatusOf } from './contest-entry-slot-status';
import { COVERED_SLOT_ORDER, COVERED_SLOT_PLAY_ORDER_SELECT, inPlayOrder } from './prisma-contest-repository';
import { takenKeyOf, refusingTakenKeys, UniqueKey, type UniqueIndexKey } from '../core/unique-key-taken';
import type { RepositoryClient } from '../core/repository-client';
import type { RowLocks } from './row-locks';

/** A contest's one draw row: a second draw of it loses here (#601). */
const DRAW_KEYS: readonly UniqueIndexKey[] = [{ columns: ['contest_id'], key: UniqueKey.CONTEST_DRAW }];

export class PrismaContestEntryPickWriter implements ContestEntryPickWriter {
  constructor(private readonly prisma: RepositoryClient, private readonly locks: RowLocks) {}

  lockEntry(entryId: string): Promise<void> {
    return this.locks.contestEntry(entryId);
  }

  async findEntryEvent(entryId: string, at: { sportEventId: string; contestSeasonSlotId: string }): Promise<EntryEventUnderLock | null> {
    const entry = await this.prisma.contestEntry.findUnique({
      where: { id: entryId },
      select: {
        contestId: true,
        slots: { where: { contestSeasonSlotId: at.contestSeasonSlotId }, select: { contestSeasonSlotId: true, status: true, submittedAt: true } },
        seasonTeamPicks: { select: { id: true }, take: 1 },
      },
    });
    if (!entry) return null;
    const picks = await this.prisma.contestEntryPick.findMany({
      where: { entryId, sportEventParticipant: { sportEventId: at.sportEventId } },
      select: { id: true, sportEventParticipantId: true, lineupSlot: true, sportEventParticipant: { select: { participantId: true } } },
      orderBy: [{ pickedAt: 'asc' }, { id: 'asc' }],
    });
    // At most one row: (entry, slot) is unique. Found by its slot, not by its place in the list.
    const slot = entry.slots.find((row) => row.contestSeasonSlotId === at.contestSeasonSlotId);
    return {
      contestId: entry.contestId,
      slot: slot ? { status: slot.status, submittedAt: slot.submittedAt } : null,
      picks: picks.map((row) => ({
        id: row.id,
        sportEventParticipantId: row.sportEventParticipantId,
        participantId: row.sportEventParticipant.participantId,
        lineupSlot: row.lineupSlot,
      })),
      holdsSeasonTeamPicks: entry.seasonTeamPicks.length > 0,
    };
  }

  async removePick(pickId: string): Promise<void> {
    await this.prisma.contestEntryPick.delete({ where: { id: pickId }, select: { id: true } });
  }

  async addMemberPick(pick: MemberPickWrite): Promise<string> {
    const created = await this.prisma.contestEntryPick.create({
      data: { entryId: pick.entryId, sportEventParticipantId: pick.sportEventParticipantId, lineupSlot: pick.lineupSlot, isAutoPicked: false },
      select: { id: true },
    });
    return created.id;
  }

  async moveEntryStatus(
    slot: ContestEntrySlotKey,
    move: ContestEntryStatusMove,
    at: Date,
    jobs: readonly BackgroundJobRequest[],
  ): Promise<{ status: ContestEntryStatus; submittedAt: Date | null } | null> {
    const moved = await moveEntrySlotStatusOf(this.prisma, slot, move, at);
    if (moved === null) return null;
    await insertBackgroundJobs(this.prisma, jobs);
    return { status: moved.status, submittedAt: moved.submittedAt };
  }

  lockContest(contestId: string): Promise<void> {
    return this.locks.contest(contestId);
  }

  async findDrawEntryIds(contestId: string): Promise<string[] | null> {
    const contest = await this.prisma.contest.findUnique({ where: { id: contestId }, select: { id: true } });
    if (!contest) return null;
    const entries = await this.prisma.contestEntry.findMany({ where: { contestId }, select: { id: true } });
    return entries.map((entry) => entry.id);
  }

  async findDealtSlot(contestId: string, sportEventId: string): Promise<string | null> {
    const slots = await this.prisma.contestSeasonSlot.findMany({
      where: { contestId, seasonSlot: { eventSlot: { sportEventId } } },
      orderBy: COVERED_SLOT_ORDER,
      select: { id: true, seasonSlot: { select: COVERED_SLOT_PLAY_ORDER_SELECT } },
    });
    return inPlayOrder(slots).at(0)?.id ?? null;
  }

  async recordDraw(draw: RandomDrawWrite): Promise<{ drawnAt: Date } | 'alreadyDrawn'> {
    let written: { drawnAt: Date };
    try {
      written = await refusingTakenKeys(DRAW_KEYS, () => this.prisma.contestDraw.create({
        data: {
          contestId: draw.contestId,
          seed: draw.seed,
          fieldOrder: [...draw.fieldOrder],
          entryOrder: [...draw.entryOrder],
          drawnByUserId: draw.drawnByUserId,
          receiptsPendingContestSeasonSlotId: draw.receiptsPendingContestSeasonSlotId,
        },
        select: { drawnAt: true },
      }));
    } catch (error) {
      if (takenKeyOf(error) === UniqueKey.CONTEST_DRAW) return 'alreadyDrawn';
      throw error;
    }
    // The pool says which of a pick's two homes the dealt ids name (#2971).
    const dealt = draw.picks.map(({ dealtId, ...pick }) => ({ dealtId, row: { ...pick, isAutoPicked: true } }));
    switch (draw.pool) {
      case DrawPool.EVENT_FIELD:
        await this.prisma.contestEntryPick.createMany({ data: dealt.map(({ dealtId, row }) => ({ ...row, sportEventParticipantId: dealtId })) });
        break;
      case DrawPool.SEASON_TEAMS:
        await this.prisma.contestEntrySeasonTeamPick.createMany({ data: dealt.map(({ dealtId, row }) => ({ ...row, sportLeagueSeasonTeamId: dealtId })) });
        break;
    }
    return written;
  }

  async moveDealtEntries(
    contestEntryIds: readonly string[],
    move: ContestEntryStatusMove,
    at: Date,
    jobs: readonly BackgroundJobRequest[],
  ): Promise<void> {
    await moveEntrySlotStatus(this.prisma, { contestEntryIds }, move, at);
    await insertBackgroundJobs(this.prisma, jobs);
  }
}
