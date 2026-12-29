/**
 * Prisma adapter for `ContestEntryPickWriter`: the one write path of roster picks and random draws
 * (#247, #3004). Each method is one read or one write; `ContestEntryPickService` calls them in
 * order inside the request's or job's unit of work, so a lock taken here holds until it ends.
 */

import { RosterPickPool } from '@poolmaster/shared/db';
import type {
  BackgroundJobRepository,
  ContestEntryPickWriter,
  ContestEntrySlotKey,
  EntrySlotUnderLock,
  MemberPickRemoval,
  MemberPickWrite,
  RandomDrawWrite,
} from '@poolmaster/shared/db';
import type { BackgroundJobRequest, ContestEntryStatus, ContestEntryStatusMove } from '@poolmaster/shared/domain';
import { moveEntrySlotStatus, moveEntrySlotStatusOf } from './contest-entry-slot-status';
import { takenKeyOf, refusingTakenKeys, UniqueKey, type UniqueIndexKey } from '../core/unique-key-taken';
import type { ClientFor } from '../composition/model-owners';
import type { RowLocks } from './row-locks';

/** A contest's one draw row: a second draw of it loses here (#601). */
const DRAW_KEYS: readonly UniqueIndexKey[] = [{ columns: ['contest_id'], key: UniqueKey.CONTEST_DRAW }];

export class PrismaContestEntryPickWriter implements ContestEntryPickWriter {
  constructor(
    private readonly prisma: ClientFor<'contests'>,
    private readonly locks: Pick<RowLocks, 'contest' | 'contestEntry'>,
    private readonly jobQueue: Pick<BackgroundJobRepository, 'enqueueAll'>,
  ) {}

  lockEntry(entryId: string): Promise<void> {
    return this.locks.contestEntry(entryId);
  }

  async findEntrySlot(entryId: string, contestSeasonSlotId: string): Promise<EntrySlotUnderLock | null> {
    const entry = await this.prisma.contestEntry.findUnique({
      where: { id: entryId },
      select: {
        contestId: true,
        slots: { where: { contestSeasonSlotId }, select: { contestSeasonSlotId: true, status: true, submittedAt: true } },
        seasonTeamPicks: { select: { id: true }, take: 1 },
      },
    });
    if (!entry) return null;
    // At most one row: (entry, slot) is unique. Found by its slot, not by its place in the list.
    const slot = entry.slots.find((row) => row.contestSeasonSlotId === contestSeasonSlotId);
    return {
      contestId: entry.contestId,
      slot: slot ? { status: slot.status, submittedAt: slot.submittedAt } : null,
      holdsSeasonTeamPicks: entry.seasonTeamPicks.length > 0,
    };
  }

  async removePick(removal: MemberPickRemoval): Promise<void> {
    switch (removal.pool) {
      case RosterPickPool.EVENT_FIELD:
        await this.prisma.contestEntryPick.delete({ where: { id: removal.pickId }, select: { id: true } });
        return;
      case RosterPickPool.SEASON_TEAMS:
        await this.prisma.contestEntrySeasonTeamPick.delete({ where: { id: removal.pickId }, select: { id: true } });
        return;
    }
  }

  async addMemberPick({ pool, entryId, pickedId, lineupSlot }: MemberPickWrite): Promise<string> {
    const pick = { entryId, lineupSlot, isAutoPicked: false };
    switch (pool) {
      case RosterPickPool.EVENT_FIELD:
        return (await this.prisma.contestEntryPick.create({ data: { ...pick, sportEventParticipantId: pickedId }, select: { id: true } })).id;
      case RosterPickPool.SEASON_TEAMS:
        return (await this.prisma.contestEntrySeasonTeamPick.create({ data: { ...pick, sportLeagueSeasonTeamId: pickedId }, select: { id: true } })).id;
    }
  }

  async moveEntryStatus(
    slot: ContestEntrySlotKey,
    move: ContestEntryStatusMove,
    at: Date,
    jobs: readonly BackgroundJobRequest[],
  ): Promise<{ status: ContestEntryStatus; submittedAt: Date | null } | null> {
    const moved = await moveEntrySlotStatusOf(this.prisma, slot, move, at);
    if (moved === null) return null;
    await this.jobQueue.enqueueAll(jobs);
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
      case RosterPickPool.EVENT_FIELD:
        await this.prisma.contestEntryPick.createMany({ data: dealt.map(({ dealtId, row }) => ({ ...row, sportEventParticipantId: dealtId })) });
        break;
      case RosterPickPool.SEASON_TEAMS:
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
    await moveEntrySlotStatus(this.prisma, contestEntryIds, move, at);
    await this.jobQueue.enqueueAll(jobs);
  }
}
