/**
 * Prisma adapter for the match port (#698): an event's bracket. Loading a bracket replaces every
 * match of the event in one transaction; the links between matches use ids the caller chose, so
 * the whole bracket is written in one insert and its foreign keys are checked once at its end.
 * Each match is written with its Game 1 (#2007), in the round's slot.
 *
 * The Game port (#2007) is here too: an event's Games with one provider's ids for them, and what
 * a score sync writes to them.
 */

import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { applyAdminOverrideSyncEffects } from './prisma-admin-override-repository';
import type {
  GameHeldElsewhere,
  GamePeriodScoresWrite,
  GameSideScoreWrite,
  MatchResultApply,
  MatchSideTeam,
  MatchSideWrite,
  MatchStatusWrite,
  NotifiedGame,
  ProviderMappedGame,
  SportEventRoundMatchGameRepository,
  SportEventRoundMatchGameSync,
  SportEventRoundMatchEdit,
  SportEventRoundMatchRepository,
  SportEventRoundMatchWrite,
  EventMatchCount,
  EventMatchStructures,
  EventGames,
  EventSeasonSlot,
  SlotResultsBatchRepository,
  GameNamedAtProvider,
  GameProviderId,
  GameProviderIdRow,
  GameLock,
  GameTimes,
  NextSquaresLock,
  PostponedOrMovedMatch,
  SlotGamesPlayed,
  FeedBracketWrite,
  HeldBracket,
  KeptBracketMatch,
} from '@poolmaster/shared/db';
import { gameKickoffOf, MATCH_INITIAL_STATUS, MatchFormat, MatchStatus, isTestEvent, PeriodKind, UNPLAYED_MATCH_STATUSES, matchStatusMoveFrom, matchStatusMoveTo, seedGroupNameOf } from '@poolmaster/shared/domain';
import { createGames, createMatches, createSideResults, createSideResultsAndReturn, moveGameStatus, moveMatchStatus, updateGame, updateGamesWhere, updateMatch, updateMatchesWhere, updateSideResult, updateSideResultsWhere, type MatchColumns } from './match-status';
import { REAL_EVENT } from './prisma-synced-event';
import type { BackgroundJobRequest, FactSource, GameResult, HomeAway, MatchPlace, NamedScheduledGame, ProviderCode, ProviderSyncKind, SportEventRoundMatchResults, SportEventRoundMatchGame, SportEventRoundMatchSchedule, SportEventRoundMatchScheduledGame, SportEventRoundMatchStructure, SportEventRoundMatchGameSideResult, SportEventRoundSlot, SquaresGameChoice } from '@poolmaster/shared/domain';
import { FIELD_MATCH_WHERE, ROUND_EVENT_SLOT_SELECT, SEASON_SLOT_SELECT, toRoundSlot } from './season-slot-select';
import { findStandingsOf, rewriteStandings } from './prisma-standing-rewrite';
import { dayOnlyGamesDueOnEvents, gameInPlayWhere } from './prisma-game-in-play';
import { backgroundJobsInsert, insertBackgroundJobs } from './prisma-background-job-repository';
import type { RepositoryClient, RepositoryTransactionClient } from '../core/repository-client';
import { ourKeysGameMappingsOf, ourKeysGameRows, syncingFrom, SYNC_MAPPINGS_WITH_PROVIDER_SELECT, type OurKeysSyncMapping } from './prisma-sync-provider';

/** What a Game is read with (#2046): each side's result, with the side's number and its period scores in order. */
export const GAME_SIDE_RESULTS_INCLUDE = {
  sideResults: {
    include: {
      side: { select: { sideNumber: true } },
      periodScores: { select: { kind: true, periodNumber: true, score: true }, orderBy: [{ kind: 'asc' }, { periodNumber: 'asc' }] },
    },
    orderBy: { side: { sideNumber: 'asc' } },
  },
} satisfies Prisma.SportEventRoundMatchGameInclude;

/** What a match's own rows are read with at every depth: its round's number and slot, its seed group and its sides. */
const MATCH_SHAPE_INCLUDE = {
  sportEventRound: { select: { roundNumber: true, eventSlot: ROUND_EVENT_SLOT_SELECT } },
  // The group's own name and its Season names (one row per Season at most), so the name shown is
  // the match's Season's (10h.2f): a fixed two reads per batch, however many matches.
  seedGroup: { select: { code: true, name: true, seasonNames: { select: { sportLeagueSeasonCompetitionId: true, name: true } } } },
  sides: { orderBy: { sideNumber: 'asc' } },
} satisfies Prisma.SportEventRoundMatchInclude;

/**
 * What a match is read with for its schedule (#3964): its shape and its Games, each side result row
 * for where the side plays alone, so no score is read.
 */
const MATCH_SCHEDULE_INCLUDE = {
  ...MATCH_SHAPE_INCLUDE,
  games: {
    include: { sideResults: { select: { homeAway: true, side: { select: { sideNumber: true } } }, orderBy: { side: { sideNumber: 'asc' } } } },
    orderBy: { gameNumber: 'asc' },
  },
} satisfies Prisma.SportEventRoundMatchInclude;

/** What a match is read with for its results: its shape and its Games with their side results and period scores. */
const MATCH_RESULTS_INCLUDE = {
  ...MATCH_SHAPE_INCLUDE,
  games: { include: GAME_SIDE_RESULTS_INCLUDE, orderBy: { gameNumber: 'asc' } },
} satisfies Prisma.SportEventRoundMatchInclude;

/** What a Game is read with by its id (#3964): its side results and period scores, and its match's shape. */
const GAME_RESULT_INCLUDE = {
  ...GAME_SIDE_RESULTS_INCLUDE,
  match: { include: MATCH_SHAPE_INCLUDE },
} satisfies Prisma.SportEventRoundMatchGameInclude;

/**
 * What a match's shape is read with (#3953): `MATCH_RESULTS_INCLUDE` less its Games, its round's slot
 * with the slot definition's match format (a FIELD round's match is no head-to-head one), and each
 * side's team, for the slots' teams.
 */
const MATCH_STRUCTURE_INCLUDE = {
  sportEventRound: {
    select: {
      roundNumber: true,
      eventSlot: {
        select: {
          ...ROUND_EVENT_SLOT_SELECT.select,
          seasonSlot: { select: { ...ROUND_EVENT_SLOT_SELECT.select.seasonSlot.select, definition: { select: { ...SEASON_SLOT_SELECT.definition.select, matchFormat: true } } } },
        },
      },
    },
  },
  seedGroup: MATCH_RESULTS_INCLUDE.seedGroup,
  sides: { orderBy: { sideNumber: 'asc' }, include: { sportEventParticipant: { select: { participant: { select: { id: true, name: true } } } } } },
} satisfies Prisma.SportEventRoundMatchInclude;

/** What a Game a squares contest can be played on is read with (#4064): where each side plays it, and its match's shape. No score. */
const SQUARES_GAME_INCLUDE = {
  sideResults: MATCH_SCHEDULE_INCLUDE.games.include.sideResults,
  match: { include: MATCH_SHAPE_INCLUDE },
} satisfies Prisma.SportEventRoundMatchGameInclude;

/**
 * The events' Games a squares contest can be played on at `now` (#711, #2050, #3078): a Game of a
 * head-to-head match in a slot that takes squares, still to be played, its lock ahead, with no
 * period of play scored. A shoot-out is not a period of play. The one rule, which the Games to
 * choose from, the check of one named Game and the soonest lock among them all read.
 */
function squaresGamesWhere(sportEventIds: readonly string[], now: Date): Prisma.SportEventRoundMatchGameWhereInput {
  return {
    sportEventId: { in: [...new Set(sportEventIds)] },
    status: { in: [...UNPLAYED_MATCH_STATUSES] },
    locksAt: { gt: now },
    match: { sportEventRound: { eventSlot: { seasonSlot: { definition: { squaresEligible: true } } } }, NOT: FIELD_MATCH_WHERE },
    sideResults: { none: { periodScores: { some: { kind: { not: PeriodKind.SHOOTOUT } } } } },
  };
}

type Db = RepositoryTransactionClient | RepositoryClient;

/** The statuses a match takes a live status from: unplayed or under way, never one with a result in. */
const LIVE_FROM: readonly MatchStatus[] = [...UNPLAYED_MATCH_STATUSES, MatchStatus.IN_PROGRESS];

/** The leaderboard batcher's one read of several slots' results (#4052), apart from the match repository so nothing else holds it. */
export class PrismaSlotResultsBatchRepository implements SlotResultsBatchRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async findResultsOfSlots(slots: readonly EventSeasonSlot[]): Promise<SportEventRoundMatchResults[]> {
    if (slots.length === 0) return [];
    const rows = await this.prisma.sportEventRoundMatch.findMany({
      relationLoadStrategy: 'join',
      where: {
        OR: slots.map(({ sportEventId, seasonSlotId }) => ({ sportEventId, sportEventRound: { eventSlot: { sportLeagueSeasonCompetitionSlotId: seasonSlotId } } })),
        NOT: FIELD_MATCH_WHERE,
      },
      include: MATCH_RESULTS_INCLUDE,
      orderBy: [{ sportEventId: 'asc' }, { sportEventRound: { roundNumber: 'asc' } }, { matchNumber: 'asc' }],
    });
    return rows.map(toSportEventRoundMatch);
  }
}

export class PrismaSportEventRoundMatchRepository implements SportEventRoundMatchRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async findResultsByGameIds(gameIds: readonly string[]): Promise<GameResult[]> {
    if (gameIds.length === 0) return [];
    const rows = await this.prisma.sportEventRoundMatchGame.findMany({
      relationLoadStrategy: 'join',
      where: { id: { in: [...new Set(gameIds)] } },
      include: GAME_RESULT_INCLUDE,
      orderBy: { id: 'asc' },
    });
    return rows.map(({ match, ...game }) => ({ match: toSportEventRoundMatchStructure(match), game: toGame(game) }));
  }

  async findMatchResults(sportEventRoundMatchId: string): Promise<SportEventRoundMatchResults | null> {
    const row = await this.prisma.sportEventRoundMatch.findUnique({ relationLoadStrategy: 'join', where: { id: sportEventRoundMatchId }, include: MATCH_RESULTS_INCLUDE });
    return row === null ? null : toSportEventRoundMatch(row);
  }

  async findResultsInRound(sportEventId: string, roundNumber: number): Promise<SportEventRoundMatchResults[]> {
    const rows = await this.prisma.sportEventRoundMatch.findMany({
      relationLoadStrategy: 'join',
      where: { sportEventId, sportEventRound: { roundNumber }, NOT: FIELD_MATCH_WHERE },
      include: MATCH_RESULTS_INCLUDE,
      orderBy: { matchNumber: 'asc' },
    });
    return rows.map(toSportEventRoundMatch);
  }

  async roundHoldsPeriodScore(sportEventId: string, roundNumber: number): Promise<boolean> {
    const match = await this.prisma.sportEventRoundMatch.findFirst({
      where: { sportEventId, sportEventRound: { roundNumber }, games: { some: { sideResults: { some: { periodScores: { some: { kind: { not: PeriodKind.SHOOTOUT } } } } } } }, NOT: FIELD_MATCH_WHERE },
      select: { id: true },
    });
    return match !== null;
  }

  async findScheduledGames(gameIds: readonly string[]): Promise<NamedScheduledGame[]> {
    if (gameIds.length === 0) return [];
    const rows = await this.prisma.sportEventRoundMatchGame.findMany({
      relationLoadStrategy: 'join',
      where: { id: { in: [...new Set(gameIds)] }, match: { NOT: FIELD_MATCH_WHERE } },
      include: { ...MATCH_SCHEDULE_INCLUDE.games.include, match: { include: MATCH_SHAPE_INCLUDE } },
      orderBy: { id: 'asc' },
    });
    return rows.map(({ match, ...game }) => ({ match: toSportEventRoundMatchStructure(match), game: toScheduledGame(game) }));
  }

  async findShapeAtPlace(sportEventId: string, { roundNumber, matchNumber }: MatchPlace): Promise<SportEventRoundMatchStructure | null> {
    const match = await this.prisma.sportEventRoundMatch.findFirst({
      relationLoadStrategy: 'join',
      where: { sportEventId, matchNumber, sportEventRound: { roundNumber }, NOT: FIELD_MATCH_WHERE },
      include: MATCH_SHAPE_INCLUDE,
    });
    return match === null ? null : toSportEventRoundMatchStructure(match);
  }

  async findResultsBySportEvent(sportEventId: string): Promise<SportEventRoundMatchResults[]> {
    const rows = await this.prisma.sportEventRoundMatch.findMany({
      // Head-to-head matches only: a golf round's or a race's FIELD match is read as its side results (#2008).
      where: { sportEventId, NOT: FIELD_MATCH_WHERE },
      include: MATCH_RESULTS_INCLUDE,
      orderBy: [{ sportEventRound: { roundNumber: 'asc' } }, { matchNumber: 'asc' }],
    });
    return rows.map(toSportEventRoundMatch);
  }

  async countBySportEvents(sportEventIds: readonly string[]): Promise<EventMatchCount[]> {
    if (sportEventIds.length === 0) return [];
    const rows = await this.prisma.sportEventRoundMatch.groupBy({
      by: ['sportEventId'],
      where: { sportEventId: { in: [...new Set(sportEventIds)] }, NOT: FIELD_MATCH_WHERE },
      _count: { _all: true },
      orderBy: { sportEventId: 'asc' },
    });
    return rows.map((row) => ({ sportEventId: row.sportEventId, matches: row._count._all }));
  }

  async countPlayedInSeasonSlots(sportEventIds: readonly string[], seasonSlotIds: readonly string[]): Promise<SlotGamesPlayed[]> {
    if (sportEventIds.length === 0 || seasonSlotIds.length === 0) return [];
    const inSlots: Prisma.SportEventRoundWhereInput = { sportEventId: { in: [...new Set(sportEventIds)] }, eventSlot: { sportLeagueSeasonCompetitionSlotId: { in: [...new Set(seasonSlotIds)] } } };
    const [groups, rounds] = await Promise.all([
      this.prisma.sportEventRoundMatch.groupBy({
        by: ['sportEventRoundId', 'status'],
        where: { sportEventRound: inSlots, status: { not: MatchStatus.CANCELLED }, NOT: FIELD_MATCH_WHERE },
        _count: { _all: true },
      }),
      this.prisma.sportEventRound.findMany({
        relationLoadStrategy: 'join',
        where: inSlots,
        select: { id: true, sportEventId: true, eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } } },
        orderBy: [{ sportEventId: 'asc' }, { eventSlot: { sportLeagueSeasonCompetitionSlotId: 'asc' } }],
      }),
    ]);
    // A slot can hold several rounds (a tennis draw), so its rounds' counts add up.
    const counted = new Map<string, SlotGamesPlayed>();
    for (const round of rounds) {
      const seasonSlotId = round.eventSlot.sportLeagueSeasonCompetitionSlotId;
      for (const { status, _count } of groups.filter((group) => group.sportEventRoundId === round.id)) {
        const key = `${round.sportEventId}:${seasonSlotId}`;
        const { games, played } = counted.get(key) ?? { games: 0, played: 0 };
        counted.set(key, { sportEventId: round.sportEventId, seasonSlotId, games: games + _count._all, played: played + (status === MatchStatus.COMPLETED ? _count._all : 0) });
      }
    }
    return [...counted.values()];
  }

  async findSlotsWithMatchupsKnown(sportEventIds: readonly string[], seasonSlotIds: readonly string[]): Promise<string[]> {
    if (sportEventIds.length === 0 || seasonSlotIds.length === 0) return [];
    const rows = await this.prisma.sportEventSlot.findMany({
      where: {
        sportEventId: { in: [...new Set(sportEventIds)] },
        sportLeagueSeasonCompetitionSlotId: { in: [...new Set(seasonSlotIds)] },
        AND: [
          { rounds: { some: { matches: { some: { status: { not: MatchStatus.CANCELLED }, NOT: FIELD_MATCH_WHERE } } } } },
          { rounds: { none: { matches: { some: { status: { not: MatchStatus.CANCELLED }, sides: { some: { sportEventParticipantId: null } } } } } } },
        ],
      },
      select: { sportLeagueSeasonCompetitionSlotId: true },
      orderBy: { sportLeagueSeasonCompetitionSlotId: 'asc' },
    });
    return rows.map((row) => row.sportLeagueSeasonCompetitionSlotId);
  }

  async findPostponedOrMoved(sportEventId: string): Promise<PostponedOrMovedMatch[]> {
    const rows = await this.prisma.sportEventRoundMatch.findMany({
      relationLoadStrategy: 'join',
      where: { sportEventId, OR: [{ status: MatchStatus.POSTPONED }, { games: { some: { movedToGameId: { not: null } } } }], NOT: FIELD_MATCH_WHERE },
      select: {
        id: true,
        status: true,
        sportEventRound: { select: { eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } } } },
        games: { select: { movedToGameId: true }, orderBy: { gameNumber: 'asc' } },
      },
      orderBy: [{ sportEventRound: { roundNumber: 'asc' } }, { matchNumber: 'asc' }],
    });
    return rows.map(({ id, status, games, sportEventRound }) => ({ id, status, games, seasonSlotId: sportEventRound.eventSlot.sportLeagueSeasonCompetitionSlotId }));
  }

  async findSquaresGames(sportEventId: string, now: Date): Promise<SquaresGameChoice[]> {
    const rows = await this.prisma.sportEventRoundMatchGame.findMany({
      relationLoadStrategy: 'join',
      where: squaresGamesWhere([sportEventId], now),
      include: SQUARES_GAME_INCLUDE,
      orderBy: { id: 'asc' },
    });
    return rows.map(({ match, ...game }) => ({ game: toScheduledGame(game), match: toSportEventRoundMatchStructure(match) }));
  }

  async findSquaresGameSlot(sportEventIds: readonly string[], gameId: string, now: Date): Promise<string | null> {
    const game = await this.prisma.sportEventRoundMatchGame.findUnique({
      relationLoadStrategy: 'join',
      where: { ...squaresGamesWhere(sportEventIds, now), id: gameId },
      select: { match: { select: { sportEventRound: { select: { eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } } } } } } },
    });
    return game?.match.sportEventRound.eventSlot.sportLeagueSeasonCompetitionSlotId ?? null;
  }

  async findNextSquaresLocks(sportEventIds: readonly string[], now: Date): Promise<NextSquaresLock[]> {
    if (sportEventIds.length === 0) return [];
    const rows = await this.prisma.sportEventRoundMatchGame.groupBy({
      by: ['sportEventId'],
      where: squaresGamesWhere(sportEventIds, now),
      _min: { locksAt: true },
      orderBy: { sportEventId: 'asc' },
    });
    return rows.flatMap(({ sportEventId, _min: { locksAt } }) => (locksAt === null ? [] : [{ sportEventId, locksAt }]));
  }

  async findSlotsStillToLock(sportEventIds: readonly string[], seasonSlotIds: readonly string[], now: Date): Promise<string[]> {
    if (sportEventIds.length === 0 || seasonSlotIds.length === 0) return [];
    const slots = await this.prisma.sportEventSlot.findMany({
      where: {
        sportEventId: { in: [...new Set(sportEventIds)] },
        sportLeagueSeasonCompetitionSlotId: { in: [...new Set(seasonSlotIds)] },
        games: {
          some: {
            gameNumber: 1,
            locksAt: { gt: now },
            match: {
              status: { notIn: [MatchStatus.CANCELLED, MatchStatus.POSTPONED] },
              games: { some: { movedToGameId: null } },
              NOT: FIELD_MATCH_WHERE,
            },
          },
        },
      },
      select: { sportLeagueSeasonCompetitionSlotId: true },
      orderBy: { sportLeagueSeasonCompetitionSlotId: 'asc' },
    });
    return slots.map((slot) => slot.sportLeagueSeasonCompetitionSlotId);
  }

  async findRoundCompletedAt(sportEventId: string, roundNumber: number): Promise<Date | null> {
    const { _max } = await this.prisma.sportEventRoundMatchGame.aggregate({
      where: { sportEventId, match: { status: MatchStatus.COMPLETED, sportEventRound: { roundNumber }, NOT: FIELD_MATCH_WHERE } },
      _max: { completedAt: true },
    });
    return _max.completedAt;
  }

  async findSeatedFieldRowIds(sportEventId: string, sportEventParticipantIds: readonly string[]): Promise<string[]> {
    if (sportEventParticipantIds.length === 0) return [];
    const rows = await this.prisma.sportEventRoundMatchSide.findMany({
      where: { sportEventId, sportEventParticipantId: { in: [...new Set(sportEventParticipantIds)] }, match: { NOT: FIELD_MATCH_WHERE } },
      select: { sportEventParticipantId: true },
      distinct: ['sportEventParticipantId'],
      orderBy: { sportEventParticipantId: 'asc' },
    });
    return rows.flatMap((row) => (row.sportEventParticipantId === null ? [] : [row.sportEventParticipantId]));
  }

  async findShapesInSeasonSlots(sportEventIds: readonly string[], seasonSlotIds: readonly string[]): Promise<SportEventRoundMatchStructure[]> {
    if (sportEventIds.length === 0 || seasonSlotIds.length === 0) return [];
    const rows = await this.prisma.sportEventRoundMatch.findMany({
      relationLoadStrategy: 'join',
      where: { sportEventId: { in: [...new Set(sportEventIds)] }, sportEventRound: { eventSlot: { sportLeagueSeasonCompetitionSlotId: { in: [...new Set(seasonSlotIds)] } } }, NOT: FIELD_MATCH_WHERE },
      include: MATCH_SHAPE_INCLUDE,
      orderBy: [{ sportEventId: 'asc' }, { sportEventRound: { roundNumber: 'asc' } }, { matchNumber: 'asc' }],
    });
    return rows.map(toSportEventRoundMatchStructure);
  }

  async findShapesBySportEvents(sportEventIds: readonly string[]): Promise<SportEventRoundMatchStructure[]> {
    if (sportEventIds.length === 0) return [];
    const rows = await this.prisma.sportEventRoundMatch.findMany({
      relationLoadStrategy: 'join',
      where: { sportEventId: { in: [...new Set(sportEventIds)] }, NOT: FIELD_MATCH_WHERE },
      include: MATCH_SHAPE_INCLUDE,
      orderBy: [{ sportEventId: 'asc' }, { sportEventRound: { roundNumber: 'asc' } }, { matchNumber: 'asc' }],
    });
    return rows.map(toSportEventRoundMatchStructure);
  }

  async findSchedulesBySportEvents(sportEventIds: readonly string[]): Promise<SportEventRoundMatchSchedule[]> {
    if (sportEventIds.length === 0) return [];
    const rows = await this.prisma.sportEventRoundMatch.findMany({
      relationLoadStrategy: 'join',
      where: { sportEventId: { in: [...new Set(sportEventIds)] }, NOT: FIELD_MATCH_WHERE },
      include: MATCH_SCHEDULE_INCLUDE,
      orderBy: [{ sportEventId: 'asc' }, { sportEventRound: { roundNumber: 'asc' } }, { matchNumber: 'asc' }],
    });
    return rows.map(toSportEventRoundMatchSchedule);
  }

  async findSchedulesInSeasonSlots(sportEventIds: readonly string[], seasonSlotIds: readonly string[]): Promise<SportEventRoundMatchSchedule[]> {
    if (sportEventIds.length === 0 || seasonSlotIds.length === 0) return [];
    const rows = await this.prisma.sportEventRoundMatch.findMany({
      relationLoadStrategy: 'join',
      where: { sportEventId: { in: [...new Set(sportEventIds)] }, sportEventRound: { eventSlot: { sportLeagueSeasonCompetitionSlotId: { in: [...new Set(seasonSlotIds)] } } }, NOT: FIELD_MATCH_WHERE },
      include: MATCH_SCHEDULE_INCLUDE,
      orderBy: [{ sportEventId: 'asc' }, { sportEventRound: { roundNumber: 'asc' } }, { matchNumber: 'asc' }],
    });
    return rows.map(toSportEventRoundMatchSchedule);
  }

  async findSchedulesByMatchIds(sportEventRoundMatchIds: readonly string[]): Promise<SportEventRoundMatchSchedule[]> {
    if (sportEventRoundMatchIds.length === 0) return [];
    const rows = await this.prisma.sportEventRoundMatch.findMany({
      relationLoadStrategy: 'join',
      where: { id: { in: [...new Set(sportEventRoundMatchIds)] }, NOT: FIELD_MATCH_WHERE },
      include: MATCH_SCHEDULE_INCLUDE,
      orderBy: { id: 'asc' },
    });
    return rows.map(toSportEventRoundMatchSchedule);
  }

  async findResultsInSeasonSlot(sportEventId: string, seasonSlotId: string): Promise<SportEventRoundMatchResults[]> {
    const rows = await this.prisma.sportEventRoundMatch.findMany({
      relationLoadStrategy: 'join',
      where: { sportEventId, sportEventRound: { eventSlot: { sportLeagueSeasonCompetitionSlotId: seasonSlotId } }, NOT: FIELD_MATCH_WHERE },
      include: MATCH_RESULTS_INCLUDE,
      orderBy: [{ sportEventRound: { roundNumber: 'asc' } }, { matchNumber: 'asc' }],
    });
    return rows.map(toSportEventRoundMatch);
  }

  async findGameLocks(gameIds: readonly string[]): Promise<GameLock[]> {
    if (gameIds.length === 0) return [];
    return this.prisma.sportEventRoundMatchGame.findMany({
      where: { id: { in: [...new Set(gameIds)] } },
      select: { id: true, sportEventId: true, locksAt: true },
      orderBy: { id: 'asc' },
    });
  }

  async findGameTimes(gameIds: readonly string[]): Promise<GameTimes[]> {
    if (gameIds.length === 0) return [];
    const games = await this.prisma.sportEventRoundMatchGame.findMany({
      relationLoadStrategy: 'join',
      where: { id: { in: [...new Set(gameIds)] } },
      select: { id: true, sportEventId: true, locksAt: true, gameNumber: true, scheduledDate: true, match: { select: { scheduledDate: true } } },
      orderBy: { id: 'asc' },
    });
    return games.map(({ id, sportEventId, locksAt, match, ...game }) => ({ id, sportEventId, locksAt, startsAt: gameKickoffOf(game, match) }));
  }

  async findStructuresBySportEvents(sportEventIds: readonly string[]): Promise<EventMatchStructures> {
    const structures: EventMatchStructures = { matches: [], slotTeams: new Map() };
    if (sportEventIds.length === 0) return structures;
    const rows = await this.prisma.sportEventRoundMatch.findMany({
      relationLoadStrategy: 'join',
      where: { sportEventId: { in: [...new Set(sportEventIds)] } },
      include: MATCH_STRUCTURE_INCLUDE,
      orderBy: [{ sportEventId: 'asc' }, { sportEventRound: { roundNumber: 'asc' } }, { matchNumber: 'asc' }],
    });
    for (const row of rows) {
      const seasonSlotId = row.sportEventRound.eventSlot.seasonSlot.id;
      const slotTeams = structures.slotTeams.get(seasonSlotId) ?? [];
      for (const { participant } of row.sides.flatMap((side) => (side.sportEventParticipant === null ? [] : [side.sportEventParticipant]))) {
        if (!slotTeams.some((team) => team.participantId === participant.id)) slotTeams.push({ participantId: participant.id, name: participant.name });
      }
      structures.slotTeams.set(seasonSlotId, slotTeams);
      // Head-to-head matches only, as the other match reads take them: a FIELD match seats its teams and is no game of a check (#2008).
      if (row.sportEventRound.eventSlot.seasonSlot.definition.matchFormat !== MatchFormat.FIELD) structures.matches.push(toSportEventRoundMatchStructure(row));
    }
    return structures;
  }

  async countWeekGamesBySportEvents(sportEventIds: readonly string[]): Promise<Map<string, EventGames>> {
    const ids = [...new Set(sportEventIds)];
    const counted = new Map<string, EventGames>(ids.map((sportEventId) => [sportEventId, { bySlotDefinition: new Map(), undecidedOpeningRound: 0 }]));
    if (ids.length === 0) return counted;
    // Head-to-head games not cancelled, counted by round: a FIELD match is no game of a check (#2008).
    const played: Prisma.SportEventRoundMatchWhereInput = { sportEventId: { in: ids }, status: { not: MatchStatus.CANCELLED }, NOT: FIELD_MATCH_WHERE };
    const byRound = (where: Prisma.SportEventRoundMatchWhereInput) => this.prisma.sportEventRoundMatch.groupBy({ by: ['sportEventRoundId'], where: { ...played, ...where }, _count: { _all: true } });
    const [games, withoutSpread, undecided] = await Promise.all([
      byRound({}),
      // A game's spread is on a side; one with none on either side has none yet (`matchSpread`).
      byRound({ sides: { none: { spread: { not: null } } } }),
      byRound({ sides: { some: { sportEventParticipantId: null } } }),
    ]);
    if (games.length === 0) return counted;
    const rounds = await this.prisma.sportEventRound.findMany({
      where: { id: { in: games.map((group) => group.sportEventRoundId) } },
      select: { id: true, sportEventId: true, roundNumber: true, eventSlot: { select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } } } },
      relationLoadStrategy: 'join',
    });
    const roundsById = new Map(rounds.map((round) => [round.id, round]));
    const countOf = (groups: readonly { sportEventRoundId: string; _count: { _all: number } }[]) => new Map(groups.map((group) => [group.sportEventRoundId, group._count._all]));
    const spreadless = countOf(withoutSpread);
    const undecidedOf = countOf(undecided);
    const openingRound = new Map<string, number>();
    for (const { sportEventRoundId } of games) {
      const round = roundsById.get(sportEventRoundId);
      if (round !== undefined) openingRound.set(round.sportEventId, Math.min(openingRound.get(round.sportEventId) ?? round.roundNumber, round.roundNumber));
    }
    for (const { sportEventRoundId, _count } of games) {
      const round = roundsById.get(sportEventRoundId);
      const event = round === undefined ? undefined : counted.get(round.sportEventId);
      if (round === undefined || event === undefined) continue;
      const slotDefinitionId = round.eventSlot.seasonSlot.sportLeagueCompetitionSlotId;
      const sums = event.bySlotDefinition.get(slotDefinitionId) ?? { games: 0, withoutSpread: 0 };
      const bySlotDefinition = new Map(event.bySlotDefinition).set(slotDefinitionId, { games: sums.games + _count._all, withoutSpread: sums.withoutSpread + (spreadless.get(sportEventRoundId) ?? 0) });
      const opening = round.roundNumber === openingRound.get(round.sportEventId) ? undecidedOf.get(sportEventRoundId) ?? 0 : 0;
      counted.set(round.sportEventId, { bySlotDefinition, undecidedOpeningRound: event.undecidedOpeningRound + opening });
    }
    return counted;
  }

  async findMovedToSlots(sportEventRoundMatchIds: readonly string[]): Promise<Map<string, SportEventRoundSlot>> {
    if (sportEventRoundMatchIds.length === 0) return new Map();
    const rows = await this.prisma.sportEventRoundMatchGame.findMany({
      where: { sportEventRoundMatchId: { in: [...sportEventRoundMatchIds] }, movedToGameId: { not: null } },
      select: { sportEventRoundMatchId: true, movedTo: { select: { eventSlot: ROUND_EVENT_SLOT_SELECT } } },
      orderBy: { gameNumber: 'asc' },
    });
    const slots = new Map<string, SportEventRoundSlot>();
    for (const row of rows) {
      // A series moves game by game; its match is named by the slot its first moved Game went to.
      if (row.movedTo !== null && !slots.has(row.sportEventRoundMatchId)) slots.set(row.sportEventRoundMatchId, toRoundSlot(row.movedTo.eventSlot));
    }
    return slots;
  }

  /**
   * A fixed number of statements, and a few more for each match `held` keeps (#3500): its row, its
   * two sides, its Game 1 and its two side results written in place, and its links once the new
   * matches they name are written. The row id of a match is not stable across reloads unless
   * `held` keeps it. A feed's reload also links each Game of another event that the feed moved into
   * a Game it places again to the new Game holding the same provider id (#3575): removing the old
   * Game clears the link (ON DELETE SET NULL), and the scores read never links a game it finds
   * already mapped here. One more statement for each such Game.
   */
  async replaceBracket(sportEventId: string, matches: FeedBracketWrite, jobs: readonly BackgroundJobRequest[] = [], held: HeldBracket = NOTHING_HELD): Promise<void> {
    const kept = new Map(held.kept.map((each) => [each.id, each]));
    const keptWrites = matches.matches.flatMap((write) => {
      const keep = kept.get(write.id);
      return keep === undefined ? [] : [{ write, keep }];
    });
    const fresh = { ...matches, matches: matches.matches.filter((match) => !kept.has(match.id)) };
    const [{ statements: inserts, gameIdOf, mapping }, roundIdOf] = await Promise.all([this.matchInserts(sportEventId, fresh), keptWrites.length === 0 ? Promise.resolve(null) : this.roundIdsOf(sportEventId)]);
    const relinks = mapping === null ? [] : await this.movedInRelinks(sportEventId, mapping.sportLeagueProviderMappingId, gameIdOf);
    const keptIds = [...kept.keys()];
    const linked = keptWrites.filter(({ write }) => write.advancesToMatchId !== null || write.loserAdvancesToMatchId !== null);
    await this.prisma.$transaction([
      // A kept match lets go of the matches it named, which may be removed or renumbered below.
      ...(keptIds.length === 0 ? [] : [updateMatchesWhere(this.prisma, { id: { in: keptIds } }, NO_LINKS)]),
      // The overrides of a held match the reload no longer names, removed as a named step: their keys refuse the delete.
      ...(held.droppedOverrideIds.length === 0 ? [] : [this.prisma.adminOverride.deleteMany({ where: { id: { in: [...held.droppedOverrideIds] } } })]),
      // A slot whose tiebreaker Game goes: its game and who chose it cleared together, so the rule chooses again from a clean row.
      ...(held.droppedTiebreakerSlotIds.length === 0 ? [] : [this.prisma.sportEventSlot.updateMany({
        where: { id: { in: [...held.droppedTiebreakerSlotIds] } },
        data: { tiebreakerGameId: null, tiebreakerGameChosenAt: null, tiebreakerGameChosenByUserId: null },
      })]),
      // The event's other head-to-head matches; a FIELD match keeps its side results.
      this.prisma.sportEventRoundMatch.deleteMany({ where: { sportEventId, NOT: FIELD_MATCH_WHERE, id: { notIn: keptIds } } }),
      // A held match, a few at most, each written in place.
      ...keptWrites.flatMap(({ write, keep }) => keptMatchWrites(this.prisma, write, keep, roundIdOf)),
      ...inserts,
      // A held match's links, once the matches they name are written.
      ...linked.map(({ write }) => updateMatch(this.prisma, write.id, linksOf(write))),
      // A moved-in Game's link, cleared by its old Game's removal above, to the new Game holding its provider id (#3575).
      ...relinks.map(({ id, movedToGameId }) => updateGame(this.prisma, id, { movedToGameId })),
      ...(jobs.length > 0 ? [backgroundJobsInsert(this.prisma, jobs)] : []),
    ]);
  }

  /**
   * The Games of other events the feed moved into this event's Games, each with the new Game that
   * will hold the provider id its Game held at the league's mapping (#3575); none whose id the
   * reload does not place again, since the feed no longer lists that game here. Read before the
   * write's transaction: a feed's reload runs in the field sync's unit of work under the event's
   * lock (#3501), and the scores write that records a move into this event takes the same lock, so
   * no move into it is recorded between this read and the write.
   */
  private async movedInRelinks(sportEventId: string, sportLeagueProviderMappingId: string, gameIdOf: ReadonlyMap<string, string>): Promise<Array<{ id: string; movedToGameId: string }>> {
    if (gameIdOf.size === 0) return [];
    const movedIn = await this.prisma.sportEventRoundMatchGame.findMany({
      where: { sportEventId: { not: sportEventId }, movedTo: { sportEventId } },
      select: { id: true, movedTo: { select: { providerMappings: { where: { sportLeagueProviderMappingId }, select: { externalId: true } } } } },
      orderBy: { id: 'asc' },
    });
    return movedIn.flatMap(({ id, movedTo }) => {
      const movedToGameId = gameIdOf.get(movedTo?.providerMappings[0]?.externalId ?? '');
      return movedToGameId === undefined ? [] : [{ id, movedToGameId }];
    });
  }

  /** The event's round ids by number, for a match written in place. */
  private async roundIdsOf(sportEventId: string): Promise<(roundNumber: number) => string> {
    const rounds = await this.prisma.sportEventRound.findMany({ where: { sportEventId }, select: { id: true, roundNumber: true } });
    return (roundNumber) => {
      const round = rounds.find((each) => each.roundNumber === roundNumber);
      if (round === undefined) throw new Error(`Sport event ${sportEventId} has no round ${roundNumber}`);
      return round.id;
    };
  }

  async addMatches(sportEventId: string, matches: FeedBracketWrite, jobs: readonly BackgroundJobRequest[] = []): Promise<void> {
    const { statements: inserts } = await this.matchInserts(sportEventId, matches);
    await this.prisma.$transaction([...inserts, ...(jobs.length > 0 ? [backgroundJobsInsert(this.prisma, jobs)] : [])]);
  }

  /**
   * The inserts of `write`'s matches with their sides, Game 1s and side results, one per table, and
   * each Game 1's provider id at the league's mapping (#3265); ids chosen here. Beside them, each new
   * Game 1's id by the provider id it will hold, and that mapping (null for a write naming no
   * provider id).
   */
  private async matchInserts(sportEventId: string, write: FeedBracketWrite) {
    // A feed match's Game 1 id is written beside it, never as a column of the match.
    const matches: readonly SportEventRoundMatchWrite[] = write.matches.map(({ gameOneExternalId: _gameOneExternalId, ...match }) => match);
    const [rounds, mapping, ourKeys] = await Promise.all([
      this.prisma.sportEventRound.findMany({
        where: { sportEventId },
        select: { id: true, roundNumber: true, sportEventSlotId: true },
      }),
      write.matches.some((match) => match.gameOneExternalId !== null) ? eventLeagueMappingOf(this.prisma, sportEventId, write.providerCode) : Promise.resolve(null),
      matches.length === 0 ? Promise.resolve(null) : ourKeysMappingsOfEvent(this.prisma, sportEventId),
    ]);
    const idOfMatch = new Map(write.matches.flatMap((match) => (match.gameOneExternalId === null ? [] : [[match.id, match.gameOneExternalId] as const])));
    const roundByNumber = new Map(rounds.map((round) => [round.roundNumber, round]));
    // Ids chosen here, so the sides, Games and side results go in one insert each.
    const data = matches.map(({ roundNumber, sides, isNeutralSite, gameOneLock, ...match }) => {
      const round = roundByNumber.get(roundNumber);
      if (round === undefined) {
        throw new Error(`Sport event ${sportEventId} has no round ${roundNumber}`);
      }
      return {
        // A loaded bracket's Matches and Game 1s have not been played.
        match: { ...match, sportEventId, sportEventRoundId: round.id, status: MATCH_INITIAL_STATUS },
        sportEventSlotId: round.sportEventSlotId,
        gameId: randomUUID(),
        isNeutralSite,
        // Its lock, worked out by the lock rule before the write, goes in the Game's own insert (#3376).
        lock: gameOneLock ?? { locksAt: null, lockSource: null },
        sides: sides.map((side) => ({ ...side, id: randomUUID() })),
      };
    });
    const gameIdOf = new Map(data.flatMap(({ match, gameId }) => {
      const externalId = idOfMatch.get(match.id);
      return externalId === undefined ? [] : [[externalId, gameId] as const];
    }));
    const statements = [
      createMatches(this.prisma, data.map((each) => each.match)),
      this.prisma.sportEventRoundMatchSide.createMany({
        data: data.flatMap(({ match, sides }) => sides.map(({ homeAway: _homeAway, ...side }) => ({ ...side, sportEventId, sportEventRoundMatchId: match.id }))),
      }),
      // Every match has its Game 1 from the start, played in its round's slot, with both sides' results.
      createGames(this.prisma, data.map(({ match, gameId, sportEventSlotId, isNeutralSite, lock }) => ({ id: gameId, sportEventId, sportEventRoundMatchId: match.id, sportEventSlotId, gameNumber: 1, status: match.status, scheduledDate: match.scheduledDate, scheduledDatePrecision: match.scheduledDatePrecision, isNeutralSite, ...lock }))),
      createSideResults(this.prisma, data.flatMap(({ match, gameId, sides }) => sides.map((side) => ({
        sportEventRoundMatchId: match.id, sportEventRoundMatchGameId: gameId, sportEventRoundMatchSideId: side.id, homeAway: side.homeAway,
      })))),
      // A feed's Game 1 holds its game's provider id from the moment it is written (#3265).
      ...(mapping === null ? [] : [this.prisma.sportEventRoundMatchGameProviderMapping.createMany({
        data: data.flatMap(({ match, gameId }) => {
          const externalId = idOfMatch.get(match.id);
          return externalId === undefined ? [] : [{ sportEventRoundMatchGameId: gameId, externalId, ...mapping }];
        }),
      })]),
      // Each Game 1's own id at every other provider naming our keys the league reads (#3288 slice c3).
      ...(ourKeys === null || ourKeys.mappings.length === 0 ? [] : [this.prisma.sportEventRoundMatchGameProviderMapping.createMany({
        data: ourKeysGameRows(ourKeys.sportLeagueId, ourKeys.mappings, data.map(({ gameId }) => gameId), mapping?.sportLeagueProviderMappingId ?? null),
        skipDuplicates: true,
      })]),
    ];
    return { statements, gameIdOf, mapping };
  }

  async edit(id: string, { spread, gameOneHomeAway = [], kickoff: kickoffWrite }: SportEventRoundMatchEdit, jobs: readonly BackgroundJobRequest[] = []): Promise<void> {
    // A kickoff and its precision change together (#3068).
    const kickoff = kickoffWrite === undefined ? {} : (kickoffWrite.scheduled ?? { scheduledDate: null, scheduledDatePrecision: null });
    await this.prisma.$transaction([
      updateMatch(this.prisma, id, kickoff),
      // A match's two sides at most, each its own value (waits on #2834).
      ...gameOneHomeAway.map(({ sideNumber, homeAway }) => updateSideResultsWhere(
        this.prisma,
        { sportEventRoundMatchId: id, game: { gameNumber: 1 }, side: { sideNumber } },
        { homeAway },
      )),
      ...(spread === undefined ? [] : [this.prisma.sportEventRoundMatchSide.updateMany({ where: { sportEventRoundMatchId: id, sideNumber: 1 }, data: { spread } })]),
      ...(jobs.length > 0 ? [backgroundJobsInsert(this.prisma, jobs)] : []),
    ]);
  }

  async saveGamePeriodScores({ sportEventRoundMatchId, gameId, sides }: GamePeriodScoresWrite & { source: FactSource }, jobs: readonly BackgroundJobRequest[] = []): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await writePeriodScores(tx, [{ sportEventRoundMatchId, gameId, sides }]);
      if (jobs.length > 0) await insertBackgroundJobs(tx, jobs);
    });
  }

  async applyStatuses(statuses: readonly MatchStatusWrite[], jobs: readonly BackgroundJobRequest[] = []): Promise<void> {
    if (statuses.length === 0) return;
    // The matches given the same status share one statement, however many a sync found live.
    const idsByStatus = new Map<MatchStatus, string[]>();
    for (const { id, status } of statuses) {
      const ids = idsByStatus.get(status) ?? [];
      ids.push(id);
      idsByStatus.set(status, ids);
    }
    await this.prisma.$transaction(async (tx) => {
      for (const [status, ids] of idsByStatus) {
        // A result entered since the sync read the match stands: only an unplayed or live one moves.
        // One statement per distinct match status, a handful of statuses at most.
        await moveMatchStatus(tx, ids, matchStatusMoveFrom(status, LIVE_FROM));
      }
      if (jobs.length > 0) await insertBackgroundJobs(tx, jobs);
    });
  }

  async placeSides(matches: readonly { id: string; sides: readonly MatchSideTeam[] }[], at: Date, jobs: readonly BackgroundJobRequest[] = []): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      // Only the sides whose team changes are written, so a side keeping its team keeps its time (10h.2d).
      const stored = await tx.sportEventRoundMatchSide.findMany({
        where: { sportEventRoundMatchId: { in: matches.map((match) => match.id) } },
        select: { id: true, sportEventRoundMatchId: true, sideNumber: true, sportEventParticipantId: true },
      });
      const storedSide = (matchId: string, sideNumber: number) => stored.find((side) => side.sportEventRoundMatchId === matchId && side.sideNumber === sideNumber);
      const changed = matches.map(({ id, sides }) => ({ id, sides: sides.filter((side) => storedSide(id, side.sideNumber)?.sportEventParticipantId !== side.sportEventParticipantId) }));
      const freed = changed.flatMap(({ id, sides }) => sides.flatMap((side) => storedSide(id, side.sideNumber)?.id ?? []));
      // A team moving between two sides of one round is free first, so the unique team-per-match key holds.
      await tx.sportEventRoundMatchSide.updateMany({ where: { id: { in: freed } }, data: { sportEventParticipantId: null, teamSetAt: null } });
      for (const { id, sides } of changed) await Promise.all(sideTeamUpdates(tx, id, sides, at));
      if (jobs.length > 0) await insertBackgroundJobs(tx, jobs);
    });
  }

  /**
   * Each result's status is the feed's value (or a test event's entered one), moved by
   * `match-status.ts`. A batch's results are written together (#3800): each status, outcome and
   * Game status move once per value, the side scores in one call, the standings once and the jobs
   * in one insert.
   */
  async applyResults({ results, sideFills, standings, jobs = [] }: MatchResultApply): Promise<void> {
    // A match named twice takes its last result, with the override effects of each (`MatchResultApply`).
    const latest = [...new Map(results.map((result) => [result.id, result])).values()];
    const effects = results.flatMap((result) => (result.gameOne?.enterableFacts ? [{ at: result.gameOne.enterableFacts.at, effects: result.gameOne.enterableFacts.overrideEffects }] : []));
    const fills = [...new Map(sideFills.map((fill) => [`${fill.id}:${String(fill.sideNumber)}`, fill])).values()];
    await this.prisma.$transaction(async (tx) => {
      for (const [, group] of groupBy(latest, (result) => `${result.status}:${result.ending}`)) {
        // one statement per status and ending a batch writes, not per result
        await moveMatchStatus(tx, group.map((result) => result.id), matchStatusMoveTo(group[0].status), group[0].ending);
      }
      const outcomes = latest.flatMap((result) => result.outcomes.map(({ sideNumber, outcome }) => ({ sportEventRoundMatchId: result.id, sideNumber, outcome })));
      for (const [, group] of groupBy(outcomes, (each) => each.outcome)) {
        // poolmaster-allow-query-in-loop: one statement per outcome (won, lost, tied, pending), not per side
        await tx.sportEventRoundMatchSide.updateMany({ where: { OR: group.map(({ sportEventRoundMatchId, sideNumber }) => ({ sportEventRoundMatchId, sideNumber })) }, data: { outcome: group[0].outcome } });
      }
      // A single game's Game 1 is the match: it takes the result's status and completion time.
      const gameOnes = latest.flatMap((result) => (result.gameOne === null ? [] : [{ result, gameOne: result.gameOne }]));
      for (const [, group] of groupBy(gameOnes, ({ result, gameOne }) => `${result.status}:${String(gameOne.enterableFacts?.at.getTime() ?? null)}:${String(result.completedAt?.getTime() ?? null)}`)) {
        const [{ result, gameOne }] = group;
        // one statement per status and time a batch writes, not per Game
        await moveGameStatus(tx, group.map((each) => each.gameOne.gameId), matchStatusMoveTo(result.status), gameOne.enterableFacts?.at ?? null, result.completedAt);
      }
      await writeSideScores(tx, gameOnes.map(({ result, gameOne }) => ({ sportEventRoundMatchId: result.id, gameId: gameOne.gameId, scores: gameOne.scores })));
      // What the writes did to the standing overrides of the side scores they reached (#3284).
      for (const [, group] of groupBy(effects, (each) => String(each.at.getTime()))) {
        // one call per time a batch writes, not per result
        await applyAdminOverrideSyncEffects(tx, group.flatMap((each) => each.effects), group[0].at);
      }
      for (const sideFill of fills) {
        // The same team written again keeps its time (10h.2d).
        // poolmaster-allow-query-in-loop: each result's next match and third-place match, each side its own team
        await tx.sportEventRoundMatchSide.updateMany({
          where: { sportEventRoundMatchId: sideFill.id, sideNumber: sideFill.sideNumber, ...otherTeamThan(sideFill.sportEventParticipantId) },
          data: { sportEventParticipantId: sideFill.sportEventParticipantId, teamSetAt: sideFill.teamSetAt },
        });
      }
      // Every team's standing in a fixed number of statements, however big the bracket (#1252).
      if (standings.length > 0) {
        const named = standings.map(({ sportEventParticipantId }) => sportEventParticipantId);
        await rewriteStandings(tx, standings.map(({ sportEventParticipantId, ...standing }) => ({ sportEventParticipantId, standing })), await findStandingsOf(tx, named));
      }
      if (jobs.length > 0) await insertBackgroundJobs(tx, jobs);
    });
  }
}

/** The rows by key, in first-seen order: each group non-empty. */
function groupBy<Row>(rows: readonly Row[], keyOf: (row: Row) => string): Map<string, [Row, ...Row[]]> {
  const groups = new Map<string, [Row, ...Row[]]>();
  for (const row of rows) {
    const group = groups.get(keyOf(row));
    if (group === undefined) groups.set(keyOf(row), [row]);
    else group.push(row);
  }
  return groups;
}

/**
 * The statements setting each named side's team, at the time of the write (10h.2d): a side that
 * already holds the team is left alone, so it keeps its time.
 */
function sideTeamUpdates(db: Db, sportEventRoundMatchId: string, sides: readonly MatchSideTeam[], now: Date) {
  // poolmaster-allow-query-in-loop: a match's two sides at most
  return sides.map(({ sideNumber, sportEventParticipantId }) => db.sportEventRoundMatchSide.updateMany({
    where: { sportEventRoundMatchId, sideNumber, ...otherTeamThan(sportEventParticipantId) },
    data: { sportEventParticipantId, teamSetAt: sportEventParticipantId === null ? null : now },
  }));
}

/**
 * A side that does not hold this team, so a write of the same team changes nothing and keeps its
 * time: one shape for a team and for none (SQL `IS DISTINCT FROM`, the empty side listed apart
 * because `NOT (team = x)` leaves an empty side out). Clearing an empty side matches it, and writes
 * the nothing it already holds.
 */
function otherTeamThan(sportEventParticipantId: string | null): Prisma.SportEventRoundMatchSideWhereInput {
  return { OR: [{ sportEventParticipantId: null }, { NOT: { sportEventParticipantId } }] };
}

/** One Game's side scores to write. */
interface GameSideScores {
  sportEventRoundMatchId: string;
  gameId: string;
  scores: readonly (GameSideScoreWrite & { homeAway?: HomeAway })[];
}

/**
 * Each Game's side result ids by side number, created where a side has none yet: one read and at
 * most one insert, however many Games, so a sync's batch costs the same reads for 2 games as 20.
 */
async function sideResultsOf(
  db: RepositoryTransactionClient,
  games: readonly { sportEventRoundMatchId: string; gameId: string; sideNumbers: readonly number[] }[],
): Promise<Map<string, Map<number, string>>> {
  const gameIds = games.map((game) => game.gameId);
  const sides = await db.sportEventRoundMatchSide.findMany({
    where: { sportEventRoundMatchId: { in: games.map((game) => game.sportEventRoundMatchId) } },
    select: {
      id: true, sideNumber: true, sportEventRoundMatchId: true,
      gameResults: { where: { sportEventRoundMatchGameId: { in: gameIds } }, select: { id: true, sportEventRoundMatchGameId: true } },
    },
  });
  const sidesOfMatch = (matchId: string) => sides.filter((side) => side.sportEventRoundMatchId === matchId);
  const missing = games.flatMap((game) => sidesOfMatch(game.sportEventRoundMatchId)
    .filter((side) => game.sideNumbers.includes(side.sideNumber) && !side.gameResults.some((result) => result.sportEventRoundMatchGameId === game.gameId))
    .map((side) => ({ sportEventRoundMatchId: game.sportEventRoundMatchId, sportEventRoundMatchGameId: game.gameId, sportEventRoundMatchSideId: side.id })));
  const created = missing.length === 0 ? [] : await createSideResultsAndReturn(db, missing, { id: true, sportEventRoundMatchSideId: true, sportEventRoundMatchGameId: true });
  const results = [
    ...sides.flatMap((side) => side.gameResults.map((result) => ({ id: result.id, gameId: result.sportEventRoundMatchGameId, sideId: side.id }))),
    ...created.map((result) => ({ id: result.id, gameId: result.sportEventRoundMatchGameId, sideId: result.sportEventRoundMatchSideId })),
  ];
  return new Map(games.map((game) => [game.gameId, new Map(sidesOfMatch(game.sportEventRoundMatchId).flatMap((side) => {
    const result = results.find((each) => each.gameId === game.gameId && each.sideId === side.id);
    return result ? [[side.sideNumber, result.id] as const] : [];
  }))]));
}

function requireResult(results: ReadonlyMap<string, ReadonlyMap<number, string>>, gameId: string, sideNumber: number): string {
  const id = results.get(gameId)?.get(sideNumber);
  if (id === undefined) throw new Error(`Game ${gameId} has no side ${String(sideNumber)}`);
  return id;
}

/**
 * Replaces the periods of play, overtime included, of each side a write names with the ones given
 * (#2046, #2476), keeping its shoot-out and leaving a side the write does not name as it is (a
 * side whose periods a root admin holds, #3281): one read of the side results, one delete and one insert for the batch. The
 * one path for an admin's period entry and a provider's periods alike.
 */
async function writePeriodScores(db: RepositoryTransactionClient, writes: readonly GamePeriodScoresWrite[]): Promise<void> {
  if (writes.length === 0) return;
  const results = await sideResultsOf(db, writes.map(({ sportEventRoundMatchId, gameId, sides }) => ({ sportEventRoundMatchId, gameId, sideNumbers: sides.map((side) => side.sideNumber) })));
  await db.sportEventRoundMatchGameSideResultPeriodScore.deleteMany({
    where: { sportEventRoundMatchGameSideResultId: { in: writes.flatMap(({ gameId, sides }) => sides.map(({ sideNumber }) => requireResult(results, gameId, sideNumber))) }, kind: { not: PeriodKind.SHOOTOUT } },
  });
  const rows = writes.flatMap(({ gameId, sides }) => sides.flatMap(({ sideNumber, periodScores }) => periodScores.map((period) => ({
    ...period, sportEventRoundMatchGameSideResultId: requireResult(results, gameId, sideNumber),
  }))));
  if (rows.length > 0) await db.sportEventRoundMatchGameSideResultPeriodScore.createMany({ data: rows });
}

/**
 * Writes each side's score in each Game, where it played when given, and its shoot-out, or none:
 * one read, one update per side result and a fixed number of shoot-out writes for the batch.
 */
async function writeSideScores(db: RepositoryTransactionClient, games: readonly GameSideScores[]): Promise<void> {
  // A write that names no side's score (a Game called off) has nothing to read or clear (#3830).
  if (games.every((game) => game.scores.length === 0)) return;
  const results = await sideResultsOf(db, games.map(({ sportEventRoundMatchId, gameId, scores }) => ({ sportEventRoundMatchId, gameId, sideNumbers: scores.map((each) => each.sideNumber) })));
  const rows = games.flatMap(({ gameId, scores }) => scores.map((score) => ({ ...score, resultId: requireResult(results, gameId, score.sideNumber) })));
  // Each scored side result, each row its own value (waits on #2834).
  await Promise.all(rows.map(({ resultId, score, homeAway }) => updateSideResult(db, resultId, { score, ...(homeAway !== undefined && { homeAway }) })));
  await db.sportEventRoundMatchGameSideResultPeriodScore.deleteMany({ where: { sportEventRoundMatchGameSideResultId: { in: rows.map((row) => row.resultId) }, kind: PeriodKind.SHOOTOUT } });
  const shootouts = rows.flatMap(({ resultId, shootoutScore }) => (shootoutScore === null ? [] : [{
    sportEventRoundMatchGameSideResultId: resultId, kind: PeriodKind.SHOOTOUT, periodNumber: 1, score: shootoutScore,
  }]));
  if (shootouts.length > 0) await db.sportEventRoundMatchGameSideResultPeriodScore.createMany({ data: shootouts });
}

type GameRow = Prisma.SportEventRoundMatchGameGetPayload<{ include: typeof GAME_SIDE_RESULTS_INCLUDE }>;

/** A Game row with its results: its schedule (`toScheduledGame`) and each side's result. */
function toGame({ sideResults, ...game }: GameRow): SportEventRoundMatchGame {
  return { ...toScheduledGame({ ...game, sideResults }), sideResults: sideResults.map(toGameSideResult) };
}

/** A Game row as it is scheduled (#3964): its own columns, and where each side plays it, from its side result rows. */
function toScheduledGame(
  { sideResults, ...game }: Prisma.SportEventRoundMatchGameGetPayload<{ include: { sideResults: { select: { homeAway: true; side: { select: { sideNumber: true } } } } } }>,
): SportEventRoundMatchScheduledGame {
  return { ...game, sides: sideResults.map((result) => ({ sideNumber: result.side.sideNumber, homeAway: result.homeAway })) };
}

/** A match row with its Games as they are scheduled (`MATCH_SCHEDULE_INCLUDE`): no score. */
function toSportEventRoundMatchSchedule({ games, ...row }: Prisma.SportEventRoundMatchGetPayload<{ include: typeof MATCH_SCHEDULE_INCLUDE }>): SportEventRoundMatchSchedule {
  return { ...toSportEventRoundMatchStructure(row), games: games.map(toScheduledGame) };
}

/** A side result read with its side's number and its period scores (`GAME_SIDE_RESULTS_INCLUDE`). */
export function toGameSideResult(result: GameRow['sideResults'][number]): SportEventRoundMatchGameSideResult {
  return {
    sportEventRoundMatchSideId: result.sportEventRoundMatchSideId,
    sideNumber: result.side.sideNumber,
    score: result.score,
    position: result.position,
    startPosition: result.startPosition,
    scoreToPar: result.scoreToPar,
    periodsCompleted: result.periodsCompleted,
    status: result.status,
    periodScores: result.periodScores,
  };
}

function toSportEventRoundMatch({ games, ...row }: Prisma.SportEventRoundMatchGetPayload<{ include: typeof MATCH_RESULTS_INCLUDE }>): SportEventRoundMatchResults {
  return { ...toSportEventRoundMatchStructure(row), games: games.map(toGame) };
}

/** A match row as its shape (#3953): what every depth of read maps of the match's own rows. */
function toSportEventRoundMatchStructure(
  { sportEventRound, sportEventRoundId: _roundId, sides, seedGroup, ...row }: Prisma.SportEventRoundMatchGetPayload<{ include: typeof MATCH_SHAPE_INCLUDE }>,
): SportEventRoundMatchStructure {
  const { sportLeagueSeasonCompetitionId } = sportEventRound.eventSlot.seasonSlot;
  return {
    ...row,
    seedGroupCode: seedGroup?.code ?? null,
    seedGroupName: seedGroup === null
      ? null
      : seedGroupNameOf(seedGroup.name, seedGroup.seasonNames.find((each) => each.sportLeagueSeasonCompetitionId === sportLeagueSeasonCompetitionId)?.name ?? null),
    roundNumber: sportEventRound.roundNumber,
    slot: toRoundSlot(sportEventRound.eventSlot),
    sides: sides.map((side) => ({
      id: side.id,
      sideNumber: side.sideNumber,
      sportEventParticipantId: side.sportEventParticipantId,
      spread: side.spread === null ? null : Number(side.spread),
      outcome: side.outcome,
      teamSetAt: side.teamSetAt,
    })),
  };
}

/**
 * The league mappings a game id is read at (#2678): each league's mapping of the provider that one
 * of its sync kinds reads (#3288), the one its syncs and webhooks write. A league can map two
 * provider leagues of one provider (a same-provider switch copies its ids), so its other mapping's
 * stale ids are never read. A league that syncs no kind (one not synced yet) has at most one
 * mapping of a provider, which stands in.
 */
function leagueMappingsOf(providerCode: ProviderCode) {
  return {
    providerLeague: { provider: { code: providerCode } },
    OR: [{ syncKinds: { some: {} } }, { sportLeague: { syncProviders: { none: {} } } }],
  } satisfies Prisma.SportLeagueProviderMappingWhereInput;
}

/** The provider game ids of these that a Game of another event in this event's league holds. */
function heldElsewhereWhere(sportEventId: string, providerCode: ProviderCode, externalIds: readonly string[]) {
  return {
    externalId: { in: [...new Set(externalIds)] },
    sportLeagueProviderMapping: { ...leagueMappingsOf(providerCode), sportLeague: { sportEvents: { some: { id: sportEventId } } } },
    game: { sportEventId: { not: sportEventId } },
  } satisfies Prisma.SportEventRoundMatchGameProviderMappingWhereInput;
}

/** What a Game is read with: its id at its own league's mapping of the provider that its syncs read. */
function gameInclude(providerCode: ProviderCode) {
  return {
    ...GAME_SIDE_RESULTS_INCLUDE,
    providerMappings: { where: { sportLeagueProviderMapping: leagueMappingsOf(providerCode) }, select: { externalId: true } },
  } satisfies Prisma.SportEventRoundMatchGameInclude;
}

function toProviderMappedGame({ providerMappings, ...game }: Prisma.SportEventRoundMatchGameGetPayload<{ include: ReturnType<typeof gameInclude> }>): ProviderMappedGame {
  // Read at its league's one mapping its syncs read (#2678), where a Game has at most one id.
  return { game: toGame(game), externalId: providerMappings[0]?.externalId ?? null };
}

/**
 * The event's league's mapping a sync's game ids are written at (#2678), by the rule they are read
 * by (`leagueMappingsOf`): the mapping its syncs read, or its one mapping of the provider while it
 * selects none. Throws where that is not a mapping of the provider, or is not one.
 */
/**
 * The league of an event, and every mapping at a provider naming our keys some sync of it reads
 * (#3288 slice c3): one read. None for a test event (#3290): its Games' ids are written by its load
 * alone, as the provider's own ids, and one made by hand holds none, so no sync feeds it.
 */
async function ourKeysMappingsOfEvent(tx: RepositoryTransactionClient, sportEventId: string): Promise<{ sportLeagueId: string; mappings: OurKeysSyncMapping[] }> {
  const event = await tx.sportEvent.findUniqueOrThrow({
    relationLoadStrategy: 'join',
    where: { id: sportEventId },
    select: { sportLeagueId: true, sportLeague: { select: { syncProviders: SYNC_MAPPINGS_WITH_PROVIDER_SELECT } }, slots: { select: { seasonSlot: { select: { isTestData: true } } } } },
  });
  return { sportLeagueId: event.sportLeagueId, mappings: isTestEvent(event.slots.map(({ seasonSlot }) => seasonSlot)) ? [] : ourKeysGameMappingsOf(event.sportLeague.syncProviders) };
}

async function eventLeagueMappingOf(tx: RepositoryTransactionClient, sportEventId: string, providerCode: ProviderCode): Promise<{ sportLeagueId: string; sportLeagueProviderMappingId: string }> {
  const { sportLeagueId } = await tx.sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { sportLeagueId: true } });
  const mappings = await tx.sportLeagueProviderMapping.findMany({ where: { sportLeagueId, ...leagueMappingsOf(providerCode) }, select: { id: true } });
  const mapping = mappings.length === 1 ? mappings.at(0) : undefined;
  if (mapping === undefined) {
    throw new Error(`Sport league ${sportLeagueId} has ${String(mappings.length)} mappings of provider ${providerCode} to write its event ${sportEventId}'s game ids at, not one`);
  }
  return { sportLeagueId, sportLeagueProviderMappingId: mapping.id };
}

export class PrismaSportEventRoundMatchGameRepository implements SportEventRoundMatchGameRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async findNamedAtProviderLeague(providerLeagueId: string, kind: typeof ProviderSyncKind.SCORES | typeof ProviderSyncKind.BOX_SCORES, providerGameIds: readonly string[]): Promise<GameNamedAtProvider[]> {
    if (providerGameIds.length === 0) return [];
    const rows = await this.prisma.sportEventRoundMatchGameProviderMapping.findMany({
      where: { externalId: { in: [...providerGameIds] }, game: { movedToGameId: null }, sportLeagueProviderMapping: syncingFrom(providerLeagueId, kind) },
      select: { sportLeagueId: true, sportEventRoundMatchGameId: true, externalId: true, game: { select: { sportEventId: true } } },
      orderBy: { sportEventRoundMatchGameId: 'asc' },
    });
    return rows.map((row) => ({ sportLeagueId: row.sportLeagueId, sportEventId: row.game.sportEventId, sportEventRoundMatchGameId: row.sportEventRoundMatchGameId, providerGameId: row.externalId }));
  }

  async findIdsOfSportLeague(sportLeagueId: string): Promise<string[]> {
    const rows = await this.prisma.sportEventRoundMatchGame.findMany({ where: { match: { sportEvent: { sportLeagueId, ...REAL_EVENT } }, movedToGameId: null }, select: { id: true }, orderBy: { id: 'asc' } });
    return rows.map((row) => row.id);
  }

  async addMissingProviderIds(sportLeagueId: string, rows: readonly GameProviderIdRow[]): Promise<number> {
    if (rows.length === 0) return 0;
    const { count } = await this.prisma.sportEventRoundMatchGameProviderMapping.createMany({ data: rows.map((row) => ({ ...row, sportLeagueId })), skipDuplicates: true });
    return count;
  }

  async findSideResultId(gameId: string, sideNumber: number): Promise<string | null> {
    const row = await this.prisma.sportEventRoundMatchGameSideResult.findFirst({ where: { sportEventRoundMatchGameId: gameId, side: { sideNumber } }, select: { id: true } });
    return row?.id ?? null;
  }

  async findProviderIdsBySportEvent(sportEventId: string, providerCode: ProviderCode): Promise<GameProviderId[]> {
    const rows = await this.prisma.sportEventRoundMatchGameProviderMapping.findMany({
      where: { game: { sportEventId }, sportLeagueProviderMapping: leagueMappingsOf(providerCode) },
      select: { sportEventRoundMatchGameId: true, externalId: true },
      orderBy: { sportEventRoundMatchGameId: 'asc' },
    });
    return rows.map((row) => ({ gameId: row.sportEventRoundMatchGameId, externalId: row.externalId }));
  }

  async findGameIdsByProviderExternalIds(sportEventId: string, providerCode: ProviderCode, externalIds: readonly string[]): Promise<GameProviderId[]> {
    if (externalIds.length === 0) return [];
    const rows = await this.prisma.sportEventRoundMatchGameProviderMapping.findMany({
      where: { externalId: { in: [...new Set(externalIds)] }, game: { sportEventId }, sportLeagueProviderMapping: leagueMappingsOf(providerCode) },
      select: { sportEventRoundMatchGameId: true, externalId: true },
      orderBy: { sportEventRoundMatchGameId: 'asc' },
    });
    return rows.map((row) => ({ gameId: row.sportEventRoundMatchGameId, externalId: row.externalId }));
  }

  async findProviderIdsHeldElsewhere(sportEventId: string, providerCode: ProviderCode, externalIds: readonly string[]): Promise<string[]> {
    if (externalIds.length === 0) return [];
    const rows = await this.prisma.sportEventRoundMatchGameProviderMapping.findMany({
      where: heldElsewhereWhere(sportEventId, providerCode, externalIds),
      select: { externalId: true },
      distinct: ['externalId'],
      orderBy: { externalId: 'asc' },
    });
    return rows.map((row) => row.externalId);
  }

  async findBySportEvent(sportEventId: string, providerCode: ProviderCode): Promise<ProviderMappedGame[]> {
    const rows = await this.prisma.sportEventRoundMatchGame.findMany({
      where: { sportEventId },
      include: gameInclude(providerCode),
      orderBy: [{ sportEventRoundMatchId: 'asc' }, { gameNumber: 'asc' }],
    });
    return rows.map(toProviderMappedGame);
  }

  async findGamesHeldElsewhere(sportEventId: string, providerCode: ProviderCode, externalIds: readonly string[]): Promise<GameHeldElsewhere[]> {
    if (externalIds.length === 0) return [];
    const rows = await this.prisma.sportEventRoundMatchGameProviderMapping.findMany({
      where: heldElsewhereWhere(sportEventId, providerCode, externalIds),
      select: { externalId: true, sportEventRoundMatchGameId: true, game: { select: { sportEventId: true } } },
    });
    return rows.map(({ externalId, sportEventRoundMatchGameId, game }) => ({ providerGameId: externalId, sportEventRoundMatchGameId, sportEventId: game.sportEventId }));
  }

  async findNotifiedGames(providerCode: ProviderCode, providerLeagueCode: string, providerGameId: string): Promise<NotifiedGame[]> {
    const games = await this.prisma.sportEventRoundMatchGame.findMany({
      where: {
        providerMappings: {
          some: {
            externalId: providerGameId,
            sportLeagueProviderMapping: { ...leagueMappingsOf(providerCode), providerLeague: { provider: { code: providerCode }, code: providerLeagueCode } },
          },
        },
      },
      select: { id: true, sportEventId: true },
    });
    return games.map((game) => ({ sportEventRoundMatchGameId: game.id, sportEventId: game.sportEventId }));
  }

  /** A scored Game's status is the feed's value, moved by `match-status.ts`. */
  async applySync({ sportEventId, providerCode, created, mapped, moved, rescheduled, scores, periods, enterableFacts }: SportEventRoundMatchGameSync, jobs: readonly BackgroundJobRequest[] = []): Promise<void> {
    const overrideEffects = enterableFacts?.overrideEffects ?? [];
    if (created.length === 0 && mapped.length === 0 && moved.length === 0 && rescheduled.length === 0 && scores.length === 0 && periods.length === 0 && overrideEffects.length === 0) return;
    if (mapped.length > 0 && providerCode === null) throw new Error('A Game sync that maps provider ids names its provider.');
    await this.prisma.$transaction(async (tx) => {
      // A Game a sync adds has not been played; its score, if any, moves it below.
      if (created.length > 0) {
        await createGames(tx, created.map((game) => ({ ...game, status: MATCH_INITIAL_STATUS })));
        // Each its own id at every provider naming our keys the league reads (#3288 slice c3); the
        // sync's own provider gives it its id below, as `mapped`.
        const ourKeys = await ourKeysMappingsOfEvent(tx, sportEventId);
        const madeAt = providerCode === null ? null : (await eventLeagueMappingOf(tx, sportEventId, providerCode)).sportLeagueProviderMappingId;
        const rows = ourKeysGameRows(ourKeys.sportLeagueId, ourKeys.mappings, created.map((game) => game.id), madeAt);
        if (rows.length > 0) await tx.sportEventRoundMatchGameProviderMapping.createMany({ data: rows, skipDuplicates: true });
      }
      if (mapped.length > 0 && providerCode !== null) {
        const mapping = await eventLeagueMappingOf(tx, sportEventId, providerCode);
        // A mapped id leaves the Game it was on (a moved game), and the Game's old id leaves it (a re-issued one), within the league's mapping (#2678).
        await tx.sportEventRoundMatchGameProviderMapping.deleteMany({
          where: {
            sportLeagueProviderMappingId: mapping.sportLeagueProviderMappingId,
            OR: [
              { externalId: { in: mapped.map((each) => each.externalId) } },
              { sportEventRoundMatchGameId: { in: mapped.map((each) => each.sportEventRoundMatchGameId) } },
            ],
          },
        });
        await tx.sportEventRoundMatchGameProviderMapping.createMany({ data: mapped.map((each) => ({ ...each, ...mapping })) });
      }
      // The Games one sync found moved, each row its own value (waits on #2834)
      for (const { id, movedToGameId } of moved) await updateGame(tx, id, { movedToGameId });
      // The later Games one sync gave a new kickoff, each row its own value (waits on #2834)
      for (const { id, scheduledDate, scheduledDatePrecision } of rescheduled) await updateGame(tx, id, { scheduledDate, scheduledDatePrecision });
      // The Games one sync scored, each row its own value (waits on #2834).
      for (const { id, status, completedAt } of scores) await moveGameStatus(tx, [id], matchStatusMoveTo(status), enterableFacts?.at ?? null, completedAt);
      await writeSideScores(tx, scores.map(({ id, sportEventRoundMatchId, sides }) => ({ sportEventRoundMatchId, gameId: id, scores: sides })));
      // Each Game's periods, with its score (#2476).
      await writePeriodScores(tx, periods);
      // What the write did to the standing overrides of the kickoffs, periods and scores it reached (#3281, #3284).
      if (enterableFacts !== null) await applyAdminOverrideSyncEffects(tx, overrideEffects, enterableFacts.at);
      if (jobs.length > 0) await backgroundJobsInsert(tx, jobs);
    });
  }

  async recordProviderNotification(gameIds: readonly string[], receivedAt: Date): Promise<void> {
    if (gameIds.length === 0) return;
    await updateGamesWhere(this.prisma, { id: { in: [...gameIds] } }, { lastProviderNotificationAt: receivedAt });
  }

  async recordEventNotification(sportEventIds: readonly string[], receivedAt: Date): Promise<void> {
    if (sportEventIds.length === 0) return;
    // On the (event, status) index: each event's Games in play, as the sync tick reads them.
    await updateGamesWhere(this.prisma, { sportEventId: { in: [...sportEventIds] }, ...gameInPlayWhere(receivedAt, await dayOnlyGamesDueOnEvents(this.prisma, receivedAt, [...sportEventIds])) }, { lastProviderNotificationAt: receivedAt });
  }
}

/** A match that names no match after it. */
const NO_LINKS = { advancesToMatchId: null, advancesToSideNumber: null, loserAdvancesToMatchId: null, loserAdvancesToSideNumber: null } as const satisfies MatchColumns;

/** The matches a bracket write sends its winner and loser on to. */
function linksOf(write: SportEventRoundMatchWrite): MatchColumns {
  return { advancesToMatchId: write.advancesToMatchId, advancesToSideNumber: write.advancesToSideNumber, loserAdvancesToMatchId: write.loserAdvancesToMatchId, loserAdvancesToSideNumber: write.loserAdvancesToSideNumber };
}

/** A load that holds no match: every match is deleted and inserted again. */
const NOTHING_HELD: HeldBracket = { kept: [], droppedOverrideIds: [], droppedTiebreakerSlotIds: [] };

/** A kept match's side, written in place: its team, left alone when unchanged (so its time set stays). */
function keptSideWrite(db: Db, matchId: string, side: MatchSideWrite) {
  return db.sportEventRoundMatchSide.updateMany({
    where: { sportEventRoundMatchId: matchId, sideNumber: side.sideNumber, ...otherTeamThan(side.sportEventParticipantId) },
    data: { sportEventParticipantId: side.sportEventParticipantId, teamSetAt: side.sportEventParticipantId === null ? null : side.teamSetAt ?? null },
  });
}

/**
 * A kept match written in place by its reload write (#3500), links aside: its round, number, seed
 * group and kickoff, each side's team (a side keeping its team keeps its time), and its Game 1's
 * site and kickoff with its lock. A kickoff an override stands on stays as stored.
 */
function keptMatchWrites(db: Db, write: SportEventRoundMatchWrite, keep: KeptBracketMatch, roundIdOf: ((roundNumber: number) => string) | null) {
  if (roundIdOf === null) throw new Error(`Bracket match ${write.id} is kept with no rounds read.`);
  const kickoff = keep.keepsKickoff ? {} : { scheduledDate: write.scheduledDate, scheduledDatePrecision: write.scheduledDatePrecision };
  // A match has exactly two sides: each is one named statement.
  const [side1, side2] = write.sides;
  const homeAwayOf = (side: MatchSideWrite) => updateSideResultsWhere(db, { sportEventRoundMatchGameId: keep.gameOneId, side: { sideNumber: side.sideNumber } }, { homeAway: side.homeAway });
  return [
    updateMatch(db, write.id, { sportEventRoundId: roundIdOf(write.roundNumber), matchNumber: write.matchNumber, seedGroupId: write.seedGroupId, ...kickoff }),
    // A side whose team changes is emptied first, so a team moving to the other side never meets itself there (one team per match).
    db.sportEventRoundMatchSide.updateMany({
      where: { sportEventRoundMatchId: write.id, OR: [{ sideNumber: side1.sideNumber, ...otherTeamThan(side1.sportEventParticipantId) }, { sideNumber: side2.sideNumber, ...otherTeamThan(side2.sportEventParticipantId) }] },
      data: { sportEventParticipantId: null, teamSetAt: null },
    }),
    keptSideWrite(db, write.id, side1),
    keptSideWrite(db, write.id, side2),
    updateGame(db, keep.gameOneId, { isNeutralSite: write.isNeutralSite, ...kickoff, ...(keep.keepsKickoff ? {} : (write.gameOneLock ?? { locksAt: null, lockSource: null })) }),
    homeAwayOf(side1),
    homeAwayOf(side2),
  ];
}
