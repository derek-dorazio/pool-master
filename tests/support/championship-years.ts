import type { PrismaClient } from '@prisma/client';

/**
 * Gives a test the ChampionshipYear rows its Seasons and closed years name (#2666), as the
 * migration that adds a Season does: a row per year, made on first use, left for later tests.
 */
export async function ensureChampionshipYears(prisma: Pick<PrismaClient, 'championshipYear'>, years: readonly number[]): Promise<void> {
  await prisma.championshipYear.createMany({ data: years.map((id) => ({ id })), skipDuplicates: true });
}
