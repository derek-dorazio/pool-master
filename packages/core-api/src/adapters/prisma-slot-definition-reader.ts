/** Prisma adapter for SlotDefinitionReader (#2011): what a league's slot definitions are called, and the mapping its events sync reads. */

import type { SlotDefinitionName, SlotDefinitionReader } from '@poolmaster/shared/db';
import { compareCoveredSlots, ProviderSyncKind, type ContestTemplateSlot } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import { mapTemplateSlot, TEMPLATE_SLOT_DEFINITION_SELECT } from './template-slot-select';

export class PrismaSlotDefinitionReader implements SlotDefinitionReader {
  constructor(private readonly prisma: ClientFor<'sportCatalog'>) {}

  async findEventsMappingAt(sportLeagueId: string, providerId: string): Promise<string | null> {
    const row = await this.prisma.sportLeagueSyncProvider.findUnique({
      where: { sportLeagueId_syncKind: { sportLeagueId, syncKind: ProviderSyncKind.EVENTS }, sportLeagueProviderMapping: { providerLeague: { providerId } } },
      select: { sportLeagueProviderMappingId: true },
    });
    return row?.sportLeagueProviderMappingId ?? null;
  }

  async findNames(slotDefinitionIds: readonly string[]): Promise<SlotDefinitionName[]> {
    if (slotDefinitionIds.length === 0) return [];
    const rows = await this.prisma.sportLeagueCompetitionSlot.findMany({
      where: { id: { in: [...new Set(slotDefinitionIds)] } },
      select: { id: true, key: true, slotKind: true, weekNumber: true, name: true },
      orderBy: { key: 'asc' },
    });
    return rows.map(({ id, ...row }) => ({ slotDefinitionId: id, ...row }));
  }

  async findOfSportLeague(sportLeagueId: string, slotDefinitionIds: readonly string[]): Promise<ContestTemplateSlot[]> {
    if (slotDefinitionIds.length === 0) return [];
    const rows = await this.prisma.sportLeagueCompetitionSlot.findMany({
      where: { sportLeagueId, id: { in: [...slotDefinitionIds] } },
      select: TEMPLATE_SLOT_DEFINITION_SELECT,
    });
    return rows.map(mapTemplateSlot).sort(compareCoveredSlots);
  }
}
