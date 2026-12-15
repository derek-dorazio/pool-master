import type { UserCredentials, UserCredentialsRepository } from '@poolmaster/shared/db';
import { forgettingReads, ReadMemoKey } from '../core/request-read-memo';
import { updateUser, updateUsersWhere } from './prisma-user-repository';
import type { RepositoryClient } from '../core/repository-client';

/**
 * Prisma adapter for `UserCredentialsRepository`: the one place `passwordHash` is read, and with
 * `PrismaUserRepository.create` (a sign-up's first hash) the only place it is written.
 */
export class PrismaUserCredentialsRepository implements UserCredentialsRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  findByUserId(userId: string): Promise<UserCredentials | null> {
    return this.prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true } });
  }

  async setPasswordHash(userId: string, passwordHash: string): Promise<void> {
    await forgettingReads(ReadMemoKey.user, () => updateUser(this.prisma, userId, { passwordHash }));
  }

  async replacePasswordHash(userId: string, passwordHash: string): Promise<void> {
    await forgettingReads(ReadMemoKey.user, () => updateUsersWhere(this.prisma, { id: userId, passwordHash: { not: null } }, { passwordHash }));
  }
}
