import type { Prisma } from '@prisma/client';
import type {
  BackgroundJobRepository,
  ContestEntryRoundMatchPredictionRepository,
  GamePickChangeWrite,
  GamePickChangeWritten,
  GamePickLock,
  GamePickVoid,
  LockedGamePicks,
  MissedGamePick,
  SettledPicksWrite,
  VoidedGamePick,
} from '@poolmaster/shared/db';
import {
  type BackgroundJobRequest,
  type ContestType,
  type ContestEntryRoundMatchPrediction,
  PickOutcome,
  type SettledPick,
} from '@poolmaster/shared/domain';
import { toEntrySlotStatus } from './prisma-contest-entry-repository';
import { moveEntrySlotStatusOf, writeEntrySlotTiebreaker } from './contest-entry-slot-status';
import type { ClientFor } from '../composition/model-owners';

type PredictionRow = Prisma.ContestEntryRoundMatchPredictionGetPayload<object>;

/** The entry's row for one event, as a change reads and writes it. */
const WEEK_SLOT = { contestSeasonSlotId: true, status: true, submittedAt: true, tiebreakerValue: true } as const;
/** Game order: round first, then the match's number within its round (#2161). */
const IN_GAME_ORDER = [
  { sportEventRoundMatch: { sportEventRound: { roundNumber: 'asc' } } },
  { sportEventRoundMatch: { matchNumber: 'asc' } },
] satisfies Prisma.ContestEntryRoundMatchPredictionOrderByWithRelationInput[];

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

/** The matches played in the given Season slots. */
function inSeasonSlots(sportLeagueSeasonCompetitionSlotId: { in: string[] }): Prisma.SportEventRoundMatchWhereInput {
  return { sportEventRound: { eventSlot: { sportLeagueSeasonCompetitionSlotId } } };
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
  prisma: ClientFor<'contests'>,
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
  constructor(private readonly prisma: ClientFor<'contests'>, private readonly jobQueue: Pick<BackgroundJobRepository, 'enqueueAll'>) {}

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

  async findPicksInEvents(contestEntryIds: readonly string[], sportEventIds: readonly string[]): Promise<ContestEntryRoundMatchPrediction[]> {
    if (contestEntryIds.length === 0 || sportEventIds.length === 0) {
      return [];
    }
    const rows = await this.prisma.contestEntryRoundMatchPrediction.findMany({
      where: { contestEntryId: { in: [...contestEntryIds] }, sportEventRoundMatch: { sportEventId: { in: [...sportEventIds] } } },
      orderBy: [{ contestEntryId: 'asc' }, ...IN_GAME_ORDER],
    });
    return rows.map(toPrediction);
  }

  async findPicksInSeasonSlots(contestEntryIds: readonly string[], seasonSlotIds: readonly string[]): Promise<ContestEntryRoundMatchPrediction[]> {
    if (contestEntryIds.length === 0 || seasonSlotIds.length === 0) return [];
    const rows = await this.prisma.contestEntryRoundMatchPrediction.findMany({
      where: { contestEntryId: { in: [...contestEntryIds] }, sportEventRoundMatch: inSeasonSlots({ in: [...new Set(seasonSlotIds)] }) },
      orderBy: [{ contestEntryId: 'asc' }, ...IN_GAME_ORDER],
    });
    return rows.map(toPrediction);
  }

  async findSettledWrong(contestIds: readonly string[]): Promise<MissedGamePick[]> {
    if (contestIds.length === 0) return [];
    const rows = await this.prisma.contestEntryRoundMatchPrediction.findMany({
      where: { settledResult: PickOutcome.BUSTED, contestEntry: { contestId: { in: [...new Set(contestIds)] } } },
      select: { contestEntryId: true, sportEventRoundMatchId: true, sportEventParticipantId: true, contestEntry: { select: { contestId: true } } },
      orderBy: [{ contestEntryId: 'asc' }, ...IN_GAME_ORDER],
    });
    return rows.map(({ contestEntry, ...pick }) => ({ contestId: contestEntry.contestId, ...pick }));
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
      if (voided.length > 0) await this.jobQueue.enqueueAll(jobsFor([...new Set(voided.map((pick) => pick.contestId))]));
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

  async lockForChange({ contestEntryId, sportEventIds, contestSeasonSlotId, at }: GamePickLock): Promise<LockedGamePicks> {
    // Touching the entry takes its row lock, and its slots and picks are read under it.
    const { contestId, slots, predictions } = await this.prisma.contestEntry.update({
      where: { id: contestEntryId },
      data: { updatedAt: at },
      select: {
        contestId: true,
        slots: { ...(contestSeasonSlotId !== null && { where: { contestSeasonSlotId } }), select: WEEK_SLOT },
        predictions: { where: { sportEventRoundMatch: { sportEventId: { in: [...new Set(sportEventIds)] } } }, orderBy: IN_GAME_ORDER },
      },
    });
    return { contestId, slots: slots.map(toEntrySlotStatus), predictions: predictions.map(toPrediction) };
  }

  async writeChange({ contestEntryId, contestId, contestSeasonSlotId, slot: slotBefore, removedMatchIds, picks, slotStatus, tiebreakerValue, jobs, at }: GamePickChangeWrite): Promise<GamePickChangeWritten> {
    return this.prisma.$transaction(async (tx) => {
      if (removedMatchIds.length > 0) {
        await tx.contestEntryRoundMatchPrediction.deleteMany({ where: { contestEntryId, sportEventRoundMatchId: { in: [...removedMatchIds] } } });
      }
      const created = picks.length > 0
        ? await tx.contestEntryRoundMatchPrediction.createManyAndReturn({ data: picks.map((pick) => ({ ...pick, contestEntryId, pickedAt: at })) })
        : [];
      // The tiebreaker rides on the entry's row for the slot (#717, #2016).
      let slot = tiebreakerValue === undefined
        ? slotBefore
        : toEntrySlotStatus(await writeEntrySlotTiebreaker(tx, { contestEntryId, contestId, contestSeasonSlotId }, tiebreakerValue, WEEK_SLOT));
      if (slotStatus !== null) {
        // The status moves through its one writer (#3160). The move was chosen from the status read
        // under the entry's lock, so a move that changes nothing is a fault in the choice.
        const moved = await moveEntrySlotStatusOf(tx, { contestEntryId, contestId, contestSeasonSlotId }, slotStatus, at);
        if (moved === null) throw new Error(`Entry ${contestEntryId} is not in a status its move to ${slotStatus.to} starts from.`);
        slot = { ...slot, contestSeasonSlotId, status: moved.status, submittedAt: moved.submittedAt ?? undefined };
      }
      await this.jobQueue.enqueueAll(jobs);
      return { created: created.map(toPrediction), slot };
    });
  }
}
