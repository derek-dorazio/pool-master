import type { PrismaClient } from '@prisma/client';
import { ChampionshipYearStatus } from '@poolmaster/shared/domain';

/**
 * Gives a test the ChampionshipYear rows its Seasons and closed years name (#2666), as the
 * migration that adds a Season does: a row per year, made on first use, left for later tests.
 */
export async function ensureChampionshipYears(prisma: Pick<PrismaClient, 'championshipYear'>, years: readonly number[]): Promise<void> {
  await prisma.championshipYear.createMany({ data: years.map((id) => ({ id })), skipDuplicates: true });
}

/**
 * The hourly check having begun to close the event's championship year (#4017): CLOSING, from which
 * nothing changes the year's Seasons, slots, events or results. The year is one row every league
 * shares: `cleanupTestData` opens it again. Answers the year.
 */
export async function beginClosingYearOf(prisma: Pick<PrismaClient, 'championshipYear' | 'sportEvent'>, sportEventId: string): Promise<number> {
  const { sportLeagueSeason } = await prisma.sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { sportLeagueSeason: { select: { championshipYear: true } } } });
  await prisma.championshipYear.update({ where: { id: sportLeagueSeason.championshipYear }, data: { status: ChampionshipYearStatus.CLOSING } });
  return sportLeagueSeason.championshipYear;
}
