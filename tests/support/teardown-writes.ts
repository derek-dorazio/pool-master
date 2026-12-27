/**
 * Teardown writes: a test putting back a shared seeded row it changed, or letting go of a link so
 * its own rows can be deleted. They set no test data and make no state a test reads. Each names
 * the shared seeded row it touches: a test that stops touching shared rows needs none of them
 * (rules/testing-rules.md §9A).
 *
 * Test code only.
 */
import type { Prisma, PrismaClient } from '@prisma/client';

/**
 * Lets go of every Season competition's champion link (the migrations' competitions, which outlive
 * the tests' participants), so the participants a test made can be deleted.
 */
export function releaseSeasonChampions(prisma: PrismaClient) {
  return prisma.sportLeagueSeasonCompetition.updateMany({ where: { championParticipantId: { not: null } }, data: { championParticipantId: null } });
}

/** Opens the global championship years again, which an earlier run's settled test may have closed. */
export function reopenChampionshipYears(prisma: PrismaClient, years: readonly number[]) {
  return prisma.championshipYear.updateMany({ where: { id: { in: [...years] } }, data: { status: 'OPEN', settledAt: null } });
}

/** Opens every championship year a test closed again (#4017), so the next test's writes to its events are taken. */
export function reopenEveryChampionshipYear(prisma: PrismaClient) {
  return prisma.championshipYear.updateMany({ where: { status: { not: 'OPEN' } }, data: { status: 'OPEN', settledAt: null } });
}

/** Puts a seeded Season slot's window back as it was before the test changed it. */
export function restoreSeededSlotWindow(
  prisma: PrismaClient | Prisma.TransactionClient,
  slot: { id: string; windowStartsAt: Date | null; windowEndsAt: Date | null; windowStatus: Prisma.SportLeagueSeasonCompetitionSlotUncheckedUpdateInput['windowStatus'] },
) {
  return prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: slot.id }, data: { windowStartsAt: slot.windowStartsAt, windowEndsAt: slot.windowEndsAt, windowStatus: slot.windowStatus } });
}
