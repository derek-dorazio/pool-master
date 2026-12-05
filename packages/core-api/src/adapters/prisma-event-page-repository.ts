/**
 * Prisma adapter for the EventPageRepository port (#1007).
 */
import type { PrismaClient } from '@prisma/client';
import type { EventPageRepository } from '@poolmaster/shared/db';
import {
  SportEventStatus,
  type EventPage,
  type EventPageAddress,
  type EventPageLookup,
  type EventPageNextSlot,
  type EventPageOffer,
  type Sport,
  NOT_OVER_SPORT_EVENT_STATUSES,
} from '@poolmaster/shared/domain';
import { mapContestConfigTemplate, TEMPLATE_INCLUDE } from './prisma-contest-management-repositories';
import { eventNameIn, eventNamesOf } from './event-names';

/**
 * A page's sport is its sport league's (#2414), and its address reads that sport's and that
 * league's stored URL segments (#2042, #2466).
 */
const SPORT_LEAGUE_SELECT = { name: true, urlSegment: true, sport: { select: { sport: true, urlSegment: true } } } as const;
const ADDRESS_SELECT = { urlSegment: true, sportLeague: { select: SPORT_LEAGUE_SELECT } } as const;
const PAGE_INCLUDE = { redirectTo: { select: ADDRESS_SELECT }, sportLeague: { select: SPORT_LEAGUE_SELECT } } as const;

interface AddressRow {
  urlSegment: string;
  sportLeague: { name: string; urlSegment: string; sport: { sport: Sport; urlSegment: string } };
}

function mapAddress(row: AddressRow): EventPageAddress {
  return {
    sport: row.sportLeague.sport.sport,
    sportUrlSegment: row.sportLeague.sport.urlSegment,
    sportLeagueUrlSegment: row.sportLeague.urlSegment,
    urlSegment: row.urlSegment,
  };
}

function mapEventPage(row: AddressRow & {
  id: string;
  displayOrder: number;
  isActive: boolean;
  redirectTo: AddressRow | null;
  sportLeagueId: string;
  sportLeagueCompetitionSlotId: string;
}): EventPage {
  return {
    id: row.id,
    ...mapAddress(row),
    displayOrder: row.displayOrder,
    isActive: row.isActive,
    redirectTo: row.redirectTo === null ? null : mapAddress(row.redirectTo),
    sportLeagueId: row.sportLeagueId,
    sportLeagueName: row.sportLeague.name,
    sportLeagueCompetitionSlotId: row.sportLeagueCompetitionSlotId,
  };
}

export class PrismaEventPageRepository implements EventPageRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findByUrlSegments(lookup: EventPageLookup): Promise<EventPage | null> {
    // The page segment is unique site-wide (#2414); the sport segment, and the sport league's
    // when the address names one, must also be the page's.
    const row = await this.prisma.eventPage.findUnique({ where: { urlSegment: lookup.urlSegment }, include: PAGE_INCLUDE });
    if (row === null || row.sportLeague.sport.urlSegment !== lookup.sportUrlSegment) return null;
    if (lookup.sportLeagueUrlSegment !== null && row.sportLeague.urlSegment !== lookup.sportLeagueUrlSegment) return null;
    return mapEventPage(row);
  }

  async findActive(sport?: Sport): Promise<EventPage[]> {
    // Grouped by sport in the sports' own display order, then each sport's pages in theirs.
    const rows = await this.prisma.eventPage.findMany({
      where: { isActive: true, ...(sport !== undefined && { sportLeague: { sport: { sport } } }) },
      include: PAGE_INCLUDE,
      orderBy: [{ sportLeague: { sport: { displayOrder: 'asc' } } }, { displayOrder: 'asc' }, { urlSegment: 'asc' }],
    });
    return rows.map(mapEventPage);
  }

  async findOffers(eventPageIds: readonly string[]): Promise<EventPageOffer[]> {
    if (eventPageIds.length === 0) {
      return [];
    }
    const rows = await this.prisma.eventPageOffer.findMany({
      // A disabled setup is left out, as Create contest refuses it, and so is a switched-off
      // sport league's offer (#1812), as Create contest offers none of its events.
      where: { eventPageId: { in: [...eventPageIds] }, template: { active: true }, eventPage: { sportLeague: { isActive: true } } },
      include: { template: { include: TEMPLATE_INCLUDE } },
      relationLoadStrategy: 'join',
      orderBy: [{ eventPageId: 'asc' }, { sortOrder: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      eventPageId: row.eventPageId,
      template: mapContestConfigTemplate(row.template),
      sortOrder: row.sortOrder,
      isPrimary: row.isPrimary,
    }));
  }

  async findSlotsNotOver(sportLeagueCompetitionSlotIds: readonly string[]): Promise<EventPageNextSlot[][]> {
    if (sportLeagueCompetitionSlotIds.length === 0) return [];
    // A Season slot is shown through the event that owns it (#2010); one no event owns yet is left out.
    const rows = await this.prisma.sportEventSlot.findMany({
      where: {
        seasonSlot: { sportLeagueCompetitionSlotId: { in: [...new Set(sportLeagueCompetitionSlotIds)] } },
        sportEvent: { status: { in: [...NOT_OVER_SPORT_EVENT_STATUSES] } },
      },
      select: {
        sportLeagueSeasonCompetitionSlotId: true,
        seasonSlot: { select: { sportLeagueCompetitionSlotId: true, season: { select: { championshipYear: true } } } },
        sportEvent: { select: { id: true, name: true, startDate: true, endDate: true, status: true } },
      },
      orderBy: [{ sportEvent: { startDate: 'asc' } }, { id: 'asc' }],
    });
    const names = await eventNamesOf(this.prisma, rows.map((row) => row.sportEvent));
    return sportLeagueCompetitionSlotIds.map((definitionId) => {
      const slots = rows.filter((row) => row.seasonSlot.sportLeagueCompetitionSlotId === definitionId);
      // The slot under way comes first, then the rest soonest first.
      const underWay = slots.filter((row) => row.sportEvent.status === SportEventStatus.IN_PROGRESS);
      const rest = slots.filter((row) => row.sportEvent.status !== SportEventStatus.IN_PROGRESS);
      return [...underWay, ...rest].map((row) => ({
        seasonSlotId: row.sportLeagueSeasonCompetitionSlotId,
        sportEventId: row.sportEvent.id,
        ...eventNameIn(names, row.sportEvent.id),
        championshipYear: row.seasonSlot.season.championshipYear,
        startDate: row.sportEvent.startDate,
        endDate: row.sportEvent.endDate,
      }));
    });
  }
}
