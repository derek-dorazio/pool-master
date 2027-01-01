import { randomUUID } from 'node:crypto';
import { FEED_SOURCE, FED_FACTS } from './fed-facts';
import type { PrismaClient } from '@prisma/client';
import type { MatchResultInput, MatchResultService } from '../../packages/core-api/src/modules/scoring-families/head-to-head/match-result-service';
import { NO_JOBS_FOR_WRITE } from '../../packages/core-api/src/modules/background-jobs';
import { createMatchResultService } from '../../packages/core-api/src/modules/events/wiring';
import { adaptersOver, appClientOver, seedUnit } from './adapters-over';
import type { MatchResultWrite, SportEventRoundMatchRepository } from '@poolmaster/shared/db';
import { HomeAway, MatchEnding, MatchSideOutcome, MatchStatus, PeriodKind, gameNumbered, type ProviderCode } from '@poolmaster/shared/domain';
import { mapGameAtProvider } from './game-provider-mappings';
import { refreshEventLockRows } from './lock-rows';
import { timedPrecisionOf } from './timed-starts';
import type { FedFactsWrite, MatchPlace, SportEventRoundMatchResults } from '@poolmaster/shared/domain';
import { recordingDerivations } from './event-derivations';
import { calledVia } from './in-memory-background-jobs';
import { unitOfWork } from '../../packages/core-api/src/core/unit-of-work';
import { feedWrite } from './feed-bracket-load';
import { JOB_UNIT_OF_WORK } from './system-config';

// Matches written straight to the database (#2046), for seeds below the repositories: each with
// its two sides and its Game 1, and a decided one with its outcomes and Game 1's side scores.

/** A decided single-game match: the side number that won (null for a draw) and each side's score, side 1's first. */
export interface MatchRowResult {
  winnerSideNumber: number | null;
  scores: readonly [number, number];
  completedAt?: Date;
}

export interface MatchRowCreate {
  sportEventId: string;
  sportEventRoundId: string;
  /** The slot the round is played in, which its Game 1 takes. */
  sportEventSlotId: string;
  matchNumber: number;
  /** Side 1's team then side 2's; the sync puts the away team on side 1 and the home team on side 2. */
  teams: readonly [string | null, string | null];
  isNeutralSite: boolean;
  scheduledDate?: Date | null;
  result?: MatchRowResult;
  /** A match under way without a result: IN_PROGRESS, its Game 1 too, scored from its periods. */
  inProgress?: boolean;
  /** Game 1's periods of play in order, each side 1's then side 2's own points. */
  periods?: readonly (readonly [number, number])[];
  /** Created on Game 1 with it: a provider's id for the game. */
  /** The Game's id at a provider, under its league's mapping of the provider (#2678). */
  providerMapping?: { providerCode: ProviderCode; externalId: string };
  /**
   * `'queued'` leaves the lock-time job queued rather than run, so the Game and its slot hold no
   * lock yet: for a test of that job's first run. Left out, the job runs and they lock.
   */
  locks?: 'queued';
  /** The later match and side its winner goes to, written with the match as a bracket load writes it. */
  advancesTo?: { matchId: string; sideNumber: number };
}

/** A match row with its two sides, by side number, as a raw seed reads it. */
export interface MatchRowWithSides {
  id: string;
  sides: readonly { sideNumber: number; sportEventParticipantId: string | null }[];
}

/** The team on one side of a match row read with its sides; null while the side is empty. */
export function rowSideTeam(match: Pick<MatchRowWithSides, 'sides'>, sideNumber: number): string | null {
  return match.sides.find((side) => side.sideNumber === sideNumber)?.sportEventParticipantId ?? null;
}

/** The id of one side of a match row read with its sides. */
export function rowSideId(match: { sides: readonly { id: string; sideNumber: number }[] }, sideNumber: number): string {
  const side = match.sides.find((each) => each.sideNumber === sideNumber);
  if (!side) throw new Error(`The match has no side ${String(sideNumber)}`);
  return side.id;
}

/**
 * One match with its two sides and its Game 1, written as a feed's game is (`addMatches`), then
 * its play as the system records it: an in-progress game's status as the feed sends it
 * (`applyStatuses`) and its periods, and a result through the head-to-head result writer
 * (`MatchResultService.recordResults`, through `recordFinal`), which works out its status, its sides' outcomes and the
 * standings. A result needs a released event and both teams.
 */
export async function createMatchRow(prisma: PrismaClient, input: MatchRowCreate) {
  const { sportEventId, sportEventRoundId, matchNumber, teams, isNeutralSite, scheduledDate = null, result, inProgress = false, periods = [], providerMapping, locks, advancesTo } = input;
  const homeAwayOf = (sideNumber: number) => {
    if (isNeutralSite) return HomeAway.NONE;
    return sideNumber === 1 ? HomeAway.AWAY : HomeAway.HOME;
  };
  const { roundNumber } = await prisma.sportEventRound.findUniqueOrThrow({ where: { id: sportEventRoundId }, select: { roundNumber: true } });
  const matches = adaptersOver(prisma).sportEventRoundMatches;
  const id = randomUUID();
  await seedUnit(prisma, async () => matches.addMatches(sportEventId, feedWrite([{
    id,
    roundNumber,
    matchNumber,
    sides: [
      { sideNumber: 1, sportEventParticipantId: teams[0], homeAway: homeAwayOf(1) },
      { sideNumber: 2, sportEventParticipantId: teams[1], homeAway: homeAwayOf(2) },
    ],
    isNeutralSite,
    scheduledDate,
    scheduledDatePrecision: timedPrecisionOf(scheduledDate),
    advancesToMatchId: advancesTo?.matchId ?? null,
    advancesToSideNumber: advancesTo?.sideNumber ?? null,
    loserAdvancesToMatchId: null,
    loserAdvancesToSideNumber: null,
    seedGroupId: null, gameOneLock: null,
  }])));
  const game = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: id, gameNumber: 1 } });
  if (providerMapping) await mapGameAtProvider(prisma, game, providerMapping.externalId, providerMapping.providerCode);
  // The Game and its slot lock from its kickoff, as the lock-time job a Game write queues locks them (#3078).
  if (locks !== 'queued') await refreshEventLockRows(prisma, [sportEventId]);
  if (inProgress && !result) {
    await seedUnit(prisma, async () => matches.applyStatuses([{ id, status: MatchStatus.IN_PROGRESS }]));
    await prisma.sportEventRoundMatchGame.update({ where: { id: game.id }, data: { status: MatchStatus.IN_PROGRESS } });
  }
  if (periods.length > 0) {
    await seedUnit(prisma, async () => matches.saveGamePeriodScores({ source: FEED_SOURCE,
      sportEventRoundMatchId: id,
      gameId: game.id,
      sides: [1, 2].map((sideNumber) => ({
        sideNumber,
        periodScores: periods.map((period, index) => ({ kind: PeriodKind.REGULAR, periodNumber: index + 1, score: period[sideNumber - 1] ?? 0 })),
      })),
    }));
    if (!result) {
      // A game under way is scored from its periods, as the feed's running score is.
      for (const sideNumber of [1, 2]) {
        await prisma.sportEventRoundMatchGameSideResult.updateMany({
          where: { sportEventRoundMatchGameId: game.id, side: { sideNumber } },
          data: { score: periods.reduce((total, period) => total + (period[sideNumber - 1] ?? 0), 0) },
        });
      }
    }
  }
  if (result) {
    await recordFinal(testMatchResults(prisma, result.completedAt), sportEventId, { roundNumber, matchNumber }, {
      winnerSideNumber: result.winnerSideNumber,
      sides: result.scores.map((score, index) => ({ sideNumber: index + 1, score })),
    }, FED_FACTS);
  }
  return readMatchRow(prisma, id);
}

/** A match row with its sides as they stand now, side 1 first. */
export async function readMatchRow(prisma: PrismaClient, id: string) {
  const match = await prisma.sportEventRoundMatch.findUniqueOrThrow({ where: { id }, include: { sides: { orderBy: { sideNumber: 'asc' } } } });
  const { sides, ...row } = match;
  return { ...row, sides };
}

/**
 * The head-to-head result writer as the app wires it, over test ports: nothing follows a result
 * here (no follow-up job is written with it and no derived fact, #3111; a test of those wires its
 * own), and a result on a settled slot raises no finding. `now` is when a result is recorded.
 */
/**
 * One feed final written through the batch (`recordResults` of one, #3800), its refusal thrown as
 * the admin's single entry throws it: the bracket as the write left it.
 */
export async function recordFinal(results: Pick<MatchResultService, 'recordResults'>, sportEventId: string, place: MatchPlace, input: MatchResultInput, facts: FedFactsWrite): Promise<SportEventRoundMatchResults[]> {
  const { bracket, recorded: [only] } = await results.recordResults(sportEventId, [{ place, resultOn: () => ({ input, facts }) }]);
  if (only.outcome === 'REFUSED') throw only.refusal;
  return bracket;
}

export function testMatchResults(prisma: PrismaClient, now?: Date): MatchResultService {
  const ignored = { collect: async () => NO_JOBS_FOR_WRITE, collectAll: async () => NO_JOBS_FOR_WRITE, collectResults: async () => NO_JOBS_FOR_WRITE };
  // Each write in a unit of work of its own, as its route or job runs it: it takes the event's lock first (#3113).
  return calledVia(createMatchResultService(adaptersOver(prisma), ignored, { raise: async () => undefined }, recordingDerivations(), () => now ?? new Date()), {
    recordResults: inUnit, enterGameStatus: inUnit, writeGameStatus: inUnit, saveSideLine: inUnit, saveSideFinal: inUnit, saveSidePeriodScores: inUnit,
  });
  function inUnit<T>(work: () => Promise<T>): Promise<T> {
    return unitOfWork(appClientOver(prisma), work, JOB_UNIT_OF_WORK);
  }
}

/** Where the match of `id` sits in its event, for the result writer, which finds a match by its place. */
async function matchPlaceOf(prisma: PrismaClient, id: string) {
  const match = await prisma.sportEventRoundMatch.findUniqueOrThrow({ where: { id }, select: { sportEventId: true, matchNumber: true, sportEventRound: { select: { roundNumber: true } } } });
  return { sportEventId: match.sportEventId, place: { roundNumber: match.sportEventRound.roundNumber, matchNumber: match.matchNumber } };
}

/** Decides the match of `id` through the result writer, `winnerSideNumber` winning 1-0. */
export async function decideMatch(prisma: PrismaClient, id: string, winnerSideNumber: 1 | 2): Promise<void> {
  const { sportEventId, place } = await matchPlaceOf(prisma, id);
  await recordFinal(testMatchResults(prisma), sportEventId, place, { winnerSideNumber, sides: [{ sideNumber: winnerSideNumber, score: 1 }, { sideNumber: winnerSideNumber === 1 ? 2 : 1, score: 0 }] }, FED_FACTS);
}

/** Decides each match of `ids` through the result writer, side 1 winning 1-0. */
export async function decideMatches(prisma: PrismaClient, ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    const { sportEventId, place } = await matchPlaceOf(prisma, id);
    await recordFinal(testMatchResults(prisma), sportEventId, place, { winnerSideNumber: 1, sides: [{ sideNumber: 1, score: 1 }, { sideNumber: 2, score: 0 }] }, FED_FACTS);
  }
}

/** Calls off each single-game match of `ids` through the Game status writer, as a root admin's cancellation does. */
export async function cancelMatches(prisma: PrismaClient, ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    const gameOne = await prisma.sportEventRoundMatchGame.findUniqueOrThrow({ where: { sportEventRoundMatchId_gameNumber: { sportEventRoundMatchId: id, gameNumber: 1 } }, select: { id: true, match: { select: { sportEventId: true } } } });
    await testMatchResults(prisma).writeGameStatus(gameOne.match.sportEventId, gameOne.id, MatchStatus.CANCELLED);
  }
}

/** A single-game match's COMPLETED result as the result writer writes it: each side's outcome (both TIED in a draw) and Game 1's side scores. */
export function singleGameResult(match: Pick<SportEventRoundMatchResults, 'id' | 'games'>, { winnerSideNumber, scores, completedAt = new Date() }: MatchRowResult): MatchResultWrite {
  const gameOne = gameNumbered(match, 1);
  if (!gameOne) throw new Error(`Match ${match.id} has no Game 1`);
  return {
    id: match.id,
    status: MatchStatus.COMPLETED,
    ending: MatchEnding.PLAYED,
    completedAt,
    outcomes: [1, 2].map((sideNumber) => ({
      sideNumber,
      outcome: winnerSideNumber === null ? MatchSideOutcome.TIED : sideNumber === winnerSideNumber ? MatchSideOutcome.WON : MatchSideOutcome.LOST,
    })),
    gameOne: { gameId: gameOne.id, scores: scores.map((score, index) => ({ sideNumber: index + 1, score, shootoutScore: null })), enterableFacts: FED_FACTS },
  };
}

/**
 * One head-to-head match as its event's read answers it, found by id: the repository reads matches
 * by event, never one by id, so a test that holds a match id reads its event's matches.
 */
export async function readMatchById(prisma: PrismaClient, matches: Pick<SportEventRoundMatchRepository, 'findResultsBySportEvent'>, id: string): Promise<SportEventRoundMatchResults | null> {
  const row = await prisma.sportEventRoundMatch.findUnique({ where: { id }, select: { sportEventId: true } });
  if (row === null) return null;
  return (await matches.findResultsBySportEvent(row.sportEventId)).find((match) => match.id === id) ?? null;
}

/** Several events' matches with their results, by event id then in the read's order. No repository read answers several events' scores, so each event is asked for its own. */
export async function resultsOfEvents(matches: Pick<SportEventRoundMatchRepository, 'findResultsBySportEvent'>, sportEventIds: readonly string[]): Promise<SportEventRoundMatchResults[]> {
  return (await Promise.all([...sportEventIds].sort().map((sportEventId) => matches.findResultsBySportEvent(sportEventId)))).flat();
}
