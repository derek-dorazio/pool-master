import type { LeagueCupSettingsRepositories, LeagueCupSettingsTransaction } from '@poolmaster/shared/db';
import { forgettingReads, ReadMemoKey } from '../core/request-read-memo';
import { replaceLeagueCupSettingsRow } from './prisma-league-repository';
import { PrismaPointsProfileRepository } from './prisma-points-profile-repositories';
import type { RepositoryClient } from '../core/repository-client';

/**
 * Binds the cup settings writes to one Prisma interactive transaction per `run` (#2035): the
 * league's own custom points profile is made with the league row that names it. The request's
 * remembered league is forgotten once it has committed.
 */
export class PrismaLeagueCupSettingsTransaction implements LeagueCupSettingsTransaction {
  constructor(private readonly prisma: RepositoryClient) {}

  async run<T>(work: (repos: LeagueCupSettingsRepositories) => Promise<T>): Promise<T> {
    return forgettingReads(ReadMemoKey.league, () => this.prisma.$transaction(async (tx) => work({
      leagues: { replaceCupSettings: (id, settings) => replaceLeagueCupSettingsRow(tx, id, settings) },
      pointsProfiles: new PrismaPointsProfileRepository(tx),
    })));
  }
}
