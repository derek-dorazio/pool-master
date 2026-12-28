import { insertBackgroundJobs } from './prisma-background-job-repository';
import type { Prisma } from '@prisma/client';
import type {
  ContestEntryRoundMatchPredictionRepository,
  ContestEntryRoundMatchPredictionSave,
  ContestEntryRoundMatchPredictionSaveResult,
  ContestEntrySeasonPrediction,
  GamePickVoid,
  LockedPredictionSeason,
  LockedPredictionWeek,
  MissedPick,
  SettledPicksWrite,
  VoidedGamePick,
} from '@poolmaster/shared/db';
import {
  type BackgroundJobRequest,
  compareMatchPlaces,
  type ContestType,
  type ContestEntryRoundMatchPrediction,
  type MatchPlace,
  PickOutcome,
  type SettledPick,
} from '@poolmaster/shared/domain';
import { toEntrySlotStatus } from './prisma-contest-entry-repository';
import { moveEntrySlotStatusOf, writeEntrySlotTiebreaker } from './contest-entry-slot-status';
import type { RepositoryClient } from '../core/repository-client';

type PredictionRow = Awaited<ReturnType<RepositoryClient['contestEntryRoundMatchPrediction']['findMany']>>[number];

/** The entry's row for one event, as a change reads and writes it. */
const WEEK_SLOT = { contestSeasonSlotId: true, status: true, submittedAt: true, tiebreakerValue: true } as const;
/** A pick with its game's round and number, so a week's picks can be put in game order without another read. */
const WITH_MATCH_PLACE = { sportEventRoundMatch: { select: { matchNumber: true, sportEventRound: { select: { roundNumber: true } } } } } as const;
/** Game order: round first, then the match's number within its round (#2161). */
const IN_GAME_ORDER = [
  { sportEventRoundMatch: { sportEventRound: { roundNumber: 'asc' } } },
  { sportEventRoundMatch: { matchNumber: 'asc' } },
] satisfies Prisma.ContestEntryRoundMatchPredictionOrderByWithRelationInput[];

type WithMatchPlace = PredictionRow & { sportEventRoundMatch: { matchNumber: number; sportEventRound: { roundNumber: number } } };

function placeOf(row: WithMatchPlace): MatchPlace {
  return { roundNumber: row.sportEventRoundMatch.sportEventRound.roundNumber, matchNumber: row.sportEventRoundMatch.matchNumber };
}

function inGameOrder(rows: readonly WithMatchPlace[]): ContestEntryRoundMatchPrediction[] {
  return [...rows]
    .sort((left, right) => compareMatchPlaces(placeOf(left), placeOf(right)))
    .map(toPrediction);
}

function toPrediction(row: PredictionRow): ContestEntryRoundMatchPrediction {
  return {
    id: row.id,
    contestEntryId: row.contestEntryId,
    sportEventRoundMatchId: row.sportEventRoundMatchId,
    sportEventParticipantId: row.sportEventParticipantId,
    fedSeasonSeatId: row.fedSeasonSeatId,
    confidence: row.confidence,
    pickedAt: row.pickedAt,
    // The database keeps the two set together.
    void: row.voidedAt === null || row.voidReason === null ? null : { at: row.voidedAt, reason: row.voidReason },
    // The database keeps the result and its team set together.
    settled: row.settledResult === null || row.settledSportEventParticipantId === null
      ? null
      : { result: row.settledResult, points: row.settledPoints, sportEventParticipantId: row.settledSportEventParticipantId },
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The Season slot a match's round is played in: the week a pick on the match is of. */
const SEASON_SLOT_OF_ROUND = { eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } } } as const;
const SEASON_SLOT_OF_MATCH = { sportEventRound: { select: SEASON_SLOT_OF_ROUND } } as const;
/** A pick with its game's event and week and its team's participant. */
const WITH_SEASON_WEEK = {
  sportEventRoundMatch: { select: { sportEventId: true, ...SEASON_SLOT_OF_MATCH } },
  sportEventParticipant: { select: { participantId: true } },
} as const;

type MatchInSeasonSlot = { sportEventRound: { eventSlot: { sportLeagueSeasonCompetitionSlotId: string } } };

function seasonSlotOf(match: MatchInSeasonSlot): string {
  return match.sportEventRound.eventSlot.sportLeagueSeasonCompetitionSlotId;
}

/** The matches played in the given Season slots. */
function inSeasonSlots(sportLeagueSeasonCompetitionSlotId: { in: string[] }): Prisma.SportEventRoundMatchWhereInput {
  return { sportEventRound: { eventSlot: { sportLeagueSeasonCompetitionSlotId } } };
}

function toSeasonPrediction(row: PredictionRow & { sportEventRoundMatch: MatchInSeasonSlot & { sportEventId: string }; sportEventParticipant: { participantId: string } | null }): ContestEntrySeasonPrediction {
  return {
    ...toPrediction(row),
    sportEventId: row.sportEventRoundMatch.sportEventId,
    seasonSlotId: seasonSlotOf(row.sportEventRoundMatch),
    participantId: row.sportEventParticipant?.participantId ?? null,
  };
}

/**
 * Pick ids per settle statement (#3969): far under PostgreSQL's 32,767 bind variables, so the
 * statement count grows by one per batch and never per pick.
 */
const SETTLED_IDS_PER_STATEMENT = 10_000;

/** The ids in batches of at most `SETTLED_IDS_PER_STATEMENT`. */
function batchesOf(ids: readonly string[]): string[][] {
  const batches: string[][] = [];
  for (let start = 0; start < ids.length; start += SETTLED_IDS_PER_STATEMENT) batches.push(ids.slice(start, start + SETTLED_IDS_PER_STATEMENT));
  return batches;
}

/**
 * The one statement that saves a batch of picks' shared result, points and team (#3969). Its picks
 * are held to the settled games of the contest, so a stray id writes nothing.
 */
function settledGroupUpdate(
  prisma: RepositoryClient,
  settledGames: Prisma.ContestEntryRoundMatchPredictionWhereInput,
  { settled, predictionIds }: { settled: SettledPick; predictionIds: readonly string[] },
) {
  return prisma.contestEntryRoundMatchPrediction.updateMany({
    where: { ...settledGames, id: { in: [...predictionIds] } },
    data: { settledResult: settled.result, settledPoints: settled.points, settledSportEventParticipantId: settled.sportEventParticipantId },
  });
}

/** A prediction contest entry's game picks (#716). */
export class PrismaContestEntryRoundMatchPredictionRepository implements ContestEntryRoundMatchPredictionRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async findByEntryAndEvent(contestEntryId: string, sportEventId: string): Promise<ContestEntryRoundMatchPrediction[]> {
    const rows = await this.prisma.contestEntryRoundMatchPrediction.findMany({
      where: { contestEntryId, sportEventRoundMatch: { sportEventId } },
      orderBy: IN_GAME_ORDER,
    });
    return rows.map(toPrediction);
  }

  async findByEntriesAndEvent(contestEntryIds: readonly string[], sportEventId: string): Promise<ContestEntryRoundMatchPrediction[]> {
    if (contestEntryIds.length === 0) {
      return [];
    }
    const rows = await this.prisma.contestEntryRoundMatchPrediction.findMany({
      where: { contestEntryId: { in: [...contestEntryIds] }, sportEventRoundMatch: { sportEventId } },
      orderBy: [{ contestEntryId: 'asc' }, ...IN_GAME_ORDER],
    });
    return rows.map(toPrediction);
  }

  async findByEntriesAndEvents(contestEntryIds: readonly string[], sportEventIds: readonly string[]): Promise<ContestEntrySeasonPrediction[]> {
    if (contestEntryIds.length === 0 || sportEventIds.length === 0) {
      return [];
    }
    const rows = await this.prisma.contestEntryRoundMatchPrediction.findMany({
      where: { contestEntryId: { in: [...contestEntryIds] }, sportEventRoundMatch: { sportEventId: { in: [...sportEventIds] } } },
      include: WITH_SEASON_WEEK,
      orderBy: [{ contestEntryId: 'asc' }, ...IN_GAME_ORDER],
    });
    return rows.map(toSeasonPrediction);
  }

  async findInSeasonSlots(contestEntryIds: readonly string[], seasonSlotIds: readonly string[]): Promise<ContestEntrySeasonPrediction[]> {
    if (contestEntryIds.length === 0 || seasonSlotIds.length === 0) return [];
    const rows = await this.prisma.contestEntryRoundMatchPrediction.findMany({
      where: { contestEntryId: { in: [...contestEntryIds] }, sportEventRoundMatch: inSeasonSlots({ in: [...new Set(seasonSlotIds)] }) },
      include: WITH_SEASON_WEEK,
      orderBy: [{ contestEntryId: 'asc' }, ...IN_GAME_ORDER],
    });
    return rows.map(toSeasonPrediction);
  }

  async findMissedInSettledSlots(contestIds: readonly string[]): Promise<MissedPick[]> {
    if (contestIds.length === 0) return [];
    const rows = await this.prisma.contestEntryRoundMatchPrediction.findMany({
      where: { settledResult: PickOutcome.BUSTED, contestEntry: { contestId: { in: [...new Set(contestIds)] } } },
      select: {
        contestEntryId: true,
        contestEntry: { select: { contestId: true } },
        sportEventParticipant: { select: { participantId: true } },
        sportEventRoundMatch: { select: SEASON_SLOT_OF_MATCH },
      },
      orderBy: [{ contestEntryId: 'asc' }, ...IN_GAME_ORDER],
    });
    // A pick of a play-in-fed seat names no team; only a bracket holds one, and no weekly board reads it.
    return rows.flatMap(({ contestEntryId, contestEntry, sportEventParticipant, sportEventRoundMatch }) => (sportEventParticipant === null ? [] : [{
      contestId: contestEntry.contestId,
      contestEntryId,
      seasonSlotId: seasonSlotOf(sportEventRoundMatch),
      participantId: sportEventParticipant.participantId,
    }]));
  }

  async hasAnyOnMatch(sportEventRoundMatchId: string): Promise<boolean> {
    const row = await this.prisma.contestEntryRoundMatchPrediction.findFirst({ where: { sportEventRoundMatchId }, select: { id: true } });
    return row !== null;
  }

  async saveSettled(write: SettledPicksWrite): Promise<void> {
    if (write.sportEventRoundMatchIds.length === 0) return;
    const settledGames = { contestEntry: { contestId: write.contestId }, sportEventRoundMatchId: { in: [...new Set(write.sportEventRoundMatchIds)] } };
    // One statement per distinct saved value over a batch of pick ids, never one per pick.
    const groups = new Map<string, { settled: SettledPick; predictionIds: string[] }>();
    for (const { predictionId, settled } of write.picks) {
      const key = `${settled.result}:${settled.points ?? ''}:${settled.sportEventParticipantId}`;
      const group = groups.get(key);
      if (group) group.predictionIds.push(predictionId);
      else groups.set(key, { settled, predictionIds: [predictionId] });
    }
    const batches = [...groups.values()].flatMap(({ settled, predictionIds }) => batchesOf(predictionIds).map((batch) => ({ settled, predictionIds: batch })));
    // Every saved value of the games is cleared first, by contest and games alone, and the named
    // picks are written again: a Re-settle replaces them whole, and no list of ids is bound twice.
    await this.prisma.$transaction([
      this.prisma.contestEntryRoundMatchPrediction.updateMany({
        where: settledGames,
        data: { settledResult: null, settledPoints: null, settledSportEventParticipantId: null },
      }),
      ...batches.map((batch) => settledGroupUpdate(this.prisma, settledGames, batch)),
    ]);
  }


  async findContestsToVoid(sportEventRoundMatchIds: readonly string[], contestTypes: readonly ContestType[]): Promise<string[]> {
    if (sportEventRoundMatchIds.length === 0) return [];
    const contests = await this.prisma.contest.findMany({
      where: {
        contestType: { in: [...contestTypes] },
        entries: { some: { predictions: { some: { sportEventRoundMatchId: { in: [...sportEventRoundMatchIds] }, voidedAt: null } } } },
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    return contests.map((contest) => contest.id);
  }

  async voidOnMatches(
    voids: readonly GamePickVoid[],
    contestIds: readonly string[],
    at: Date,
    jobsFor: (voidedContestIds: readonly string[]) => readonly BackgroundJobRequest[],
  ): Promise<VoidedGamePick[]> {
    return this.prisma.$transaction(async (tx) => {
      const voided: VoidedGamePick[] = [];
      // One update per reason, whatever the number of games.
      for (const reason of new Set(voids.map((each) => each.reason))) {
        // poolmaster-allow-query-in-loop: one update per void reason, two at most
        const rows = await tx.contestEntryRoundMatchPrediction.updateManyAndReturn({
          where: {
            sportEventRoundMatchId: { in: voids.filter((each) => each.reason === reason).map((each) => each.sportEventRoundMatchId) },
            voidedAt: null,
            contestEntry: { contestId: { in: [...contestIds] } },
          },
          data: { voidedAt: at, voidReason: reason },
          select: { contestEntryId: true, sportEventRoundMatchId: true, contestEntry: { select: { contestId: true } } },
        });
        voided.push(...rows.map((row) => ({ contestId: row.contestEntry.contestId, contestEntryId: row.contestEntryId, sportEventRoundMatchId: row.sportEventRoundMatchId })));
      }
      if (voided.length > 0) await insertBackgroundJobs(tx, jobsFor([...new Set(voided.map((pick) => pick.contestId))]));
      return voided;
    });
  }

  async findVoidedOnMatches(sportEventRoundMatchIds: readonly string[], contestId: string): Promise<VoidedGamePick[]> {
    if (sportEventRoundMatchIds.length === 0) return [];
    const rows = await this.prisma.contestEntryRoundMatchPrediction.findMany({
      where: {
        sportEventRoundMatchId: { in: [...sportEventRoundMatchIds] },
        voidedAt: { not: null },
        contestEntry: { contestId },
      },
      select: { contestEntryId: true, sportEventRoundMatchId: true },
      orderBy: [{ contestEntryId: 'asc' }, { sportEventRoundMatchId: 'asc' }],
    });
    return rows.map((row) => ({ contestId, ...row }));
  }

  async save({ contestEntryId, sportEventId, contestSeasonSlotId, seasonSportEventIds, at, decide }: ContestEntryRoundMatchPredictionSave): Promise<ContestEntryRoundMatchPredictionSaveResult> {
    return this.prisma.$transaction(async (tx) => {
      // Touching the entry first takes its row lock, and the week is read under it, so two
      // changes to one entry's picks run one after the other and each judges the week the other
      // left (#1268). Otherwise both could delete a game's pick before either inserts, hitting
      // the (entry, game) unique index (#1254), or a submit could pass picks a clear was removing.
      // A survivor week also reads the entry's other weeks under the lock (#1326): its slots and
      // its picks on the season's events, in the same read.
      const seasonEventIds = seasonSportEventIds === undefined ? null : [...new Set([sportEventId, ...seasonSportEventIds])];
      const locked = await tx.contestEntry.update({
        where: { id: contestEntryId },
        data: { updatedAt: at },
        select: {
          contestId: true,
          slots: { ...(seasonEventIds === null && { where: { contestSeasonSlotId } }), select: WEEK_SLOT },
          predictions: {
            where: { sportEventRoundMatch: { sportEventId: seasonEventIds === null ? sportEventId : { in: seasonEventIds } } },
            include: {
              sportEventRoundMatch: { select: { matchNumber: true, sportEventId: true, sportEventRound: { select: { roundNumber: true, ...SEASON_SLOT_OF_ROUND } } } },
              sportEventParticipant: WITH_SEASON_WEEK.sportEventParticipant,
            },
          },
        },
      });
      const weekRows = locked.predictions.filter((row) => row.sportEventRoundMatch.sportEventId === sportEventId);
      // At most one row for the slot: (entry, slot) is unique.
      const lockedSlot = locked.slots.find((row) => row.contestSeasonSlotId === contestSeasonSlotId);
      const season: LockedPredictionSeason | null = seasonEventIds === null ? null : {
        slots: locked.slots.map(toEntrySlotStatus),
        predictions: [...locked.predictions]
          .sort((left, right) => compareMatchPlaces(placeOf(left), placeOf(right)))
          .map(toSeasonPrediction),
      };
      const before: LockedPredictionWeek = {
        predictions: inGameOrder(weekRows),
        slot: lockedSlot === undefined ? null : toEntrySlotStatus(lockedSlot),
        season,
      };
      const change = decide(before);
      if (change === null) return { written: null, week: before };

      const { saves, clearedMatchIds, slotStatus, tiebreakerValue, jobs = [] } = change;
      // A saved pick replaces the game's earlier one: both go in one delete, and the saves in one
      // insert, so the write costs the same for one game as for a full slate (#1254).
      const replacedMatchIds = new Set([...clearedMatchIds, ...saves.map((save) => save.sportEventRoundMatchId)]);
      if (replacedMatchIds.size > 0) {
        await tx.contestEntryRoundMatchPrediction.deleteMany({
          where: { contestEntryId, sportEventRoundMatchId: { in: [...replacedMatchIds] } },
        });
      }
      // A pick names its match side by number (#2046): one read of the picked games' sides.
      const pickedSides = saves.length > 0
        ? await tx.sportEventRoundMatchSide.findMany({
          where: { sportEventRoundMatchId: { in: saves.map((save) => save.sportEventRoundMatchId) } },
          select: { id: true, sportEventRoundMatchId: true, sideNumber: true },
        })
        : [];
      const sideIdOf = (sportEventRoundMatchId: string, sideNumber: number): string => {
        const side = pickedSides.find((each) => each.sportEventRoundMatchId === sportEventRoundMatchId && each.sideNumber === sideNumber);
        if (side === undefined) throw new Error(`Match ${sportEventRoundMatchId} has no side ${String(sideNumber)}.`);
        return side.id;
      };
      const created = saves.length > 0
        ? await tx.contestEntryRoundMatchPrediction.createManyAndReturn({
          data: saves.map(({ sportEventRoundMatchId, sportEventParticipantId, fedSeasonSeatId, sideNumber, confidence }) => ({
            contestEntryId, sportEventRoundMatchId, sportEventParticipantId, fedSeasonSeatId, sportEventRoundMatchSideId: sideIdOf(sportEventRoundMatchId, sideNumber), confidence, pickedAt: at,
          })),
          include: WITH_MATCH_PLACE,
        })
        : [];
      // The tiebreaker rides on the entry's row for the slot (#717, #2016).
      let slot = tiebreakerValue === undefined
        ? before.slot
        : toEntrySlotStatus(await writeEntrySlotTiebreaker(tx, { contestEntryId, contestId: locked.contestId, contestSeasonSlotId }, tiebreakerValue, WEEK_SLOT));
      if (slotStatus !== null) {
        // The status moves through its one writer (#3160). `decide` chose the move from the status
        // read under the entry's lock, so a move that changes nothing is a fault in `decide`.
        const moved = await moveEntrySlotStatusOf(tx, { contestEntryId, contestId: locked.contestId, contestSeasonSlotId }, slotStatus, at);
        if (moved === null) throw new Error(`Entry ${contestEntryId} is not in a status its move to ${slotStatus.to} starts from.`);
        slot = { ...slot, contestSeasonSlotId, status: moved.status, submittedAt: moved.submittedAt ?? undefined };
      }
      await insertBackgroundJobs(tx, jobs);
      return {
        written: change,
        week: {
          predictions: inGameOrder([
            ...weekRows.filter((row) => !replacedMatchIds.has(row.sportEventRoundMatchId)),
            ...created,
          ]),
          slot,
          // The season is the entry's other weeks, which this change does not write.
          season,
        },
      };
    });
  }
}
