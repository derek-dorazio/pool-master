/**
 * Prisma adapter for the EventPageRepository port (#1007).
 */
import type { Prisma } from '@prisma/client';
import type { EventPageRepository } from '@poolmaster/shared/db';
import {
  hasSeasonSlotStarted,
  type EventPage,
  type EventPageAddress,
  type EventPageLookup,
  type EventPageNextSlot,
  type EventPageOffer,
  type Sport,
  NOT_OVER_SPORT_EVENT_STATUSES,
  NOT_OVER_SEASON_SLOT_STATUSES,
} from '@poolmaster/shared/domain';
import { mapContestConfigTemplate, TEMPLATE_INCLUDE } from './prisma-contest-management-repositories';
import { eventNameIn, eventNamesOf } from './event-names';
import { eventKindSyncProvidersOf, NAMED_AT_OUR_KEYS_COUNT, SYNC_PROVIDER_SELECT } from './prisma-sync-provider';
import type { RepositoryClient } from '../core/repository-client';

/**
 * A page's sport is its sport league's (#2414), and its address reads that sport's and that
 * league's stored URL segments (#2042, #2466).
 */
const SPORT_LEAGUE_SELECT = { name: true, urlSegment: true, sport: { select: { sport: true, urlSegment: true } } } as const;
const ADDRESS_SELECT = { urlSegment: true, sportLeague: { select: SPORT_LEAGUE_SELECT } } as const;
const PAGE_INCLUDE = { redirectTo: { select: ADDRESS_SELECT }, sportLeague: { select: SPORT_LEAGUE_SELECT } } as const;

/** Grouped by sport in the sports' own display order, then each sport's pages in theirs. */
const PAGE_ORDER = [{ sportLeague: { sport: { displayOrder: 'asc' } } }, { displayOrder: 'asc' }, { urlSegment: 'asc' }] as const satisfies Prisma.EventPageOrderByWithRelationInput[];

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

/** Soonest first, and a slot with no date yet after every dated one. */
function byDateUndatedLast(left: Date | null, right: Date | null): number {
  if (left === null || right === null) return Number(left === null) - Number(right === null);
  return left.getTime() - right.getTime();
}

export class PrismaEventPageRepository implements EventPageRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async findByUrlSegments(lookup: EventPageLookup): Promise<EventPage | null> {
    // The page segment is unique site-wide (#2414); the sport segment, and the sport league's
    // when the address names one, must also be the page's.
    const row = await this.prisma.eventPage.findUnique({ where: { urlSegment: lookup.urlSegment }, include: PAGE_INCLUDE });
    if (row === null || row.sportLeague.sport.urlSegment !== lookup.sportUrlSegment) return null;
    if (lookup.sportLeagueUrlSegment !== null && row.sportLeague.urlSegment !== lookup.sportLeagueUrlSegment) return null;
    return mapEventPage(row);
  }

  async findActive(sport?: Sport): Promise<EventPage[]> {
    const rows = await this.prisma.eventPage.findMany({
      where: { isActive: true, ...(sport !== undefined && { sportLeague: { sport: { sport } } }) },
      include: PAGE_INCLUDE,
      orderBy: [...PAGE_ORDER],
    });
    return rows.map(mapEventPage);
  }

  async findActiveOfEvents(sportEventIds: readonly string[]): Promise<EventPage[]> {
    if (sportEventIds.length === 0) return [];
    const rows = await this.prisma.eventPage.findMany({
      where: { isActive: true, definition: { seasonSlots: { some: { eventSlot: { sportEventId: { in: [...sportEventIds] } } } } } },
      include: PAGE_INCLUDE,
      orderBy: [...PAGE_ORDER],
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

  async findSlotsNotOver(sportLeagueCompetitionSlotIds: readonly string[], now: Date): Promise<EventPageNextSlot[][]> {
    if (sportLeagueCompetitionSlotIds.length === 0) return [];
    // A Season slot is shown through the event that owns it (#2010); one no event owns yet is left
    // out, and so is one whose own play is over (#2623).
    const rows = await this.prisma.sportEventSlot.findMany({
      where: {
        seasonSlot: {
          sportLeagueCompetitionSlotId: { in: [...new Set(sportLeagueCompetitionSlotIds)] },
          status: { in: [...NOT_OVER_SEASON_SLOT_STATUSES] },
        },
        sportEvent: { status: { in: [...NOT_OVER_SPORT_EVENT_STATUSES] } },
      },
      select: {
        sportLeagueSeasonCompetitionSlotId: true,
        seasonSlot: {
          select: {
            sportLeagueCompetitionSlotId: true, status: true, isTestData: true,
            startsAt: true, startsAtPrecision: true, endsAt: true, windowStartsAt: true, windowEndsAt: true,
            season: { select: { championshipYear: true } },
          },
        },
        // Its league's syncs and whether our keys name it: whether a test slot's start is fed (#3706).
        sportEvent: { select: { id: true, name: true, startDate: true, status: true, sportLeagueSeason: { select: { sportLeague: { select: SYNC_PROVIDER_SELECT } } }, _count: NAMED_AT_OUR_KEYS_COUNT } },
      },
      // Each count a lateral subquery on the event (`NAMED_AT_OUR_KEYS_COUNT`).
      relationLoadStrategy: 'join',
      orderBy: { id: 'asc' },
    });
    const names = await eventNamesOf(this.prisma, rows.map((row) => row.sportEvent));
    const slots = rows.map((row) => {
      const { seasonSlot } = row;
      // The slot's own dates, never its event's (#2623): its games', else its published window.
      const placed = seasonSlot.startsAt !== null;
      return {
        definitionId: seasonSlot.sportLeagueCompetitionSlotId,
        slot: {
          seasonSlotId: row.sportLeagueSeasonCompetitionSlotId,
          sportEventId: row.sportEvent.id,
          ...eventNameIn(names, row.sportEvent.id),
          championshipYear: seasonSlot.season.championshipYear,
          startDate: placed ? seasonSlot.startsAt : seasonSlot.windowStartsAt,
          endDate: placed ? seasonSlot.endsAt : seasonSlot.windowEndsAt,
          hasStarted: hasSeasonSlotStarted(seasonSlot, { ...row.sportEvent, kindSyncProviders: eventKindSyncProvidersOf(row.sportEvent.sportLeagueSeason.sportLeague, seasonSlot.isTestData, row.sportEvent._count) }, now),
        },
      };
    });
    return sportLeagueCompetitionSlotIds.map((definitionId) => slots
      .filter((each) => each.definitionId === definitionId)
      .map(({ slot }) => slot)
      // The slot under way comes first, then the rest soonest first, and an undated one last.
      .sort((left, right) => Number(right.hasStarted) - Number(left.hasStarted) || byDateUndatedLast(left.startDate, right.startDate)));
  }
}
