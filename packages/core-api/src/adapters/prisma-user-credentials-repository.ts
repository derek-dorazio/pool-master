import type { PrismaClient } from '@prisma/client';
import type { UserCredentials, UserCredentialsRepository } from '@poolmaster/shared/db';
import { forgettingReads, ReadMemoKey } from '../core/request-read-memo';

/**
 * Prisma adapter for `UserCredentialsRepository`: the one place `passwordHash` is read, and with
 * `PrismaUserRepository.create` (a sign-up's first hash) the only place it is written.
 */
export class PrismaUserCredentialsRepository implements UserCredentialsRepository {
  constructor(private readonly prisma: PrismaClient) {}

  findByUserId(userId: string): Promise<UserCredentials | null> {
    return this.prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true } });
  }

  async setPasswordHash(userId: string, passwordHash: string): Promise<void> {
    await forgettingReads(ReadMemoKey.user, () => this.prisma.user.update({
      where: { id: userId },
      select: { id: true },
      data: { passwordHash },
    }));
  }

  async replacePasswordHash(userId: string, passwordHash: string): Promise<void> {
    await forgettingReads(ReadMemoKey.user, () => this.prisma.user.updateMany({
      where: { id: userId, passwordHash: { not: null } },
      data: { passwordHash },
    }));
  }
}
