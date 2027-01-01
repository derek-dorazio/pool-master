/**
 * Prisma adapters for SlotPlayReader and SlotPlayWriter (#3994): what an event has played in the
 * Season slots it covers, and a test slot's play started now.
 */

import { PrismaStartPrecision, type Prisma } from '@prisma/client';
import type { CompletedSlotGame, DatedSlot, EventOnSlot, EventSlotKey, EventSlotKickoffs, EventSlotLockGames, EventSlotPlay, EventSlotRound, EventSlotTake, FinalSlotPlay, GameLockWrites, PairedMatch, PlacedSlot, PlayInMatchAdvances, SlotPlay, SlotStartPlay, SlotPlayReader, SlotPlayWriter } from '@poolmaster/shared/db';
import { gameKickoffWithPrecisionOf, MatchStatus, NOT_OVER_SPORT_EVENT_STATUSES, ProviderSyncKind, SportEventStatus, isEventReleased } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import { updateGamesWhere, updateMatchesWhere } from './match-status';
import { lockOf, notLockedWhere, sameLockGroups } from './prisma-lock';
import { mappingSyncing, NAMES_OUR_KEYS_MAPPING } from './prisma-sync-provider';
import { syncMayWrite } from './prisma-synced-event';
import { COVERS_TEST_SLOT } from './season-slot-select';
import { forgettingReads, ReadMemoKey } from '../core/request-read-memo';

/** A slot's play: its rounds' Match statuses (#2371), read with it. */
const SLOT_PLAY_SELECT = {
  feedFinalAt: true,
  rounds: { select: { matches: { select: { status: true } } } },
} as const satisfies Prisma.SportEventSlotSelect;

function toSlotPlay(slot: Prisma.SportEventSlotGetPayload<{ select: typeof SLOT_PLAY_SELECT }>): SlotPlay {
  return { matchStatuses: slot.rounds.flatMap((round) => round.matches.map((match) => match.status)), feedFinal: slot.feedFinalAt !== null };
}

/** An event's slot with what its Games' locks are worked out from. */
const LOCK_GAMES_SELECT = {
  sportEventId: true,
  sportLeagueSeasonCompetitionSlotId: true,
  games: {
    select: { id: true, gameNumber: true, status: true, movedToGameId: true, scheduledDate: true, scheduledDatePrecision: true, locksAt: true, lockSource: true, match: { select: { scheduledDate: true, scheduledDatePrecision: true } } },
    orderBy: { id: 'asc' },
  },
} as const satisfies Prisma.SportEventSlotSelect;

function toLockGames(slot: Prisma.SportEventSlotGetPayload<{ select: typeof LOCK_GAMES_SELECT }>): EventSlotLockGames {
  return {
    sportEventId: slot.sportEventId,
    seasonSlotId: slot.sportLeagueSeasonCompetitionSlotId,
    games: slot.games.map((game) => ({
      gameId: game.id,
      status: game.status,
      moved: game.movedToGameId !== null,
      kickoff: gameKickoffWithPrecisionOf(game, game.match),
      lock: lockOf(game),
    })),
  };
}

/**
 * A Game that dates its slot (#2689): not moved to another Game, with a kickoff (Game 1's is its
 * match's, `gameKickoffOf`). The events sync reads it (`findSlotsDatedByGames`) to leave
 * such a slot alone; `findSlotKickoffs` reads the same Games through `gameKickoffOf` to date
 * it. Change one and change the other: if they disagree, both writers date the slot and it flaps.
 * A test pins that they agree (sync-slot-matching integration).
 */
const DATED_GAME_WHERE = {
  movedToGameId: null,
  OR: [
    { gameNumber: 1, match: { scheduledDate: { not: null } } },
    { gameNumber: { gt: 1 }, scheduledDate: { not: null } },
  ],
} satisfies Prisma.SportEventRoundMatchGameWhereInput;

export class PrismaSlotPlayReader implements SlotPlayReader {
  constructor(private readonly prisma: ClientFor<'events'>) {}

  async findRounds(sportEventIds: readonly string[]): Promise<EventSlotRound[]> {
    if (sportEventIds.length === 0) return [];
    const rounds = await this.prisma.sportEventRound.findMany({
      relationLoadStrategy: 'join',
      where: { sportEventId: { in: [...new Set(sportEventIds)] } },
      select: { sportEventId: true, roundNumber: true, eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } } },
      orderBy: { roundNumber: 'asc' },
    });
    return rounds.map(({ sportEventId, roundNumber, eventSlot }) => ({ sportEventId, roundNumber, seasonSlotId: eventSlot.sportLeagueSeasonCompetitionSlotId }));
  }

  async findPairedMatches(sportLeagueSeasonId: string, seasonSlotIds: readonly string[]): Promise<PairedMatch[]> {
    if (seasonSlotIds.length === 0) return [];
    const matches = await this.prisma.sportEventRoundMatch.findMany({
      where: { sportEventRound: { eventSlot: { sportLeagueSeasonId, sportLeagueSeasonCompetitionSlotId: { in: [...seasonSlotIds] } } } },
      select: {
        sportEventRound: { select: { eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } } } },
        sides: { orderBy: { sideNumber: 'asc' }, select: { sportEventParticipant: { select: { participantId: true } } } },
      },
    });
    return matches.flatMap(({ sportEventRound, sides }) => {
      const [first, second, ...more] = sides.map((side) => side.sportEventParticipant?.participantId);
      return first === undefined || second === undefined || more.length > 0 ? [] : [{ seasonSlotId: sportEventRound.eventSlot.sportLeagueSeasonCompetitionSlotId, participantIds: [first, second] as const }];
    });
  }

  async findEventOnSlot(seasonSlotId: string): Promise<EventOnSlot | null> {
    const slot = await this.prisma.sportEventSlot.findFirst({ relationLoadStrategy: 'join', where: { seasonSlot: { id: seasonSlotId } }, select: { sportEvent: { select: { id: true, sportLeagueSeasonId: true, status: true } } } });
    return slot === null ? null : { id: slot.sportEvent.id, sportLeagueSeasonId: slot.sportEvent.sportLeagueSeasonId, isDraft: !isEventReleased(slot.sportEvent) };
  }

  async findOfEvents(sportEventIds: readonly string[]): Promise<EventSlotPlay[]> {
    if (sportEventIds.length === 0) return [];
    const slots = await this.prisma.sportEventSlot.findMany({
      where: { sportEventId: { in: [...sportEventIds] } },
      select: { ...SLOT_PLAY_SELECT, sportEventId: true, sportLeagueSeasonCompetitionSlotId: true },
      orderBy: { id: 'asc' },
    });
    return slots.map((slot) => ({ sportEventId: slot.sportEventId, seasonSlotId: slot.sportLeagueSeasonCompetitionSlotId, ...toSlotPlay(slot) }));
  }

  async findOfSlot({ sportEventId, seasonSlotId }: EventSlotKey): Promise<SlotPlay | null> {
    const slot = await this.prisma.sportEventSlot.findFirst({ where: { sportEventId, sportLeagueSeasonCompetitionSlotId: seasonSlotId }, select: SLOT_PLAY_SELECT });
    return slot === null ? null : toSlotPlay(slot);
  }

  async findEventIdOnSlot(seasonSlotId: string): Promise<string | null> {
    const slot = await this.prisma.sportEventSlot.findFirst({ where: { seasonSlot: { id: seasonSlotId } }, select: { sportEventId: true } });
    return slot?.sportEventId ?? null;
  }

  async findEventIdsOnSlots(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (seasonSlotIds.length === 0) return new Map();
    const slots = await this.prisma.sportEventSlot.findMany({
      where: { seasonSlot: { id: { in: [...new Set(seasonSlotIds)] } } },
      select: { sportEventId: true, sportLeagueSeasonCompetitionSlotId: true },
    });
    return new Map(slots.map((slot) => [slot.sportLeagueSeasonCompetitionSlotId, slot.sportEventId] as const));
  }

  async findSlotsDatedByGames(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, DatedSlot>> {
    if (seasonSlotIds.length === 0) return new Map();
    const slots = await this.prisma.sportEventSlot.findMany({
      // Joined, so the database reads one Game of each slot rather than every one (#4205).
      relationLoadStrategy: 'join',
      where: { seasonSlot: { id: { in: [...new Set(seasonSlotIds)] } } },
      select: { sportEventId: true, sportLeagueSeasonCompetitionSlotId: true, games: { where: DATED_GAME_WHERE, select: { id: true }, take: 1 } },
    });
    return new Map(slots.map((slot) => [slot.sportLeagueSeasonCompetitionSlotId, { sportEventId: slot.sportEventId, datedByGames: slot.games.length > 0 }] as const));
  }

  async findPlacedSlots(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, PlacedSlot>> {
    if (seasonSlotIds.length === 0) return new Map();
    const slots = await this.prisma.sportEventSlot.findMany({
      relationLoadStrategy: 'join',
      where: { seasonSlot: { id: { in: [...new Set(seasonSlotIds)] } } },
      // A Game moved to another is not placed here.
      select: { sportEventId: true, sportLeagueSeasonCompetitionSlotId: true, games: { where: { movedToGameId: null }, select: { id: true }, take: 1 } },
    });
    return new Map(slots.map((slot) => [slot.sportLeagueSeasonCompetitionSlotId, { sportEventId: slot.sportEventId, hasPlacedGames: slot.games.length > 0 }] as const));
  }

  async findTestSlotsToStart(now: Date): Promise<string[]> {
    const slots = await this.prisma.sportEventSlot.findMany({
      where: { ...COVERS_TEST_SLOT, sportEvent: { status: { not: SportEventStatus.CANCELLED }, startDate: { gt: now } } },
      select: { sportLeagueSeasonCompetitionSlotId: true },
    });
    return slots.map((slot) => slot.sportLeagueSeasonCompetitionSlotId);
  }

  async findCompletedGames(seasonSlotIds: readonly string[]): Promise<CompletedSlotGame[]> {
    if (seasonSlotIds.length === 0) return [];
    const games = await this.prisma.sportEventRoundMatchGame.findMany({
      relationLoadStrategy: 'join',
      where: { status: MatchStatus.COMPLETED, eventSlot: { sportLeagueSeasonCompetitionSlotId: { in: [...seasonSlotIds] } } },
      select: {
        id: true,
        sportEventId: true,
        gameNumber: true,
        eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } },
        match: { select: { scheduledDate: true, sides: { select: { id: true, sportEventParticipant: { select: { participantId: true } } } } } },
      },
    });
    return games.map(({ id, sportEventId, gameNumber, eventSlot, match }) => ({
      sportEventRoundMatchGameId: id,
      sportEventId,
      seasonSlotId: eventSlot.sportLeagueSeasonCompetitionSlotId,
      gameNumber,
      matchKickoff: match.scheduledDate,
      sides: match.sides.flatMap((side) => (side.sportEventParticipant === null ? [] : [{ sportEventRoundMatchSideId: side.id, participantId: side.sportEventParticipant.participantId }])),
    }));
  }

  async findSlotStartPlays(seasonSlotIds: readonly string[], syncKinds: readonly ProviderSyncKind[]): Promise<ReadonlyMap<string, SlotStartPlay>> {
    if (seasonSlotIds.length === 0) return new Map();
    const atOurKeys = { sportLeagueProviderMapping: { ...mappingSyncing(syncKinds), ...NAMES_OUR_KEYS_MAPPING } };
    const slots = await this.prisma.sportEventSlot.findMany({
      relationLoadStrategy: 'join',
      where: { seasonSlot: { id: { in: [...new Set(seasonSlotIds)] } } },
      select: {
        sportEventId: true,
        sportLeagueSeasonCompetitionSlotId: true,
        // A Game moved to another is not placed here.
        games: { where: { movedToGameId: null }, select: { id: true }, take: 1 },
        sportEvent: {
          select: {
            providerMappings: { where: atOurKeys, select: { id: true }, take: 1 },
            matches: { where: { games: { some: { providerMappings: { some: atOurKeys } } } }, select: { id: true }, take: 1 },
          },
        },
      },
    });
    return new Map(slots.map(({ sportEventId, sportLeagueSeasonCompetitionSlotId, games, sportEvent }) => [sportLeagueSeasonCompetitionSlotId, {
      sportEventId,
      hasPlacedGames: games.length > 0,
      fedAtOurKeys: sportEvent.providerMappings.length + sportEvent.matches.length > 0,
    }] as const));
  }

  async findReleasedSlotIds(seasonSlotIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (seasonSlotIds.length === 0) return new Set();
    const slots = await this.prisma.sportEventSlot.findMany({
      where: { seasonSlot: { id: { in: [...new Set(seasonSlotIds)] } }, sportEvent: { status: { not: SportEventStatus.DRAFT } } },
      select: { sportLeagueSeasonCompetitionSlotId: true },
    });
    return new Set(slots.map((slot) => slot.sportLeagueSeasonCompetitionSlotId));
  }

  async findFinals(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, FinalSlotPlay>> {
    if (seasonSlotIds.length === 0) return new Map();
    // Asked through the Season slot, whose Season the event's slot is indexed by (`onSlots`).
    const slots = await this.prisma.sportEventSlot.findMany({
      where: { seasonSlot: { id: { in: [...seasonSlotIds] } } },
      select: {
        sportEventId: true,
        sportLeagueSeasonCompetitionSlotId: true,
        rounds: {
          select: {
            matches: {
              select: { sides: { select: { outcome: true, sportEventParticipant: { select: { participantId: true } } }, orderBy: { sideNumber: 'asc' } } },
              orderBy: { id: 'asc' },
            },
          },
        },
      },
    });
    return new Map(slots.map((slot) => [slot.sportLeagueSeasonCompetitionSlotId, {
      sportEventId: slot.sportEventId,
      matches: slot.rounds.flatMap((round) => round.matches).map((match) => ({
        sides: match.sides.map((side) => ({ outcome: side.outcome, participantId: side.sportEventParticipant?.participantId ?? null })),
      })),
    }]));
  }

  async findLockGames(sportEventIds: readonly string[]): Promise<EventSlotLockGames[]> {
    return sportEventIds.length === 0 ? [] : this.lockGamesWhere({ sportEventId: { in: [...new Set(sportEventIds)] } });
  }

  async findUnfinishedLockGames(sportLeagueId: string): Promise<EventSlotLockGames[]> {
    return this.lockGamesWhere({ sportEvent: { sportLeagueId, status: { in: [...NOT_OVER_SPORT_EVENT_STATUSES] } } });
  }

  async findLockGamesOfSlot({ sportEventId, seasonSlotId }: EventSlotKey): Promise<EventSlotLockGames | null> {
    return this.lockGamesOfOne({ sportEventId, sportLeagueSeasonCompetitionSlotId: seasonSlotId });
  }

  async findLockGamesOfGame(sportEventId: string, gameId: string): Promise<EventSlotLockGames | null> {
    return this.lockGamesOfOne({ sportEventId, games: { some: { id: gameId, sportEventId } } });
  }

  async findSlotKickoffs(sportEventIds: readonly string[]): Promise<EventSlotKickoffs[]> {
    if (sportEventIds.length === 0) return [];
    const rows = await this.prisma.sportEventSlot.findMany({
      // A slot's start is the events sync's fact: a test slot follows its Games only when its event
      // is fed by documents, as any fed slot does; one made by hand keeps the dates a root admin set
      // with it (#2689, #3706), by the one "is this fact fed" rule (`syncMayWrite`).
      where: { sportEventId: { in: [...new Set(sportEventIds)] }, sportEvent: syncMayWrite(ProviderSyncKind.EVENTS) },
      select: {
        sportEventId: true,
        sportLeagueSeasonCompetitionSlotId: true,
        games: {
          // The Games `DATED_GAME_WHERE` counts, read through `gameKickoffOf`: the two must agree.
          where: { movedToGameId: null },
          select: { gameNumber: true, scheduledDate: true, scheduledDatePrecision: true, match: { select: { scheduledDate: true, scheduledDatePrecision: true } } },
        },
      },
      orderBy: { id: 'asc' },
    });
    return rows.map(({ sportEventId, sportLeagueSeasonCompetitionSlotId, games }) => ({
      sportEventId,
      seasonSlotId: sportLeagueSeasonCompetitionSlotId,
      kickoffs: games.map((game) => gameKickoffWithPrecisionOf(game, game.match)),
    }));
  }

  async findSlotIdsOfEvents(sportEventIds: readonly string[]): Promise<ReadonlyMap<string, readonly string[]>> {
    const byEvent = new Map<string, string[]>();
    if (sportEventIds.length === 0) return byEvent;
    const rows = await this.prisma.sportEventSlot.findMany({ where: { sportEventId: { in: [...new Set(sportEventIds)] } }, select: { sportEventId: true, sportLeagueSeasonCompetitionSlotId: true }, orderBy: { id: 'asc' } });
    for (const { sportEventId, sportLeagueSeasonCompetitionSlotId } of rows) byEvent.set(sportEventId, [...(byEvent.get(sportEventId) ?? []), sportLeagueSeasonCompetitionSlotId]);
    return byEvent;
  }

  private async lockGamesWhere(where: Prisma.SportEventSlotWhereInput): Promise<EventSlotLockGames[]> {
    return (await this.prisma.sportEventSlot.findMany({ where, select: LOCK_GAMES_SELECT, orderBy: { id: 'asc' } })).map(toLockGames);
  }

  private async lockGamesOfOne(where: Prisma.SportEventSlotWhereInput): Promise<EventSlotLockGames | null> {
    const slot = await this.prisma.sportEventSlot.findFirst({ where, select: LOCK_GAMES_SELECT });
    return slot === null ? null : toLockGames(slot);
  }
}

export class PrismaSlotPlayWriter implements SlotPlayWriter {
  constructor(private readonly prisma: ClientFor<'events'>) {}

  async takeSlots(slots: readonly EventSlotTake[]): Promise<void> {
    if (slots.length === 0) return;
    // A new event slot gives its event Season seats, so the request's remembered seat seeds go.
    await forgettingReads(ReadMemoKey.sportEventSeatSeeds, () => this.prisma.sportEventSlot.createMany({
      data: slots.map(({ sportEventId, sportLeagueSeasonId, seasonSlotId }) => ({ sportEventId, sportLeagueSeasonId, sportLeagueSeasonCompetitionSlotId: seasonSlotId })),
      // A slot that already has an event keeps it: the unique key on the Season slot skips it.
      skipDuplicates: true,
    }));
  }

  async startPlayNow({ sportEventId, seasonSlotId }: EventSlotKey, startsNow: Date): Promise<void> {
    const earliest = { where: { scheduledDate: { not: null } }, select: { scheduledDate: true }, orderBy: { scheduledDate: 'asc' }, take: 1 } as const;
    // The slot with its first Game and each round's first match, in one read.
    const slot = await this.prisma.sportEventSlot.findFirst({
      relationLoadStrategy: 'join',
      where: { sportEventId, sportLeagueSeasonCompetitionSlotId: seasonSlotId, ...COVERS_TEST_SLOT },
      select: { id: true, games: earliest, rounds: { select: { matches: earliest } } },
    });
    if (slot === null) return;
    const matchesOfSlot = { sportEventId, sportEventRound: { sportEventId, sportEventSlotId: slot.id } } satisfies Prisma.SportEventRoundMatchWhereInput;
    const gamesOfSlot = { sportEventId, sportEventSlotId: slot.id } satisfies Prisma.SportEventRoundMatchGameWhereInput;
    const first = [...slot.games, ...slot.rounds.flatMap((round) => round.matches)].map((played) => played.scheduledDate).reduce(earlierOf, null);
    // A first game already kicked off leaves the kickoffs as they are.
    if (first === null || first <= startsNow) return;
    const kickoff = { scheduledDate: startsNow, scheduledDatePrecision: PrismaStartPrecision.DATE_TIME };
    await updateMatchesWhere(this.prisma, { ...matchesOfSlot, scheduledDate: first }, kickoff);
    await updateGamesWhere(this.prisma, { ...gamesOfSlot, scheduledDate: first }, kickoff);
  }

  async setPlayInAdvances(advances: readonly PlayInMatchAdvances[]): Promise<void> {
    if (advances.length === 0) return;
    // A match's advance side is unique, so every re-applied match is cleared before any is set.
    await updateMatchesWhere(this.prisma, { id: { in: advances.map((each) => each.sportEventRoundMatchId) } }, { advancesToMatchId: null, advancesToSideNumber: null, loserAdvancesToMatchId: null, loserAdvancesToSideNumber: null });
    for (const { sportEventRoundMatchId, ...columns } of advances) {
      // One update per play-in match a link correction re-applies, four at most
      await updateMatchesWhere(this.prisma, { id: sportEventRoundMatchId }, columns);
    }
  }

  async writeGameLocks({ games, now }: GameLockWrites): Promise<void> {
    // Games kicking off at one time move to the same lock, and are written together.
    for (const { ids, lock } of sameLockGroups(games, (game) => game.gameId)) {
      await updateGamesWhere(this.prisma, { id: { in: ids }, ...notLockedWhere(now) }, lock);
    }
  }
}

/** The earlier of the two moments; the other where one is null, null where both are. */
function earlierOf(a: Date | null, b: Date | null): Date | null {
  if (a === null || b === null) return a ?? b;
  return a < b ? a : b;
}
