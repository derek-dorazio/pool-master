/** Prisma adapter for `ContestDeletes` (#3997): the contests' part of a league's and a squad's delete. */
import type { ContestDeletes } from '@poolmaster/shared/db';
import type { ContestClient } from '../composition/model-owners';
import { deleteContestConfigurations } from './contest-configuration-delete';
import type { ContestConfigurationRows } from './configuration-rows';
import type { RowLocks } from './row-locks';

export class PrismaContestDeletes implements ContestDeletes {
  constructor(private readonly prisma: ContestClient, private readonly configurationRows: ContestConfigurationRows, private readonly locks: Pick<RowLocks, 'contests'>) {}

  async lockAllOfLeague(leagueId: string): Promise<void> {
    const contests = await this.prisma.contest.findMany({ where: { leagueId }, select: { id: true } });
    await this.locks.contests(contests.map((contest) => contest.id));
  }

  async deleteAllOfLeague(leagueId: string): Promise<void> {
    await this.prisma.contestEntryPick.deleteMany({ where: { entry: { contest: { leagueId } } } });
    await this.prisma.contestEntrySeasonTeamPick.deleteMany({ where: { entry: { contest: { leagueId } } } });
    await this.prisma.contestEntry.deleteMany({ where: { contest: { leagueId } } });
    await deleteContestConfigurations(this.prisma, this.configurationRows, { contest: { leagueId } });
    await this.prisma.contest.deleteMany({ where: { leagueId } });
  }

  async lockEnteredBySquad(squadId: string): Promise<void> {
    const entries = await this.prisma.contestEntry.findMany({ where: { squadId }, select: { contestId: true } });
    await this.locks.contests(entries.map((entry) => entry.contestId));
  }

  async deleteEntriesOfSquad(squadId: string): Promise<void> {
    await this.prisma.contestEntryPick.deleteMany({ where: { entry: { squadId } } });
    await this.prisma.contestEntrySeasonTeamPick.deleteMany({ where: { entry: { squadId } } });
    await this.prisma.contestEntry.deleteMany({ where: { squadId } });
  }
}
