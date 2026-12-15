/**
 * Prisma adapter for EmailOptOutRepository (#844 slice 5): the categories of email each user
 * turned off. A row means off; no row means on.
 */

import type { EmailOptOutRepository } from '@poolmaster/shared/db';
import type { OptionalEmailCategory } from '@poolmaster/shared/domain';
import type { RepositoryClient } from '../core/repository-client';

export class PrismaEmailOptOutRepository implements EmailOptOutRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async findByUser(userId: string): Promise<OptionalEmailCategory[]> {
    const rows = await this.prisma.emailOptOut.findMany({ where: { userId }, select: { category: true } });
    return rows.map((row) => row.category);
  }

  async isOptedOut(userId: string, category: OptionalEmailCategory): Promise<boolean> {
    const row = await this.prisma.emailOptOut.findUnique({
      where: { userId_category: { userId, category } },
      select: { id: true },
    });
    return row !== null;
  }

  async findOptedOutUsers(userIds: readonly string[], category: OptionalEmailCategory): Promise<Set<string>> {
    if (userIds.length === 0) return new Set();
    const rows = await this.prisma.emailOptOut.findMany({
      where: { userId: { in: [...new Set(userIds)] }, category },
      select: { userId: true },
    });
    return new Set(rows.map((row) => row.userId));
  }

  async setOptedOut(userId: string, category: OptionalEmailCategory, optedOut: boolean): Promise<void> {
    if (optedOut) {
      // ON CONFLICT DO NOTHING: turning off a category that is already off changes nothing.
      await this.prisma.emailOptOut.createMany({ data: [{ userId, category }], skipDuplicates: true });
    } else {
      await this.prisma.emailOptOut.deleteMany({ where: { userId, category } });
    }
  }
}
