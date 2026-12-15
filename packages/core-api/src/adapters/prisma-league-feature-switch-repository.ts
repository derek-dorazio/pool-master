/**
 * Prisma adapter for the LeagueFeatureSwitchRepository port (#2667): a league's championship and
 * cups switches, and the setup guide step they complete.
 */

import type { LeagueFeatureSwitches, LeagueFeatureSwitchRepository } from '@poolmaster/shared/db';
import { forgettingReads, ReadMemoKey } from '../core/request-read-memo';
import type { RepositoryClient } from '../core/repository-client';

export class PrismaLeagueFeatureSwitchRepository implements LeagueFeatureSwitchRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  /** Two writes in one transaction: both switches, then the guide step's time while it is unset. */
  async save(leagueId: string, switches: LeagueFeatureSwitches, chosenAt: Date): Promise<void> {
    // The league row changes, so a league remembered for this request is read again (#1176).
    await forgettingReads(ReadMemoKey.league, () => this.prisma.$transaction([
      this.prisma.league.update({
        where: { id: leagueId },
        data: { championshipSwitch: switches.championshipSwitch, cupsSwitch: switches.cupsSwitch },
      }),
      this.prisma.league.updateMany({
        where: { id: leagueId, setupGuideChampionshipsChosenAt: null },
        data: { setupGuideChampionshipsChosenAt: chosenAt },
      }),
    ]));
  }
}
