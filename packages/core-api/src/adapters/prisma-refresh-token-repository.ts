import type { RefreshTokenIssue, RefreshTokenRepository, StoredRefreshToken } from '@poolmaster/shared/db';
import type { ClientFor } from '../composition/model-owners';

/** Prisma adapter for `RefreshTokenRepository`. */
export class PrismaRefreshTokenRepository implements RefreshTokenRepository {
  constructor(private readonly prisma: ClientFor<'auth'>) {}

  findByTokenHash(tokenHash: string): Promise<StoredRefreshToken | null> {
    return this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      select: {
        id: true,
        userId: true,
        sessionId: true,
        expiresAt: true,
        revokedAt: true,
        rotatedAt: true,
      },
    });
  }

  async issue(token: RefreshTokenIssue): Promise<void> {
    await this.prisma.refreshToken.create({
      select: { id: true },
      data: {
        tokenHash: token.tokenHash,
        sessionId: token.sessionId,
        userId: token.userId,
        expiresAt: token.expiresAt,
      },
    });
  }

  async rotate(id: string, at: Date): Promise<boolean> {
    const { count } = await this.prisma.refreshToken.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: at, rotatedAt: at },
    });
    return count === 1;
  }

  async revokeByTokenHash(tokenHash: string, at: Date): Promise<number> {
    const { count } = await this.prisma.refreshToken.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: at },
    });
    return count;
  }

  async revokeSession(userId: string, sessionId: string, at: Date): Promise<number> {
    const { count } = await this.prisma.refreshToken.updateMany({
      where: { userId, sessionId, revokedAt: null },
      data: { revokedAt: at },
    });
    return count;
  }

  async revokeAllOfUser(userId: string, at: Date, keepTokenHash: string | null): Promise<number> {
    const { count } = await this.prisma.refreshToken.updateMany({
      where: keepTokenHash === null
        ? { userId, revokedAt: null }
        : { userId, revokedAt: null, NOT: { tokenHash: keepTokenHash } },
      data: { revokedAt: at },
    });
    return count;
  }

  async deleteAllOfUser(userId: string): Promise<void> {
    await this.prisma.refreshToken.deleteMany({ where: { userId } });
  }

  async deleteBatchExpiredBefore(expiredBefore: Date, limit: number): Promise<number> {
    const batch = await this.prisma.refreshToken.findMany({
      where: { expiresAt: { lt: expiredBefore } },
      select: { id: true },
      take: limit,
    });
    if (batch.length === 0) return 0;
    const { count } = await this.prisma.refreshToken.deleteMany({
      where: { id: { in: batch.map((row) => row.id) } },
    });
    return count;
  }
}
