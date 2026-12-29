/**
 * Prisma adapter for SyncDueCatalogReader (#2009, #3994): the Seasons that tell whether each synced
 * league is in season, and the slots each plays next, has in progress or waits on. None reads an
 * event's status. Each is a fixed few statements however many leagues and slots there are.
 */
import type { Prisma } from '@prisma/client';
import type { CoveredSlotWithoutGamesView, LeagueSlotInProgressView, SeasonScheduleUnstatedView, SeasonSpanView, SlotAwaitingSettleRow, SlotInPlayOrderRow, SlotNoEventPlaysView, SlotWithoutStartRow, SyncDueCatalogReader } from '@poolmaster/shared/db';
import { ACTIVE_LEAGUE_CONTEST_STATUSES, COMPLETE_SEASON_SCHEDULE_STATES, DECIDED_MATCH_STATUSES, MatchFormat, NOT_OVER_SEASON_SLOT_STATUSES, seasonSlotDueAt, seasonSlotEndsBy, SeasonSlotStatus, slotsDueFirstByLeague, StartPrecision } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import { dayOnlySlotsDueInBand, dayOnlySlotsEndedInBand, seasonSlotDueWhere, seasonSlotInProgressWhere, seasonSlotNotDueWhere } from './prisma-season-slot-started';
import { eventOfSyncedLeagues } from './prisma-synced-event';
import { SLOT_END_SELECT, slotEndsByOf } from './season-slot-select';
import { SLOT_PLACE_SELECT, slotPlaceOf } from './slot-place-select';

/** A contest open or live: one whose covered slots' starts still matter. */
const ACTIVE_CONTEST: Prisma.ContestWhereInput = { status: { in: [...ACTIVE_LEAGUE_CONTEST_STATUSES] } };

export class PrismaSyncDueCatalogReader implements SyncDueCatalogReader {
  constructor(private readonly prisma: ClientFor<'sportCatalog'>) {}

  async findSeasonSpans(sportLeagueIds: readonly string[], now: Date): Promise<SeasonSpanView[]> {
    if (sportLeagueIds.length === 0) return [];
    return this.prisma.sportLeagueSeason.findMany({
      where: { sportLeagueId: { in: [...sportLeagueIds] }, endsAt: { gte: now } },
      select: { sportLeagueId: true, startsAt: true, endsAt: true },
      orderBy: [{ sportLeagueId: 'asc' }, { startsAt: 'asc' }],
    });
  }

  async findSeasonsWithNoSlotToStart(sportLeagueIds: readonly string[]): Promise<SeasonScheduleUnstatedView[]> {
    if (sportLeagueIds.length === 0) return [];
    // A real slot an event plays: what the Season's schedule is measured by.
    const playedByEvent = { isTestData: false, eventSlot: { isNot: null } } as const satisfies Prisma.SportLeagueSeasonCompetitionSlotWhereInput;
    const seasons = await this.prisma.sportLeagueSeason.findMany({
      where: {
        sportLeagueId: { in: [...sportLeagueIds] },
        // Not stated COMPLETE: no source has said, or the feed says INCOMPLETE.
        OR: [{ scheduleState: null }, { scheduleState: { notIn: [...COMPLETE_SEASON_SCHEDULE_STATES] } }],
        AND: [{ slots: { some: playedByEvent } }, { slots: { none: { ...playedByEvent, status: SeasonSlotStatus.SCHEDULED } } }],
      },
      select: { id: true, sportLeagueId: true },
      orderBy: [{ sportLeagueId: 'asc' }, { id: 'asc' }],
    });
    return seasons.map((season) => ({ sportLeagueId: season.sportLeagueId, sportLeagueSeasonId: season.id }));
  }

  async findCoveredSlotsWithoutGames(sportLeagueIds: readonly string[], now: Date): Promise<CoveredSlotWithoutGamesView[]> {
    if (sportLeagueIds.length === 0) return [];
    const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: {
        sportLeagueId: { in: [...sportLeagueIds] },
        isTestData: false,
        // Due to start by the one rule (#3097): a day-only start once its day has begun in its league's zone.
        AND: [{ status: { in: [...NOT_OVER_SEASON_SLOT_STATUSES] } }, seasonSlotDueWhere(now, await dayOnlySlotsDueInBand(this.prisma, now))],
        contestSlots: { some: { contest: ACTIVE_CONTEST } },
        // No event covers it yet, or its event has placed no Game in it.
        OR: [{ eventSlot: null }, { eventSlot: { games: { none: {} } } }],
      },
      select: { id: true, sportLeagueId: true, startsAt: true, ...SLOT_END_SELECT },
      orderBy: [{ sportLeagueId: 'asc' }, { id: 'asc' }],
    });
    return slots.flatMap((slot) => {
      const endsAt = slotEndsByOf(slot);
      return slot.startsAt === null || endsAt === null ? [] : [{ sportLeagueId: slot.sportLeagueId, seasonSlotId: slot.id, startsAt: slot.startsAt, endsAt }];
    });
  }

  async findSlotsNoEventPlays(sportLeagueIds: readonly string[], now: Date): Promise<SlotNoEventPlaysView[]> {
    if (sportLeagueIds.length === 0) return [];
    const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: {
        sportLeagueId: { in: [...sportLeagueIds] },
        isTestData: false,
        status: SeasonSlotStatus.SCHEDULED,
        eventSlot: null,
        // A covered slot with no Games is SLOT_HAS_NO_GAMES.
        contestSlots: { none: { contest: ACTIVE_CONTEST } },
        OR: [
          // A day-only end is stored at its day's 00:00 UTC, never after the end it reads as, so this
          // narrows the read and the end as a time (#3570) decides.
          { endsAt: { lt: now } },
          // An undated slot (#3505): once its Season's schedule is stated complete
          // (`isSeasonScheduleComplete`) and no real slot an event plays is still to finish, no
          // event is still to come for it. Statuses only.
          { endsAt: null, season: {
            scheduleState: { in: [...COMPLETE_SEASON_SCHEDULE_STATES] },
            slots: { none: { isTestData: false, eventSlot: { isNot: null }, status: { in: [...NOT_OVER_SEASON_SLOT_STATUSES] } } },
          } },
        ],
      },
      select: { id: true, sportLeagueId: true, ...SLOT_END_SELECT },
      orderBy: [{ sportLeagueId: 'asc' }, { id: 'asc' }],
    });
    return slots.flatMap((slot): SlotNoEventPlaysView[] => {
      if (slot.endsAt === null) return [{ sportLeagueId: slot.sportLeagueId, seasonSlotId: slot.id, endsAt: null }];
      const endsAt = slotEndsByOf(slot);
      return endsAt === null || endsAt >= now ? [] : [{ sportLeagueId: slot.sportLeagueId, seasonSlotId: slot.id, endsAt }];
    });
  }

  async findSlotsAwaitingSettle(sportLeagueIds: readonly string[]): Promise<SlotAwaitingSettleRow[]> {
    if (sportLeagueIds.length === 0) return [];
    const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: {
        sportLeagueId: { in: [...sportLeagueIds] },
        isTestData: false,
        status: { in: [...NOT_OVER_SEASON_SLOT_STATUSES] },
        contestSlots: { some: { contest: ACTIVE_CONTEST } },
        // Its event's play is over: the feed called it final, or it has Matches and every one is decided.
        eventSlot: {
          OR: [
            { feedFinalAt: { not: null } },
            { rounds: { some: { matches: { some: {} } }, none: { matches: { some: { status: { notIn: [...DECIDED_MATCH_STATUSES] } } } } } },
          ],
        },
      },
      select: {
        id: true,
        sportLeagueId: true,
        status: true,
        endsAt: true,
        endsAtPrecision: true,
        season: { select: { sportLeague: { select: { scoringFamily: true, timeZone: true } } } },
      },
      orderBy: [{ sportLeagueId: 'asc' }, { id: 'asc' }],
    });
    return slots.map((slot) => ({
      sportLeagueId: slot.sportLeagueId,
      seasonSlotId: slot.id,
      scoringFamily: slot.season.sportLeague.scoringFamily,
      status: slot.status,
      endsAt: seasonSlotEndsBy(slot, slot.season.sportLeague.timeZone),
    }));
  }

  async findSlotsWithoutStart(sportLeagueIds: readonly string[]): Promise<SlotWithoutStartRow[]> {
    if (sportLeagueIds.length === 0) return [];
    const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: {
        sportLeagueId: { in: [...sportLeagueIds] },
        isTestData: false,
        status: { in: [...NOT_OVER_SEASON_SLOT_STATUSES] },
        // No posted start, or one that is a day only: a missing time (#3097).
        OR: [{ startsAt: null }, { startsAtPrecision: StartPrecision.DATE }],
        contestSlots: { some: { contest: ACTIVE_CONTEST } },
      },
      select: {
        id: true,
        sportLeagueId: true,
        startsAt: true,
        startsAtPrecision: true,
        windowStartsAt: true,
      },
      orderBy: [{ sportLeagueId: 'asc' }, { id: 'asc' }],
    });
    return slots.map((slot) => ({
      sportLeagueId: slot.sportLeagueId,
      seasonSlotId: slot.id,
      windowStartsAt: slot.windowStartsAt,
      dayOnlyStart: slot.startsAtPrecision === StartPrecision.DATE ? slot.startsAt : null,
    }));
  }

  async findSlotsInPlay(seasonSlotIds: readonly string[]): Promise<SlotInPlayOrderRow[]> {
    if (seasonSlotIds.length === 0) return [];
    const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { id: { in: [...seasonSlotIds] } },
      select: { id: true, status: true, startsAt: true, isTestData: true, ...SLOT_END_SELECT, definition: { select: { key: true, slotKind: true, weekNumber: true, ...SLOT_PLACE_SELECT } } },
      orderBy: { id: 'asc' },
    });
    return slots.map(({ id, status, startsAt, isTestData, definition, ...end }) => ({
      place: { id, startsAt, isTestData, key: definition.key, slotKind: definition.slotKind, weekNumber: definition.weekNumber, ...slotPlaceOf(definition) },
      status,
      startsAt,
      endsAt: slotEndsByOf(end),
    }));
  }

  async findNextSlots(sportLeagueIds: readonly string[], now: Date): Promise<Array<{ sportLeagueId: string; seasonSlotId: string; startsAt: Date }>> {
    if (sportLeagueIds.length === 0) return [];
    // A synced slot still to be played (#2977): not cancelled and not due, its posted start after now
    // whatever the feed's status says (#3010), or a day-only start whose day has not begun (#3097),
    // whose event its league's provider syncs.
    const unstarted: Prisma.SportLeagueSeasonCompetitionSlotWhereInput = {
      isTestData: false,
      ...seasonSlotNotDueWhere(now, await dayOnlySlotsDueInBand(this.prisma, now)),
      eventSlot: { is: { sportEvent: eventOfSyncedLeagues(sportLeagueIds) } },
    };
    // Each league's earliest stored start of each precision: the timed and the day-only slot that
    // could be due first. Which is first is decided by when each is due in its league's zone (#3537).
    const firsts = await this.prisma.sportLeagueSeasonCompetitionSlot.groupBy({
      by: ['sportLeagueId', 'startsAtPrecision'],
      where: unstarted,
      _min: { startsAt: true },
    });
    const candidates = firsts.flatMap((first) => (first._min.startsAt === null
      ? []
      : [{ sportLeagueId: first.sportLeagueId, startsAtPrecision: first.startsAtPrecision, startsAt: first._min.startsAt }]));
    if (candidates.length === 0) return [];
    // One statement, the slots joined to their league's time zone.
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      relationLoadStrategy: 'join',
      where: { AND: [unstarted, { OR: candidates }] },
      select: {
        id: true,
        sportLeagueId: true,
        startsAt: true,
        startsAtPrecision: true,
        season: { select: { sportLeague: { select: { timeZone: true } } } },
      },
      orderBy: [{ sportLeagueId: 'asc' }, { id: 'asc' }],
    });
    return slotsDueFirstByLeague(rows, (row) => row.season.sportLeague.timeZone).flatMap((row) => (row.startsAt === null
      ? []
      : [{ sportLeagueId: row.sportLeagueId, seasonSlotId: row.id, startsAt: row.startsAt }]));
  }

  async findLeaguesWithSlotInProgress(sportLeagueIds: readonly string[], now: Date): Promise<LeagueSlotInProgressView[]> {
    if (sportLeagueIds.length === 0) return [];
    const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { sportLeagueId: { in: [...sportLeagueIds] }, isTestData: false, ...seasonSlotInProgressWhere(now, await dayOnlySlotsDueInBand(this.prisma, now), await dayOnlySlotsEndedInBand(this.prisma, now)) },
      select: { sportLeagueId: true, startsAt: true, startsAtPrecision: true, season: { select: { sportLeague: { select: { timeZone: true } } } } },
      orderBy: [{ sportLeagueId: 'asc' }, { id: 'asc' }],
    });
    // In progress since each slot was due (`seasonSlotDueAt`): a day-only start from its day's local midnight (#3097).
    const since = new Map<string, Date>();
    for (const slot of slots) {
      const dueAt = seasonSlotDueAt(slot, slot.season.sportLeague.timeZone);
      const earliest = since.get(slot.sportLeagueId);
      if (dueAt !== null && (earliest === undefined || dueAt.getTime() < earliest.getTime())) since.set(slot.sportLeagueId, dueAt);
    }
    return [...since].map(([sportLeagueId, inProgressSince]) => ({ sportLeagueId, inProgressSince }));
  }

  async findFieldSlotIds(seasonSlotIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (seasonSlotIds.length === 0) return new Set();
    const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { id: { in: [...seasonSlotIds] }, definition: { matchFormat: MatchFormat.FIELD } }, select: { id: true } });
    return new Set(slots.map((slot) => slot.id));
  }

  async findTimeZones(sportLeagueIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (sportLeagueIds.length === 0) return new Map();
    const leagues = await this.prisma.sportLeague.findMany({ where: { id: { in: [...sportLeagueIds] } }, select: { id: true, timeZone: true } });
    return new Map(leagues.map((league) => [league.id, league.timeZone]));
  }

  async findProviderLeagueIds(sportLeagueProviderMappingIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (sportLeagueProviderMappingIds.length === 0) return new Map();
    const mappings = await this.prisma.sportLeagueProviderMapping.findMany({ where: { id: { in: [...sportLeagueProviderMappingIds] } }, select: { id: true, providerLeagueId: true } });
    return new Map(mappings.map((mapping) => [mapping.id, mapping.providerLeagueId]));
  }
}
