/**
 * A Season competition's and phase's status are worked out from their slots and competitions
 * (`SeasonCompetitionStatusService`, #2158), never set by hand. A test that finishes a slot runs
 * that refresh, as the job its slot's move queues would.
 *
 * Test code only.
 */
import type { PrismaClient } from '@prisma/client';
import { testDomainEvents } from './domain-events';
import { buildSeasonCompetitionStatusService } from '../../packages/core-api/src/composition/services';
import { adaptersOver } from './adapters-over';

/**
 * Refreshes the Season competition's status (and champion) from its slots, then its phase's from
 * its competitions, as the refresh jobs do. Its follow-up jobs go on the in-memory queue, and no
 * finding is raised.
 */
export async function refreshSeasonCompetitionAndPhase(prisma: PrismaClient, seasonCompetitionId: string): Promise<void> {
  const service = buildSeasonCompetitionStatusService(adaptersOver(prisma), {
    domainEvents: testDomainEvents(),
    findings: { raise: async () => undefined, resolveOfSeasonSlot: async () => 0 },
  });
  await service.refreshCompetition(seasonCompetitionId);
  const competition = await prisma.sportLeagueSeasonCompetition.findUniqueOrThrow({
    where: { id: seasonCompetitionId },
    select: { sportLeagueSeasonId: true, sportLeaguePhaseId: true },
  });
  const phase = await prisma.sportLeagueSeasonPhase.findUniqueOrThrow({
    where: { sportLeagueSeasonId_sportLeaguePhaseId: { sportLeagueSeasonId: competition.sportLeagueSeasonId, sportLeaguePhaseId: competition.sportLeaguePhaseId } },
    select: { id: true },
  });
  await service.refreshPhase(phase.id);
}
