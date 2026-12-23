/**
 * The sync tick's reads (#2009), on Prisma: the Seasons that tell whether each synced league is in
 * season, the slots each plays next, and the synced events whose Games are due or in play. Neither reads an event's status. Each is a fixed few
 * statements however many leagues, slots and Games there are.
 */

import type { Prisma } from '@prisma/client';
import type { BoxScoreGameView, BoxScoreLeagueRef, CompletedFieldEventView, CorrectionWindowLeagueRef, CoveredSlotAwaitingSettleView, CoveredSlotWithoutGamesView, CoveredSlotWithoutStartView, GameNotStartedView, LeagueSlotInProgressView, LiveEventView, OverdueGameView, SeasonScheduleUnstatedView, SeasonSpanView, SlotNoEventPlaysView, SyncDueWorkReader, SyncedLeagueRef, UndatedGameView } from '@poolmaster/shared/db';
import { ContestStatus, seasonSlotDueAt, seasonSlotEndsBy, slotsDueFirstByLeague, gameStartSpan, gameKickoffWithPrecisionOf, MatchFormat, MatchStatus, overdueStartCutoff, SportEventStatus, StartPrecision, PLAYER_PICK_CONTEST_TYPES, ProviderSyncKind, ProviderSyncRunStatus, COMPLETE_SEASON_SCHEDULE_STATES, SeasonSlotStatus, type FieldWindowSlot, ACTIVE_LEAGUE_CONTEST_STATUSES, DECIDED_MATCH_STATUSES, NOT_OVER_SEASON_SLOT_STATUSES, DAY_MS, DAY_ONLY_BAND_MS, sportEventEndsBy } from '@poolmaster/shared/domain';
import { dayOnlyGamesDueForScoresInBand, gameInPlayWhere } from './prisma-game-in-play';
import { gameKickoffTimeMissingWhere, gameKickoffWhere } from './prisma-game-kickoff';
import { COVERED_SLOT_ORDER, COVERED_SLOT_PLAY_ORDER_SELECT, inPlayOrder } from './prisma-contest-repository';
import { eventOfSyncedLeagues, REAL_EVENT } from './prisma-synced-event';
import { dayOnlySlotsDueInBand, dayOnlySlotsEndedInBand, seasonSlotDueWhere, seasonSlotInProgressWhere, seasonSlotNotDueWhere } from './prisma-season-slot-started';
import { SLOT_END_SELECT, slotEndsByOf, UNDECIDED_FIELD_ROUND_WHERE } from './season-slot-select';
import type { RepositoryClient } from '../core/repository-client';

/** A real event of one of the leagues that their provider syncs (#2338): the tick never pulls a test event. */
function syncedEventOf(leagues: readonly SyncedLeagueRef[]): Prisma.SportEventWhereInput {
  return eventOfSyncedLeagues(leagues.map((league) => league.sportLeagueId));
}

/** A contest open or live: one whose covered slots' starts still matter. */
const ACTIVE_CONTEST: Prisma.ContestWhereInput = { status: { in: [...ACTIVE_LEAGUE_CONTEST_STATUSES] } };

/** An active template of a contest type that picks players. */
const PLAYER_PICK_TEMPLATE: Prisma.ContestConfigTemplateWhereInput = { contestType: { in: [...PLAYER_PICK_CONTEST_TYPES] }, active: true };

/**
 * A contest picking players whose slots' box scores are still read: open or live, or settled
 * (`endsAt` is when it settled) at or after the league's correction window opened.
 */
function boxScoreReadingContest(correctionsSince: Date): Prisma.ContestWhereInput {
  return {
    contestType: { in: [...PLAYER_PICK_CONTEST_TYPES] },
    OR: [
      { status: { in: [...ACTIVE_LEAGUE_CONTEST_STATUSES] } },
      { status: ContestStatus.COMPLETED, endsAt: { gte: correctionsSince } },
    ],
  };
}

export class PrismaSyncDueWorkReader implements SyncDueWorkReader {
  constructor(private readonly prisma: Pick<RepositoryClient, 'sportLeagueSeason' | 'sportLeagueSeasonCompetitionSlot' | 'sportEventRoundMatchGame' | 'providerSyncRun' | 'sportLeaguePositionProviderMapping' | 'contestConfigTemplate' | 'sportEvent'>) {}

  async findPlayerPickLeagueIds(input: { leagues: readonly SyncedLeagueRef[] }): Promise<Set<string>> {
    if (input.leagues.length === 0) return new Set();
    const rows = await this.prisma.contestConfigTemplate.findMany({
      where: { ...PLAYER_PICK_TEMPLATE, sportLeagueId: { in: input.leagues.map((league) => league.sportLeagueId) } },
      select: { sportLeagueId: true },
      distinct: ['sportLeagueId'],
    });
    return new Set(rows.map((row) => row.sportLeagueId));
  }

  async findBoxScoreGames(input: { leagues: readonly BoxScoreLeagueRef[]; now: Date }): Promise<BoxScoreGameView[]> {
    if (input.leagues.length === 0) return [];
    const games = await this.prisma.sportEventRoundMatchGame.findMany({
      where: {
        AND: [
          { OR: [gameInPlayWhere(input.now, await dayOnlyGamesDueForScoresInBand(this.prisma, input.now, { sportLeagueIds: input.leagues.map((league) => league.sportLeagueId) })), { status: MatchStatus.COMPLETED }] },
          // Once for the read, not in each league's branch below: inside an OR, Postgres cannot
          // check it against each event's own slots, so it hashed every Season slot once per
          // league (#2840).
          { eventSlot: { sportEvent: REAL_EVENT } },
          {
            // Each league with its own correction window.
            OR: input.leagues.map((league) => ({
              eventSlot: {
                sportEvent: {
                  sportLeagueId: league.sportLeagueId,
                  sportLeague: { contestConfigTemplates: { some: PLAYER_PICK_TEMPLATE } },
                },
                seasonSlot: { contestSlots: { some: { contest: boxScoreReadingContest(league.correctionsSince) } } },
              },
            })),
          },
        ],
      },
      select: { id: true, sportEventId: true, eventSlot: { select: { sportEvent: { select: { sportLeagueId: true } } } } },
      orderBy: [{ sportEventId: 'asc' }, { id: 'asc' }],
    });
    return games.map((game) => ({ sportLeagueId: game.eventSlot.sportEvent.sportLeagueId, sportEventId: game.sportEventId, sportEventRoundMatchGameId: game.id }));
  }

  async findCoveredSlotsWithoutGames(input: { leagues: readonly SyncedLeagueRef[]; now: Date }): Promise<CoveredSlotWithoutGamesView[]> {
    if (input.leagues.length === 0) return [];
    const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: {
        sportLeagueId: { in: input.leagues.map((league) => league.sportLeagueId) },
        isTestData: false,
        // Due to start by the one rule (#3097): a day-only start once its day has begun in its league's zone.
        AND: [{ status: { in: [...NOT_OVER_SEASON_SLOT_STATUSES] } }, seasonSlotDueWhere(input.now, await dayOnlySlotsDueInBand(this.prisma, input.now))],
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

  async findSeasonsWithNoSlotToStart(input: { leagues: readonly SyncedLeagueRef[] }): Promise<SeasonScheduleUnstatedView[]> {
    if (input.leagues.length === 0) return [];
    // A real slot an event plays: what the Season's schedule is measured by.
    const playedByEvent = { isTestData: false, eventSlot: { isNot: null } } as const satisfies Prisma.SportLeagueSeasonCompetitionSlotWhereInput;
    const seasons = await this.prisma.sportLeagueSeason.findMany({
      where: {
        sportLeagueId: { in: input.leagues.map((league) => league.sportLeagueId) },
        // Not stated COMPLETE: no source has said, or the feed says INCOMPLETE.
        OR: [{ scheduleState: null }, { scheduleState: { notIn: [...COMPLETE_SEASON_SCHEDULE_STATES] } }],
        AND: [{ slots: { some: playedByEvent } }, { slots: { none: { ...playedByEvent, status: SeasonSlotStatus.SCHEDULED } } }],
      },
      select: { id: true, sportLeagueId: true },
      orderBy: [{ sportLeagueId: 'asc' }, { id: 'asc' }],
    });
    return seasons.map((season) => ({ sportLeagueId: season.sportLeagueId, sportLeagueSeasonId: season.id }));
  }

  async findSlotsNoEventPlays(input: { leagues: readonly SyncedLeagueRef[]; now: Date }): Promise<SlotNoEventPlaysView[]> {
    if (input.leagues.length === 0) return [];
    const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: {
        sportLeagueId: { in: input.leagues.map((league) => league.sportLeagueId) },
        isTestData: false,
        status: SeasonSlotStatus.SCHEDULED,
        eventSlot: null,
        // A covered slot with no Games is SLOT_HAS_NO_GAMES.
        contestSlots: { none: { contest: ACTIVE_CONTEST } },
        OR: [
          // A day-only end is stored at its day's 00:00 UTC, never after the end it reads as, so this
          // narrows the read and the end as a time (#3570) decides.
          { endsAt: { lt: input.now } },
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
      return endsAt === null || endsAt >= input.now ? [] : [{ sportLeagueId: slot.sportLeagueId, seasonSlotId: slot.id, endsAt }];
    });
  }

  async findCoveredSlotsAwaitingSettle(input: { leagues: readonly SyncedLeagueRef[] }): Promise<CoveredSlotAwaitingSettleView[]> {
    if (input.leagues.length === 0) return [];
    const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: {
        sportLeagueId: { in: input.leagues.map((league) => league.sportLeagueId) },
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
        eventSlot: { select: { sportEventId: true, feedFinalAt: true, rounds: { select: { matches: { select: { status: true, scheduledDate: true } } } } } },
      },
      orderBy: [{ sportLeagueId: 'asc' }, { id: 'asc' }],
    });
    return slots.flatMap((slot) => {
      if (slot.eventSlot === null) return [];
      const matches = slot.eventSlot.rounds.flatMap((round) => round.matches);
      return [{
        sportLeagueId: slot.sportLeagueId,
        sportEventId: slot.eventSlot.sportEventId,
        seasonSlotId: slot.id,
        scoringFamily: slot.season.sportLeague.scoringFamily,
        status: slot.status,
        matchStatuses: matches.map((match) => match.status),
        matchKickoffs: matches.map((match) => match.scheduledDate),
        feedFinalAt: slot.eventSlot.feedFinalAt,
        endsAt: seasonSlotEndsBy(slot, slot.season.sportLeague.timeZone),
      }];
    });
  }

  /** One statement: the events joined to their undecided rounds (`relationLoadStrategy: 'join'`). */
  async findCompletedFieldEvents(input: { leagues: readonly CorrectionWindowLeagueRef[] }): Promise<CompletedFieldEventView[]> {
    if (input.leagues.length === 0) return [];
    const events = await this.prisma.sportEvent.findMany({
      relationLoadStrategy: 'join',
      where: {
        ...REAL_EVENT,
        status: SportEventStatus.COMPLETED,
        // A timed end by its instant; a day-only end (#3570) by the widest its day's end can fall
        // after its stored day in any zone, narrowed to the event's own zone below.
        OR: input.leagues.flatMap((league) => [
          { sportLeagueId: league.sportLeagueId, endDatePrecision: StartPrecision.DATE_TIME, endDate: { gte: league.endedSince } },
          { sportLeagueId: league.sportLeagueId, endDatePrecision: StartPrecision.DATE, endDate: { gte: new Date(league.endedSince.getTime() - DAY_MS - DAY_ONLY_BAND_MS) } },
        ]),
        roundSchedule: { some: { eventSlot: UNDECIDED_FIELD_ROUND_WHERE.eventSlot } },
      },
      select: {
        id: true,
        sportLeagueId: true,
        endDate: true,
        endDatePrecision: true,
        sportLeague: { select: { timeZone: true } },
        roundSchedule: {
          where: UNDECIDED_FIELD_ROUND_WHERE,
          select: { roundNumber: true, eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } } },
          orderBy: { roundNumber: 'asc' },
        },
      },
      orderBy: { id: 'asc' },
    });
    const endedSince = new Map(input.leagues.map((league) => [league.sportLeagueId, league.endedSince.getTime()]));
    // Still taking corrections when it is over by (`sportEventEndsBy`) no earlier than its league's window opens.
    const withinWindow = events.filter((event) => (sportEventEndsBy(event, event.sportLeague.timeZone)?.getTime() ?? -Infinity) >= (endedSince.get(event.sportLeagueId) ?? Infinity));
    return withinWindow.map((event) => ({
      sportLeagueId: event.sportLeagueId,
      sportEventId: event.id,
      undecidedRounds: event.roundSchedule
        .map((round) => ({ seasonSlotId: round.eventSlot.sportLeagueSeasonCompetitionSlotId, roundNumber: round.roundNumber }))
        .sort((left, right) => left.seasonSlotId.localeCompare(right.seasonSlotId) || left.roundNumber - right.roundNumber),
    }));
  }

  async findCoveredSlotsWithoutStart(input: { leagues: readonly SyncedLeagueRef[] }): Promise<CoveredSlotWithoutStartView[]> {
    if (input.leagues.length === 0) return [];
    const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: {
        sportLeagueId: { in: input.leagues.map((league) => league.sportLeagueId) },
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
        contestSlots: {
          where: { contest: ACTIVE_CONTEST },
          // Each covering contest's slots in the order they are played, as every contest read orders them.
          select: { contest: { select: { seasonSlots: { select: { seasonSlot: { select: { id: true, status: true, startsAt: true, ...SLOT_END_SELECT, ...COVERED_SLOT_PLAY_ORDER_SELECT } } }, orderBy: COVERED_SLOT_ORDER } } } },
          orderBy: { contestId: 'asc' },
        },
      },
      orderBy: [{ sportLeagueId: 'asc' }, { id: 'asc' }],
    });
    return slots.map((slot) => ({
      sportLeagueId: slot.sportLeagueId,
      seasonSlotId: slot.id,
      windowStartsAt: slot.windowStartsAt,
      dayOnlyStart: slot.startsAtPrecision === StartPrecision.DATE ? slot.startsAt : null,
      coveringContests: slot.contestSlots.map(({ contest }) => {
        const played = inPlayOrder(contest.seasonSlots);
        const place = played.findIndex(({ seasonSlot }) => seasonSlot.id === slot.id);
        return {
          earlierSlots: played.slice(0, place).map(({ seasonSlot }) => ({ status: seasonSlot.status, startsAt: seasonSlot.startsAt, endsAt: slotEndsByOf(seasonSlot) })),
        };
      }),
    }));
  }

  async findUndatedCoveredGames(input: { leagues: readonly SyncedLeagueRef[]; horizonEnd: Date }): Promise<UndatedGameView[]> {
    if (input.leagues.length === 0) return [];
    const games = await this.prisma.sportEventRoundMatchGame.findMany({
      where: {
        status: MatchStatus.SCHEDULED,
        movedToGameId: null,
        // No kickoff time, read as `gameKickoffOf` reads it: Game 1's is its Match's.
        ...gameKickoffTimeMissingWhere(),
        match: { status: { notIn: [MatchStatus.COMPLETED, MatchStatus.CANCELLED] } },
        eventSlot: {
          sportEvent: syncedEventOf(input.leagues),
          seasonSlot: { startsAt: { lte: input.horizonEnd }, contestSlots: { some: { contest: ACTIVE_CONTEST } } },
        },
      },
      select: {
        sportEventId: true,
        gameNumber: true,
        match: { select: { status: true, games: { select: { gameNumber: true, status: true }, orderBy: { gameNumber: 'asc' } } } },
        eventSlot: { select: { sportEvent: { select: { sportLeagueId: true } } } },
        providerMappings: { select: { externalId: true, sportLeagueProviderMapping: { select: { providerLeague: { select: { provider: { select: { code: true } } } } } } }, orderBy: { sportLeagueProviderMappingId: 'asc' } },
      },
      orderBy: [{ sportEventId: 'asc' }, { id: 'asc' }],
    });
    return games.map((game) => ({
      sportEventId: game.sportEventId,
      sportLeagueId: game.eventSlot.sportEvent.sportLeagueId,
      gameNumber: game.gameNumber,
      match: { status: game.match.status, games: game.match.games },
      providerGameIds: game.providerMappings.map((mapping) => ({ providerCode: mapping.sportLeagueProviderMapping.providerLeague.provider.code, externalId: mapping.externalId })),
    }));
  }

  async findGamesPastKickoff(input: { leagues: readonly SyncedLeagueRef[]; from: Date; to: Date }): Promise<GameNotStartedView[]> {
    if (input.leagues.length === 0) return [];
    const games = await this.prisma.sportEventRoundMatchGame.findMany({
      where: {
        status: MatchStatus.SCHEDULED,
        movedToGameId: null,
        ...gameKickoffWhere({ gte: input.from, lte: input.to }, StartPrecision.DATE_TIME),
        eventSlot: { sportEvent: syncedEventOf(input.leagues) },
      },
      select: {
        sportEventId: true,
        gameNumber: true,
        status: true,
        scheduledDate: true,
        scheduledDatePrecision: true,
        // When the Game was placed: the overdue wait runs from it when it is later (#3278).
        createdAt: true,
        match: { select: { scheduledDate: true, scheduledDatePrecision: true } },
        eventSlot: { select: { sportEvent: { select: { sportLeagueId: true } } } },
        providerMappings: { select: { externalId: true, sportLeagueProviderMapping: { select: { providerLeague: { select: { provider: { select: { code: true } } } } } } }, orderBy: { sportLeagueProviderMappingId: 'asc' } },
      },
      orderBy: [{ sportEventId: 'asc' }, { id: 'asc' }],
    });
    return games.map((game) => ({
      sportEventId: game.sportEventId,
      sportLeagueId: game.eventSlot.sportEvent.sportLeagueId,
      status: game.status,
      kickoff: gameKickoffWithPrecisionOf(game, game.match),
      placedAt: game.createdAt,
      providerGameIds: game.providerMappings.map((mapping) => ({ providerCode: mapping.sportLeagueProviderMapping.providerLeague.provider.code, externalId: mapping.externalId })),
    }));
  }

  async findSeasonSpans(input: { leagues: readonly SyncedLeagueRef[]; now: Date }): Promise<SeasonSpanView[]> {
    if (input.leagues.length === 0) return [];
    return this.prisma.sportLeagueSeason.findMany({
      where: { sportLeagueId: { in: input.leagues.map((league) => league.sportLeagueId) }, endsAt: { gte: input.now } },
      select: { sportLeagueId: true, startsAt: true, endsAt: true },
      orderBy: [{ sportLeagueId: 'asc' }, { startsAt: 'asc' }],
    });
  }

  async findRosteredLeagueIds(input: { leagues: readonly SyncedLeagueRef[] }): Promise<Set<string>> {
    if (input.leagues.length === 0) return new Set();
    const rows = await this.prisma.sportLeaguePositionProviderMapping.findMany({
      where: { sportLeagueProviderMappingId: { in: input.leagues.map((league) => league.sportLeagueProviderMappingId) } },
      select: { sportLeagueId: true },
      distinct: ['sportLeagueId'],
    });
    return new Set(rows.map((row) => row.sportLeagueId));
  }

  async findNextSlots(input: { leagues: readonly SyncedLeagueRef[]; now: Date }): Promise<FieldWindowSlot[]> {
    if (input.leagues.length === 0) return [];
    // A synced slot still to be played (#2977): not cancelled and not due, its posted start after now
    // whatever the feed's status says (#3010), or a day-only start whose day has not begun (#3097),
    // whose event its league's provider syncs.
    const unstarted: Prisma.SportLeagueSeasonCompetitionSlotWhereInput = {
      isTestData: false,
      ...seasonSlotNotDueWhere(input.now, await dayOnlySlotsDueInBand(this.prisma, input.now)),
      eventSlot: { is: { sportEvent: syncedEventOf(input.leagues) } },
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
    // One statement, the slots joined to their event and their league's time zone.
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      relationLoadStrategy: 'join',
      where: { AND: [unstarted, { OR: candidates }] },
      select: {
        sportLeagueId: true,
        startsAt: true,
        startsAtPrecision: true,
        eventSlot: { select: { sportEventId: true } },
        season: { select: { sportLeague: { select: { timeZone: true } } } },
      },
      orderBy: [{ sportLeagueId: 'asc' }, { id: 'asc' }],
    });
    return slotsDueFirstByLeague(rows, (row) => row.season.sportLeague.timeZone).flatMap((row) => (row.startsAt === null || row.eventSlot === null
      ? []
      : [{ sportLeagueId: row.sportLeagueId, startsAt: row.startsAt, sportEventId: row.eventSlot.sportEventId }]));
  }

  async findLeaguesWithSlotInProgress(input: { leagues: readonly SyncedLeagueRef[]; now: Date }): Promise<LeagueSlotInProgressView[]> {
    if (input.leagues.length === 0) return [];
    const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { sportLeagueId: { in: input.leagues.map((league) => league.sportLeagueId) }, isTestData: false, ...seasonSlotInProgressWhere(input.now, await dayOnlySlotsDueInBand(this.prisma, input.now), await dayOnlySlotsEndedInBand(this.prisma, input.now)) },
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

  async findLiveEvents(input: { leagues: readonly SyncedLeagueRef[]; now: Date }): Promise<LiveEventView[]> {
    if (input.leagues.length === 0) return [];
    const games = await this.prisma.sportEventRoundMatchGame.findMany({
      where: { ...gameInPlayWhere(input.now, await dayOnlyGamesDueForScoresInBand(this.prisma, input.now, { sportLeagueIds: input.leagues.map((league) => league.sportLeagueId) })), eventSlot: { sportEvent: syncedEventOf(input.leagues) } },
      select: {
        sportEventId: true,
        status: true,
        gameNumber: true,
        scheduledDate: true,
        scheduledDatePrecision: true,
        match: { select: { scheduledDate: true, scheduledDatePrecision: true } },
        playStartedAt: true,
        lastProviderNotificationAt: true,
        eventSlot: {
          select: {
            seasonSlot: { select: { definition: { select: { matchFormat: true } } } },
            sportEvent: { select: { sportLeagueId: true, sportLeague: { select: { timeZone: true } } } },
          },
        },
      },
      orderBy: [{ sportEventId: 'asc' }, { id: 'asc' }],
    });
    const events = new Map<string, LiveEventView & { games: LiveEventView['games'][number][] }>();
    for (const game of games) {
      const { sportEvent, seasonSlot } = game.eventSlot;
      const event = events.get(game.sportEventId) ?? {
        sportEventId: game.sportEventId,
        sportLeagueId: sportEvent.sportLeagueId,
        timeZone: sportEvent.sportLeague.timeZone,
        games: [],
        lastHeardAt: null,
        lastScoresChangedAt: null,
      };
      event.games.push({ status: game.status, kickoff: gameKickoffWithPrecisionOf(game, game.match), playStartedAt: game.playStartedAt, playedAsField: seasonSlot.definition.matchFormat === MatchFormat.FIELD });
      event.lastHeardAt = latest([event.lastHeardAt, game.lastProviderNotificationAt]);
      events.set(game.sportEventId, event);
    }
    if (events.size === 0) return [];
    // Each live event's latest scores sync that changed something, on the (event, kind, created at) index.
    const changed = await this.prisma.providerSyncRun.groupBy({
      by: ['sportEventId'],
      where: { sportEventId: { in: [...events.keys()] }, kind: ProviderSyncKind.SCORES, status: ProviderSyncRunStatus.COMPLETED, changedCount: { gt: 0 } },
      _max: { createdAt: true },
    });
    const changedAt = new Map(changed.map((group) => [group.sportEventId, group._max.createdAt]));
    for (const event of events.values()) event.lastScoresChangedAt = changedAt.get(event.sportEventId) ?? null;
    return [...events.values()];
  }

  async findOverdueGames(input: { leagues: readonly SyncedLeagueRef[]; now: Date }): Promise<OverdueGameView[]> {
    if (input.leagues.length === 0) return [];
    const games = await this.prisma.sportEventRoundMatchGame.findMany({
      where: {
        status: { in: [MatchStatus.SCHEDULED, MatchStatus.IN_PROGRESS, MatchStatus.POSTPONED] },
        // By its kickoff: Game 1's is its Match's (#2947). A day-only kickoff's stored day is before
        // its day's end in any zone, so this keeps every Game that may be overdue; the domain judges
        // each by its latest start (`gameStartSpan`, #3098).
        ...gameKickoffWhere({ lt: overdueStartCutoff(input.now) }),
        movedToGameId: null,
        eventSlot: { sportEvent: syncedEventOf(input.leagues) },
      },
      select: {
        sportEventId: true,
        status: true,
        gameNumber: true,
        scheduledDate: true,
        scheduledDatePrecision: true,
        // When the Game was placed: the overdue wait runs from it when it is later (#3278).
        createdAt: true,
        match: { select: { scheduledDate: true, scheduledDatePrecision: true } },
        eventSlot: { select: { sportEvent: { select: { sportLeagueId: true, sportLeague: { select: { timeZone: true } } } } } },
        providerMappings: { select: { externalId: true, sportLeagueProviderMapping: { select: { providerLeague: { select: { provider: { select: { code: true } } } } } } }, orderBy: { sportLeagueProviderMappingId: 'asc' } },
      },
      orderBy: [{ sportEventId: 'asc' }, { id: 'asc' }],
    });
    return games.map((game) => {
      const kickoff = gameKickoffWithPrecisionOf(game, game.match);
      return {
        sportEventId: game.sportEventId,
        sportLeagueId: game.eventSlot.sportEvent.sportLeagueId,
        status: game.status,
        latestStart: kickoff === null ? null : gameStartSpan(kickoff, game.eventSlot.sportEvent.sportLeague.timeZone).latest,
        placedAt: game.createdAt,
        providerGameIds: game.providerMappings.map((mapping) => ({ providerCode: mapping.sportLeagueProviderMapping.providerLeague.provider.code, externalId: mapping.externalId })),
      };
    });
  }
}

/** The latest of the times given, or null when none is set. */
function latest(times: ReadonlyArray<Date | null>): Date | null {
  const set = times.filter((time): time is Date => time !== null).map((time) => time.getTime());
  return set.length === 0 ? null : new Date(Math.max(...set));
}
