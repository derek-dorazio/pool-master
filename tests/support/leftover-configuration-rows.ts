import type { PrismaClient } from '@prisma/client';

/**
 * The rules and scoring rows no template and no contest points at (#4044), which the database
 * cannot refuse. A test takes them before and after what it does: the two must be the same, so
 * rows other fixtures left behind do not matter. Test code only.
 */
export async function leftoverConfigurationRowIds(prisma: Pick<PrismaClient, 'contestRulesConfiguration' | 'contestScoringConfiguration'>): Promise<string[]> {
  const nobodys = { where: { template: null, contestConfiguration: null }, select: { id: true }, orderBy: { id: 'asc' } } as const;
  const rows = [...await prisma.contestRulesConfiguration.findMany(nobodys), ...await prisma.contestScoringConfiguration.findMany(nobodys)];
  return rows.map((row) => row.id);
}
