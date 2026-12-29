import type {
  BackgroundJobRepository,
  ContestEntryReminderSendRepository,
  ContestEntryReminderSendRow,
  ContestEntryReminderSendWrite,
} from '@poolmaster/shared/db';
import type { BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import type { RowLocks } from './row-locks';

/** Prisma adapter for `ContestEntryReminderSendRepository`: a contests owner's adapter (#3975), handed the job queue owner's write. */
export class PrismaContestEntryReminderSendRepository implements ContestEntryReminderSendRepository {
  constructor(
    private readonly prisma: ClientFor<'contests'>,
    private readonly locks: Pick<RowLocks, 'contest'>,
    private readonly jobQueue: Pick<BackgroundJobRepository, 'enqueueAll'>,
  ) {}

  lockContest(contestId: string): Promise<void> {
    return this.locks.contest(contestId);
  }

  async findNewestSentAt(contestId: string, contestSeasonSlotId: string): Promise<Date | null> {
    const newest = await this.prisma.contestEntryReminderSend.findFirst({
      where: { contestId, contestSeasonSlotId },
      orderBy: { sentAt: 'desc' },
      select: { sentAt: true },
    });
    return newest?.sentAt ?? null;
  }

  findById(contestEntryReminderSendId: string): Promise<ContestEntryReminderSendRow | null> {
    return this.prisma.contestEntryReminderSend.findUnique({
      where: { id: contestEntryReminderSendId },
      select: { id: true, contestId: true, contestSeasonSlotId: true },
    });
  }

  async record(send: ContestEntryReminderSendWrite, jobs: readonly BackgroundJobRequest[]): Promise<void> {
    const { id, contestId, contestSeasonSlotId, sentAt, sentByUserId } = send;
    await this.prisma.contestEntryReminderSend.create({ select: { id: true }, data: { id, contestId, contestSeasonSlotId, sentAt, sentByUserId } });
    await this.jobQueue.enqueueAll(jobs);
  }
}
