/** Prisma adapter for SetTemplateReader: the active contest setups that list a slot and pick from its tier set. */

import type { SetTemplateReader } from '@poolmaster/shared/db';
import { SET_READING_CONTEST_TYPES, type SetTemplateListing } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import { memoizedReadGroups, ReadMemoKey } from '../core/request-read-memo';

export class PrismaSetTemplateReader implements SetTemplateReader {
  constructor(private readonly prisma: ClientFor<'contests'>) {}

  async findListings(slotDefinitionIds: readonly string[]): Promise<ReadonlyMap<string, SetTemplateListing[]>> {
    if (slotDefinitionIds.length === 0) return new Map();
    return memoizedReadGroups(this.prisma, ReadMemoKey.sportEventSetTemplates, [...new Set(slotDefinitionIds)], async (missing) => {
      const rows = await this.prisma.contestConfigTemplateSlot.findMany({
        // Through the definition, whose key gives the sport league the foreign key's index leads on.
        where: { definition: { id: { in: [...missing] } }, template: { active: true, contestType: { in: [...SET_READING_CONTEST_TYPES] } } },
        select: { sportLeagueCompetitionSlotId: true, template: { select: { id: true, coverageMode: true, contestType: true } } },
        relationLoadStrategy: 'join',
      });
      // A definition no such template lists is remembered as empty, so it is not asked again.
      const listings = new Map<string, SetTemplateListing[]>(missing.map((id) => [id, []]));
      for (const { sportLeagueCompetitionSlotId, template: { id, coverageMode, contestType } } of rows) {
        listings.get(sportLeagueCompetitionSlotId)?.push({ templateId: id, coverageMode, contestType });
      }
      return listings;
    });
  }
}
