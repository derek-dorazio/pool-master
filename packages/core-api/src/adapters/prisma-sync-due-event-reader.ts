/**
 * Prisma adapter for SyncDueEventReader (#2009, #3994): the synced events whose Games are due, in
 * play, late or missing a kickoff. None reads an event's status but the completed events'. Each is
 * a fixed few statements however many leagues and Games there are.
 */
import type { Prisma } from '@prisma/client';
import type { BoxScoreGameView, BoxScoreLeagueRef, CompletedFieldEventRow, CorrectionWindowLeagueRef, GameInPlayRow, GameNotStartedRow, OverdueGameRow, SlotMatchesPlayed, SyncDueEventReader, UndatedGameRow } from '@poolmaster/shared/db';
import { ACTIVE_LEAGUE_CONTEST_STATUSES, ContestStatus, DAY_MS, DAY_ONLY_BAND_MS, gameKickoffWithPrecisionOf, MatchStatus, overdueStartCutoff, PLAYER_PICK_CONTEST_TYPES, SportEventStatus, StartPrecision } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import { dayOnlyGamesDueInLeagues, gameInPlayWhere } from './prisma-game-in-play';
import { gameKickoffTimeMissingWhere, gameKickoffWhere } from './prisma-game-kickoff';
import { eventOfSyncedLeagues, REAL_EVENT } from './prisma-synced-event';
import { UNDECIDED_FIELD_ROUND_WHERE } from './season-slot-select';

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

/** A Game's ids, each under the league mapping it is known by. */
const ID_AT_MAPPING = { select: { sportLeagueProviderMappingId: true, externalId: true }, orderBy: { sportLeagueProviderMappingId: 'asc' } } as const satisfies Prisma.SportEventRoundMatchGame$providerMappingsArgs;

export class PrismaSyncDueEventReader implements SyncDueEventReader {
  constructor(private readonly prisma: ClientFor<'events'>) {}

  async findBoxScoreGames(leagues: readonly BoxScoreLeagueRef[], now: Date): Promise<BoxScoreGameView[]> {
    if (leagues.length === 0) return [];
    const games = await this.prisma.sportEventRoundMatchGame.findMany({
      where: {
        AND: [
          { OR: [gameInPlayWhere(now, await dayOnlyGamesDueInLeagues(this.prisma, now, leagues.map((league) => league.sportLeagueId))), { status: MatchStatus.COMPLETED }] },
          // Once for the read, not in each league's branch below: inside an OR, Postgres cannot
          // check it against each event's own slots, so it hashed every Season slot once per
          // league (#2840).
          { eventSlot: { sportEvent: REAL_EVENT } },
          {
            // Each league with its own correction window.
            OR: leagues.map((league) => ({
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

  async findGamesInPlay(sportLeagueIds: readonly string[], now: Date): Promise<GameInPlayRow[]> {
    if (sportLeagueIds.length === 0) return [];
    const games = await this.prisma.sportEventRoundMatchGame.findMany({
      where: { ...gameInPlayWhere(now, await dayOnlyGamesDueInLeagues(this.prisma, now, sportLeagueIds)), eventSlot: { sportEvent: eventOfSyncedLeagues(sportLeagueIds) } },
      select: {
        sportEventId: true,
        status: true,
        gameNumber: true,
        scheduledDate: true,
        scheduledDatePrecision: true,
        match: { select: { scheduledDate: true, scheduledDatePrecision: true } },
        playStartedAt: true,
        lastProviderNotificationAt: true,
        eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true, sportEvent: { select: { sportLeagueId: true } } } },
      },
      orderBy: [{ sportEventId: 'asc' }, { id: 'asc' }],
    });
    return games.map((game) => ({
      sportEventId: game.sportEventId,
      sportLeagueId: game.eventSlot.sportEvent.sportLeagueId,
      seasonSlotId: game.eventSlot.sportLeagueSeasonCompetitionSlotId,
      status: game.status,
      kickoff: gameKickoffWithPrecisionOf(game, game.match),
      playStartedAt: game.playStartedAt,
      lastProviderNotificationAt: game.lastProviderNotificationAt,
    }));
  }

  async findOverdueGames(sportLeagueIds: readonly string[], now: Date): Promise<OverdueGameRow[]> {
    if (sportLeagueIds.length === 0) return [];
    const games = await this.prisma.sportEventRoundMatchGame.findMany({
      where: {
        status: { in: [MatchStatus.SCHEDULED, MatchStatus.IN_PROGRESS, MatchStatus.POSTPONED] },
        // By its kickoff: Game 1's is its Match's (#2947). A day-only kickoff's stored day is before
        // its day's end in any zone, so this keeps every Game that may be overdue; the domain judges
        // each by its latest start (`gameStartSpan`, #3098).
        ...gameKickoffWhere({ lt: overdueStartCutoff(now) }),
        movedToGameId: null,
        eventSlot: { sportEvent: eventOfSyncedLeagues(sportLeagueIds) },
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
        eventSlot: { select: { sportEvent: { select: { sportLeagueId: true } } } },
        providerMappings: ID_AT_MAPPING,
      },
      orderBy: [{ sportEventId: 'asc' }, { id: 'asc' }],
    });
    return games.map((game) => ({
      sportEventId: game.sportEventId,
      sportLeagueId: game.eventSlot.sportEvent.sportLeagueId,
      status: game.status,
      kickoff: gameKickoffWithPrecisionOf(game, game.match),
      placedAt: game.createdAt,
      idsAtMappings: game.providerMappings,
    }));
  }

  async findGamesPastKickoff(sportLeagueIds: readonly string[], from: Date, to: Date): Promise<GameNotStartedRow[]> {
    if (sportLeagueIds.length === 0) return [];
    const games = await this.prisma.sportEventRoundMatchGame.findMany({
      where: {
        status: MatchStatus.SCHEDULED,
        movedToGameId: null,
        ...gameKickoffWhere({ gte: from, lte: to }, StartPrecision.DATE_TIME),
        eventSlot: { sportEvent: eventOfSyncedLeagues(sportLeagueIds) },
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
        providerMappings: ID_AT_MAPPING,
      },
      orderBy: [{ sportEventId: 'asc' }, { id: 'asc' }],
    });
    return games.map((game) => ({
      sportEventId: game.sportEventId,
      sportLeagueId: game.eventSlot.sportEvent.sportLeagueId,
      status: game.status,
      kickoff: gameKickoffWithPrecisionOf(game, game.match),
      placedAt: game.createdAt,
      idsAtMappings: game.providerMappings,
    }));
  }

  async findUndatedCoveredGames(sportLeagueIds: readonly string[], horizonEnd: Date): Promise<UndatedGameRow[]> {
    if (sportLeagueIds.length === 0) return [];
    const games = await this.prisma.sportEventRoundMatchGame.findMany({
      where: {
        status: MatchStatus.SCHEDULED,
        movedToGameId: null,
        // No kickoff time, read as `gameKickoffOf` reads it: Game 1's is its Match's.
        ...gameKickoffTimeMissingWhere(),
        match: { status: { notIn: [MatchStatus.COMPLETED, MatchStatus.CANCELLED] } },
        eventSlot: {
          sportEvent: eventOfSyncedLeagues(sportLeagueIds),
          seasonSlot: { startsAt: { lte: horizonEnd }, contestSlots: { some: { contest: ACTIVE_CONTEST } } },
        },
      },
      select: {
        sportEventId: true,
        gameNumber: true,
        match: { select: { status: true, games: { select: { gameNumber: true, status: true }, orderBy: { gameNumber: 'asc' } } } },
        eventSlot: { select: { sportEvent: { select: { sportLeagueId: true } } } },
        providerMappings: ID_AT_MAPPING,
      },
      orderBy: [{ sportEventId: 'asc' }, { id: 'asc' }],
    });
    return games.map((game) => ({
      sportEventId: game.sportEventId,
      sportLeagueId: game.eventSlot.sportEvent.sportLeagueId,
      gameNumber: game.gameNumber,
      match: { status: game.match.status, games: game.match.games },
      idsAtMappings: game.providerMappings,
    }));
  }

  /** One statement: the events joined to their undecided rounds (`relationLoadStrategy: 'join'`). */
  async findCompletedFieldEvents(leagues: readonly CorrectionWindowLeagueRef[]): Promise<CompletedFieldEventRow[]> {
    if (leagues.length === 0) return [];
    const events = await this.prisma.sportEvent.findMany({
      relationLoadStrategy: 'join',
      where: {
        ...REAL_EVENT,
        status: SportEventStatus.COMPLETED,
        // A timed end by its instant; a day-only end (#3570) by the widest its day's end can fall
        // after its stored day in any zone, narrowed to the event's own zone below.
        OR: leagues.flatMap((league) => [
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
        roundSchedule: {
          where: UNDECIDED_FIELD_ROUND_WHERE,
          select: { roundNumber: true, eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } } },
          orderBy: { roundNumber: 'asc' },
        },
      },
      orderBy: { id: 'asc' },
    });
    return events.map((event) => ({
      sportLeagueId: event.sportLeagueId,
      sportEventId: event.id,
      endDate: event.endDate,
      endDatePrecision: event.endDatePrecision,
      undecidedRounds: event.roundSchedule
        .map((round) => ({ seasonSlotId: round.eventSlot.sportLeagueSeasonCompetitionSlotId, roundNumber: round.roundNumber }))
        .sort((left, right) => left.seasonSlotId.localeCompare(right.seasonSlotId) || left.roundNumber - right.roundNumber),
    }));
  }

  async findMatchesPlayed(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, SlotMatchesPlayed>> {
    if (seasonSlotIds.length === 0) return new Map();
    const slots = await this.prisma.sportEventSlot.findMany({
      where: { seasonSlot: { id: { in: [...seasonSlotIds] } } },
      select: { sportLeagueSeasonCompetitionSlotId: true, sportEventId: true, feedFinalAt: true, rounds: { select: { matches: { select: { status: true, scheduledDate: true } } } } },
    });
    return new Map(slots.map(({ sportLeagueSeasonCompetitionSlotId, sportEventId, feedFinalAt, rounds }) => [sportLeagueSeasonCompetitionSlotId, { sportEventId, feedFinalAt, matches: rounds.flatMap((round) => round.matches) }]));
  }
}
