/**
 * A Season competition's and phase's status are worked out from their slots and competitions
 * (`SeasonCompetitionStatusService`, #2158), never set by hand. A test that finishes a slot runs
 * that refresh, as the job its slot's move queues would.
 *
 * Test code only.
 */
import type { PrismaClient } from '@prisma/client';
import { buildSeasonCompetitionStatusService } from '../../packages/core-api/src/composition/services';
import { adaptersOver, seedUnit } from './adapters-over';

/**
 * Refreshes the Season competition's status (and champion) from its slots, its phase moving with
 * it from its competitions (#3830), as an event's derivations do. Its follow-up jobs go on the in-memory queue, and no
 * finding is raised.
 */
export async function refreshSeasonCompetitionAndPhase(prisma: PrismaClient, seasonCompetitionId: string): Promise<void> {
  const service = buildSeasonCompetitionStatusService(adaptersOver(prisma), {
    findings: { raise: async () => undefined, resolveOfSeasonSlot: async () => 0 },
  });
  await seedUnit(prisma, async () => service.refreshCompetition(seasonCompetitionId));
}
