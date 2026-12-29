/**
 * Prisma adapters for SlotPlayReader and SlotPlayWriter (#3994): what an event has played in the
 * Season slots it covers, and a test slot's play started now.
 */

import { PrismaStartPrecision, type Prisma } from '@prisma/client';
import type { DatedSlot, EventOnSlot, EventSlotKey, EventSlotPlay, EventSlotRound, FinalSlotPlay, PairedMatch, PlayInMatchAdvances, SlotPlay, SlotPlayReader, SlotPlayWriter } from '@poolmaster/shared/db';
import { SportEventStatus } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import { updateGamesWhere, updateMatchesWhere } from './match-status';

/** A slot's play: its rounds' Match statuses (#2371), read with it. */
const SLOT_PLAY_SELECT = {
  feedFinalAt: true,
  rounds: { select: { matches: { select: { status: true } } } },
} as const satisfies Prisma.SportEventSlotSelect;

function toSlotPlay(slot: Prisma.SportEventSlotGetPayload<{ select: typeof SLOT_PLAY_SELECT }>): SlotPlay {
  return { matchStatuses: slot.rounds.flatMap((round) => round.matches.map((match) => match.status)), feedFinal: slot.feedFinalAt !== null };
}

/**
 * A Game that dates its slot (#2689): not moved to another Game, with a kickoff (Game 1's is its
 * match's, `gameKickoffOf`). The events sync reads it (`findSlotsDatedByGames`) to leave
 * such a slot alone; `findEventSlotKickoffs` reads the same Games through `gameKickoffOf` to date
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
    const slot = await this.prisma.sportEventSlot.findFirst({ relationLoadStrategy: 'join', where: { seasonSlot: { id: seasonSlotId } }, select: { sportEvent: { select: { id: true, status: true } } } });
    return slot === null ? null : { id: slot.sportEvent.id, isDraft: slot.sportEvent.status === SportEventStatus.DRAFT };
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
      where: { seasonSlot: { id: { in: [...new Set(seasonSlotIds)] } } },
      select: { sportEventId: true, sportLeagueSeasonCompetitionSlotId: true, games: { where: DATED_GAME_WHERE, select: { id: true }, take: 1 } },
    });
    return new Map(slots.map((slot) => [slot.sportLeagueSeasonCompetitionSlotId, { sportEventId: slot.sportEventId, datedByGames: slot.games.length > 0 }] as const));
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
}

export class PrismaSlotPlayWriter implements SlotPlayWriter {
  constructor(private readonly prisma: ClientFor<'events'>) {}

  async startPlayNow({ sportEventId, seasonSlotId }: EventSlotKey, startsNow: Date): Promise<void> {
    const slot = await this.prisma.sportEventSlot.findFirst({ where: { sportEventId, sportLeagueSeasonCompetitionSlotId: seasonSlotId, seasonSlot: { isTestData: true } }, select: { id: true } });
    if (slot === null) return;
    const matchesOfSlot = { sportEventId, sportEventRound: { sportEventId, sportEventSlotId: slot.id } } satisfies Prisma.SportEventRoundMatchWhereInput;
    const gamesOfSlot = { sportEventId, sportEventSlotId: slot.id } satisfies Prisma.SportEventRoundMatchGameWhereInput;
    const { _min: earliestMatch } = await this.prisma.sportEventRoundMatch.aggregate({ where: matchesOfSlot, _min: { scheduledDate: true } });
    const { _min: earliestGame } = await this.prisma.sportEventRoundMatchGame.aggregate({ where: gamesOfSlot, _min: { scheduledDate: true } });
    const first = earlierOf(earliestMatch.scheduledDate, earliestGame.scheduledDate);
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
}

/** The earlier of the two moments; the other where one is null, null where both are. */
function earlierOf(a: Date | null, b: Date | null): Date | null {
  if (a === null || b === null) return a ?? b;
  return a < b ? a : b;
}
