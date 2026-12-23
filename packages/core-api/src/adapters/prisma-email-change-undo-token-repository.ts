import type { EmailChangeUndoTokenIssue, EmailChangeUndoTokenRepository, LiveEmailChangeUndoLink } from '@poolmaster/shared/db';
import type { RepositoryClient } from '../core/repository-client';

/** Prisma adapter for `EmailChangeUndoTokenRepository`. */
export class PrismaEmailChangeUndoTokenRepository implements EmailChangeUndoTokenRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async issue(token: EmailChangeUndoTokenIssue): Promise<void> {
    const { pruneBefore, ...row } = token;
    await this.prisma.emailChangeUndoToken.deleteMany({ where: { userId: token.userId, createdAt: { lt: pruneBefore } } });
    await this.prisma.emailChangeUndoToken.create({ select: { id: true }, data: row });
  }

  findLive(tokenHash: string, now: Date): Promise<LiveEmailChangeUndoLink | null> {
    return this.prisma.emailChangeUndoToken.findUnique({
      where: { tokenHash, usedAt: null, cancelledAt: null, expiresAt: { gt: now } },
      select: { userId: true, oldEmail: true },
    });
  }

  async claim(tokenHash: string, now: Date): Promise<Date | null> {
    const claimed = await this.prisma.emailChangeUndoToken.updateMany({
      where: { tokenHash, usedAt: null, cancelledAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (claimed.count !== 1) return null;
    const { createdAt } = await this.prisma.emailChangeUndoToken.findUniqueOrThrow({
      where: { tokenHash },
      select: { createdAt: true },
    });
    return createdAt;
  }

  async cancelIssuedFrom(userId: string, issuedFrom: Date, at: Date): Promise<void> {
    await this.prisma.emailChangeUndoToken.updateMany({
      where: { userId, usedAt: null, cancelledAt: null, createdAt: { gte: issuedFrom } },
      data: { cancelledAt: at },
    });
  }
}
