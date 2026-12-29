import type { PasswordResetTokenIssue, PasswordResetTokenRepository } from '@poolmaster/shared/db';
import type { ClientFor } from '../composition/model-owners';

/** Prisma adapter for `PasswordResetTokenRepository`. */
export class PrismaPasswordResetTokenRepository implements PasswordResetTokenRepository {
  constructor(private readonly prisma: ClientFor<'auth'>) {}

  countIssuedSince(userId: string, since: Date): Promise<number> {
    return this.prisma.passwordResetToken.count({ where: { userId, createdAt: { gt: since } } });
  }

  async deleteIssuedBefore(userId: string, issuedBefore: Date): Promise<void> {
    await this.prisma.passwordResetToken.deleteMany({ where: { userId, createdAt: { lt: issuedBefore } } });
  }

  async cancelOpen(userId: string, at: Date): Promise<number> {
    const { count } = await this.prisma.passwordResetToken.updateMany({
      where: { userId, usedAt: null, cancelledAt: null },
      data: { cancelledAt: at },
    });
    return count;
  }

  issue(token: PasswordResetTokenIssue): Promise<{ id: string }> {
    return this.prisma.passwordResetToken.create({
      select: { id: true },
      data: {
        userId: token.userId,
        tokenHash: token.tokenHash,
        expiresAt: token.expiresAt,
        createdAt: token.createdAt,
      },
    });
  }

  async isLive(tokenHash: string, now: Date): Promise<boolean> {
    const live = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash, usedAt: null, cancelledAt: null, expiresAt: { gt: now } },
      select: { id: true },
    });
    return live !== null;
  }

  async claim(tokenHash: string, now: Date): Promise<string | null> {
    const claimed = await this.prisma.passwordResetToken.updateMany({
      where: { tokenHash, usedAt: null, cancelledAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (claimed.count !== 1) return null;
    const { userId } = await this.prisma.passwordResetToken.findUniqueOrThrow({
      where: { tokenHash },
      select: { userId: true },
    });
    return userId;
  }

  async deleteAllOfUser(userId: string): Promise<void> {
    await this.prisma.passwordResetToken.deleteMany({ where: { userId } });
  }
}
