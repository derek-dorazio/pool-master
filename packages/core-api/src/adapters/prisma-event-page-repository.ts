/**
 * Prisma adapter for the EventPageRepository port (#1007).
 */
import type { EventPageOfferRow, EventPageRepository, EventPageRow } from '@poolmaster/shared/db';
import type { EventPageLookup, Sport } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';

/** A page's own row; a page is found and listed by its league's and sport's columns, which are asked of the sport catalog. */
const PAGE_SELECT = {
  id: true,
  urlSegment: true,
  displayOrder: true,
  isActive: true,
  redirectTo: { select: { urlSegment: true, sportLeagueId: true } },
  sportLeagueId: true,
  sportLeagueCompetitionSlotId: true,
} as const;

export class PrismaEventPageRepository implements EventPageRepository {
  constructor(private readonly prisma: ClientFor<'eventPages'>) {}

  async findByUrlSegments(lookup: EventPageLookup): Promise<EventPageRow | null> {
    // The page segment is unique site-wide (#2414); the sport segment, and the sport league's
    // when the address names one, must also be the page's.
    return this.prisma.eventPage.findUnique({
      where: {
        urlSegment: lookup.urlSegment,
        sportLeague: {
          sport: { urlSegment: lookup.sportUrlSegment },
          ...(lookup.sportLeagueUrlSegment !== null && { urlSegment: lookup.sportLeagueUrlSegment }),
        },
      },
      select: PAGE_SELECT,
    });
  }

  async findActive(sport?: Sport): Promise<EventPageRow[]> {
    // Grouped by sport in the sports' own display order, then each sport's pages in theirs.
    return this.prisma.eventPage.findMany({
      where: { isActive: true, ...(sport !== undefined && { sportLeague: { sport: { sport } } }) },
      select: PAGE_SELECT,
      orderBy: [{ sportLeague: { sport: { displayOrder: 'asc' } } }, { displayOrder: 'asc' }, { urlSegment: 'asc' }],
    });
  }

  async findOffers(eventPageIds: readonly string[]): Promise<EventPageOfferRow[]> {
    if (eventPageIds.length === 0) return [];
    return this.prisma.eventPageOffer.findMany({
      // A disabled setup is left out, as Create contest refuses it, and so is a switched-off
      // sport league's offer (#1812), as Create contest offers none of its events.
      where: { eventPageId: { in: [...eventPageIds] }, template: { active: true }, eventPage: { sportLeague: { isActive: true } } },
      select: { id: true, eventPageId: true, templateId: true, sortOrder: true, isPrimary: true },
      orderBy: [{ eventPageId: 'asc' }, { sortOrder: 'asc' }],
    });
  }
}
