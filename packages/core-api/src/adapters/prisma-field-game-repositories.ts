/**
 * Prisma adapter for the results of an event's FIELD Games (#622, #2008): a race, a golf round.
 * Each round holds one FIELD Match with every competitor in it as a side, and one Game; a
 * competitor's result in the round is its side result there. A write puts down the side results,
 * the Games' statuses and each competitor's core standing in one transaction, so a reader never
 * sees a result without the place it gives the competitor in the event.
 */

import type { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { CalledOffRound, FieldGameRepository, FieldGameWrite, FieldResultsApply, FieldSideResult, FieldStanding } from '@poolmaster/shared/db';
import { HomeAway, MatchStatus, DECIDED_MATCH_STATUSES, isMatchDecided, matchStatusMoveFrom, matchStatusMoveTo, atMostOne } from '@poolmaster/shared/domain';
import { createGames, createMatches, createMissingSideResults, updateSideResult, moveGamesWhere, moveGameStatus, moveMatchesWhere, moveMatchStatus } from './match-status';
import { insertBackgroundJobs } from './prisma-background-job-repository';
import { applyAdminOverrideSyncEffects } from './prisma-admin-override-repository';
import { rewriteStandings } from './prisma-standing-rewrite';
import { forgettingReads, memoizedRead, ReadMemoKey } from '../core/request-read-memo';
import { readFieldMatchIds } from './field-match-read';
import { FIELD_MATCH_WHERE } from './season-slot-select';
import type { RepositoryClient, RepositoryTransactionClient } from '../core/repository-client';

type Tx = RepositoryTransactionClient;

/** A round's FIELD Match as a write needs it: its Game 1 and the sides already in it. */
interface FieldMatch {
  id: string;
  roundNumber: number;
  gameId: string;
  sides: Array<{ id: string; sideNumber: number; sportEventParticipantId: string | null }>;
}

export class PrismaFieldGameRepository implements FieldGameRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  /** Remembered for the request (#2371): a round's upload reads them for its preview and again for its write. Every result write forgets them. */
  async findResults(sportEventId: string): Promise<FieldSideResult[]> {
    return memoizedRead(this.prisma, `${ReadMemoKey.sportEventFieldResults}${sportEventId}`, () => this.readResults(sportEventId));
  }

  async findResultsOfGames(gameIds: readonly string[]): Promise<FieldSideResult[]> {
    if (gameIds.length === 0) return [];
    return this.readResultsWhere({ sportEventRoundMatchGameId: { in: [...gameIds] } });
  }

  private async readResults(sportEventId: string): Promise<FieldSideResult[]> {
    const matchIds = await readFieldMatchIds(this.prisma, [sportEventId]);
    if (matchIds.length === 0) return [];
    return this.readResultsWhere({ sportEventRoundMatchId: { in: matchIds } });
  }

  private async readResultsWhere(where: Prisma.SportEventRoundMatchGameSideResultWhereInput): Promise<FieldSideResult[]> {
    const rows = await this.prisma.sportEventRoundMatchGameSideResult.findMany({
      where,
      include: {
        side: { select: { sportEventParticipantId: true, sideNumber: true } },
        game: { select: { status: true, completedAt: true, match: { select: { sportEventRound: { select: { roundNumber: true, eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } } } } } } } },
      },
    });
    return rows
      .flatMap((row) => {
        const entryId = row.side.sportEventParticipantId;
        return entryId ? [{
          sideResultId: row.id,
          gameId: row.sportEventRoundMatchGameId,
          sideNumber: row.side.sideNumber,
          sportEventParticipantId: entryId,
          score: row.score,
          scoreToPar: row.scoreToPar,
          periodsCompleted: row.periodsCompleted,
          position: row.position,
          startPosition: row.startPosition,
          status: row.status,
          roundNumber: row.game.match.sportEventRound.roundNumber,
          seasonSlotId: row.game.match.sportEventRound.eventSlot.sportLeagueSeasonCompetitionSlotId,
          gameStatus: row.game.status,
          gameCompletedAt: row.game.completedAt,
          updatedAt: row.updatedAt,
        }] : [];
      })
      .sort((left, right) => left.roundNumber - right.roundNumber || left.sportEventParticipantId.localeCompare(right.sportEventParticipantId));
  }

  async hasFeedFinal(sportEventId: string): Promise<boolean> {
    return (await this.prisma.sportEventSlot.findFirst({ where: { sportEventId, feedFinalAt: { not: null } }, select: { id: true } })) !== null;
  }

  async hasUndecidedRounds(sportEventId: string): Promise<boolean> {
    const decided = { some: { ...FIELD_MATCH_WHERE, status: { in: [...DECIDED_MATCH_STATUSES] } } };
    return (await this.prisma.sportEventRound.findFirst({ where: { sportEventId, NOT: { matches: decided } }, select: { id: true } })) !== null;
  }

  async findCalledOffRounds(sportEventIds: readonly string[]): Promise<CalledOffRound[]> {
    if (sportEventIds.length === 0) return [];
    return this.prisma.sportEventRound.findMany({
      where: { sportEventId: { in: [...new Set(sportEventIds)] }, matches: { some: { ...FIELD_MATCH_WHERE, status: MatchStatus.CANCELLED } } },
      select: { sportEventId: true, roundNumber: true },
      orderBy: [{ sportEventId: 'asc' }, { roundNumber: 'asc' }],
    });
  }

  async findStandings(sportEventId: string): Promise<FieldStanding[]> {
    const rows = await this.prisma.sportEventParticipantStanding.findMany({
      where: { sportEventParticipant: { sportEventId } },
      orderBy: { sportEventParticipantId: 'asc' },
    });
    return rows.map((row) => ({
      id: row.id,
      sportEventParticipantId: row.sportEventParticipantId,
      position: row.position,
      displayPosition: row.displayPosition,
      status: row.status,
      asOf: row.asOf,
      total: row.total,
      scoreToPar: row.scoreToPar,
    }));
  }

  /**
   * In a fixed number of statements however big the field (#1252), and two more for each round
   * written (its Match's and Game's statuses): the rounds' Matches and Games are found or
   * created, a competitor new to a round gets its next side number, and the named competitors'
   * side results are deleted and inserted again. A round's status is the feed's value, moved by
   * the one writer of Match and Game status (`match-status.ts`).
   */
  async applyResults(sportEventId: string, apply: FieldResultsApply): Promise<void> {
    // A round named twice keeps the later write, and in it a competitor named twice the later result.
    const games = [...new Map(apply.games.map((game) => [game.roundNumber, game])).values()].map((game) => ({
      ...game,
      sides: [...new Map(game.sides.map((side) => [side.sportEventParticipantId, side])).values()],
    }));
    await forgettingReads(ReadMemoKey.sportEventFieldResults, () => this.prisma.$transaction(async (tx) => {
      if (games.length > 0) {
        const rounds = await findOrCreateFieldMatches(tx, sportEventId, games);
        for (const { match, game } of rounds) {
          // One status update per round written, never per competitor.
          await moveMatchStatus(tx, [match.id], matchStatusMoveTo(game.status));
          await moveGameStatus(tx, [match.gameId], matchStatusMoveTo(game.status), game.completedAt);
        }
        await writeSideResults(tx, sportEventId, rounds, apply.writtenAt);
      }
      await rewriteStandings(tx, apply.standings.map(({ sportEventParticipantId, ...standing }) => ({ sportEventParticipantId, standing })));
      if (apply.cancelUnfinished) {
        // A round never played has no FIELD Match yet: it gets one, CANCELLED, with no side.
        const unplayed = await tx.sportEventRound.findMany({ where: { sportEventId, NOT: { matches: { some: FIELD_MATCH_WHERE } } }, select: { roundNumber: true } });
        if (unplayed.length > 0) await findOrCreateFieldMatches(tx, sportEventId, unplayed.map(({ roundNumber }) => ({ roundNumber, status: MatchStatus.CANCELLED, completedAt: null, sides: [] })));
        // Only a round still unfinished is cancelled: one decided stands.
        const cancelUnfinished = matchStatusMoveFrom(MatchStatus.CANCELLED, Object.values(MatchStatus).filter((status) => !isMatchDecided(status)));
        await moveMatchesWhere(tx, { sportEventId, ...FIELD_MATCH_WHERE }, cancelUnfinished);
        await moveGamesWhere(tx, { sportEventId, match: FIELD_MATCH_WHERE }, cancelUnfinished);
      }
      if (apply.feedFinalAt) await tx.sportEventSlot.updateMany({ where: { sportEventId, feedFinalAt: null }, data: { feedFinalAt: apply.feedFinalAt } });
      if (apply.enterableFacts !== undefined) await applyAdminOverrideSyncEffects(tx, apply.enterableFacts.overrideEffects, apply.enterableFacts.at);
      await insertBackgroundJobs(tx, apply.jobs ?? []);
    }));
  }
}

/**
 * Each round's FIELD Match and its Game 1, in the order of `games`, created for a round that has
 * none yet: four statements at most. Ids are chosen here, so a new Match and Game go in one
 * insert each.
 */
async function findOrCreateFieldMatches(tx: Tx, sportEventId: string, games: readonly FieldGameWrite[]): Promise<Array<{ match: FieldMatch; game: FieldGameWrite }>> {
  const eventRounds = await tx.sportEventRound.findMany({
    where: { sportEventId, roundNumber: { in: games.map((game) => game.roundNumber) } },
    select: {
      id: true,
      roundNumber: true,
      sportEventSlotId: true,
      matches: {
        where: FIELD_MATCH_WHERE,
        orderBy: { matchNumber: 'asc' },
        take: 1,
        select: { id: true, games: { where: { gameNumber: 1 }, select: { id: true, gameNumber: true } }, sides: { select: { id: true, sideNumber: true, sportEventParticipantId: true } } },
      },
    },
  });
  const missing: number[] = [];
  const found: Array<{ round: (typeof eventRounds)[number]; game: FieldGameWrite }> = [];
  for (const game of games) {
    const round = eventRounds.find((candidate) => candidate.roundNumber === game.roundNumber);
    if (round) found.push({ round, game });
    else missing.push(game.roundNumber);
  }
  if (missing.length > 0) throw new Error(`Sport event ${sportEventId} has no round ${missing.join(', ')} to hold its results.`);

  // The round's first FIELD match holds its results; a round with none gets one, numbered after the round's last match.
  const toCreate: Array<{ round: (typeof eventRounds)[number]; game: FieldGameWrite; match: FieldMatch }> = [];
  const resolved = found.map(({ round, game }) => {
    // The read takes (`take: 1`) the round's first FIELD match by matchNumber, the one that holds its results.
    const existing = atMostOne(round.matches, 'FIELD match of the round');
    if (!existing) {
      const match: FieldMatch = { id: randomUUID(), roundNumber: round.roundNumber, gameId: randomUUID(), sides: [] };
      toCreate.push({ round, game, match });
      return { game, match };
    }
    const gameOne = existing.games.find((candidate) => candidate.gameNumber === 1);
    if (!gameOne) throw new Error(`The FIELD match of round ${round.roundNumber} of sport event ${sportEventId} has no Game.`);
    return { game, match: { id: existing.id, roundNumber: round.roundNumber, gameId: gameOne.id, sides: existing.sides } };
  });
  if (toCreate.length > 0) {
    const lastMatchNumbers = await tx.sportEventRoundMatch.groupBy({
      by: ['sportEventRoundId'],
      where: { sportEventRoundId: { in: toCreate.map(({ round }) => round.id) } },
      _max: { matchNumber: true },
    });
    const lastMatchNumberOf = (roundId: string): number => Math.max(0, ...lastMatchNumbers
      .filter((group) => group.sportEventRoundId === roundId)
      .map((group) => group._max.matchNumber ?? 0));
    await createMatches(tx, toCreate.map(({ round, game, match }) => ({ id: match.id, sportEventId, sportEventRoundId: round.id, matchNumber: lastMatchNumberOf(round.id) + 1, status: game.status })));
    await createGames(tx, toCreate.map(({ round, game, match }) => ({ id: match.gameId, sportEventId, sportEventRoundMatchId: match.id, sportEventSlotId: round.sportEventSlotId, gameNumber: 1, status: game.status })));
  }
  return resolved;
}

/**
 * Every round's new sides, then its named side results deleted and inserted again, except a side result
 * an override holds (#3500): its key refuses the delete, so it is written in place with the values sent.
 * Whether the feed's value is written over an override is the writer's decision (`decideAutoWrite`,
 * #3284), never this adapter's. Three statements with none held; with any, one
 * read of the held rows and one more per held row.
 */
async function writeSideResults(tx: Tx, sportEventId: string, rounds: ReadonlyArray<{ match: FieldMatch; game: FieldGameWrite }>, now: Date): Promise<void> {
  const added: Prisma.SportEventRoundMatchSideCreateManyInput[] = [];
  const results = rounds.flatMap(({ match, game }) => {
    let nextSideNumber = Math.max(0, ...match.sides.map((side) => side.sideNumber)) + 1;
    return game.sides.map((side) => {
      const existing = match.sides.find((candidate) => candidate.sportEventParticipantId === side.sportEventParticipantId);
      const sideId = existing?.id ?? randomUUID();
      if (!existing) added.push({ id: sideId, sportEventId, sportEventRoundMatchId: match.id, sideNumber: nextSideNumber++, sportEventParticipantId: side.sportEventParticipantId, teamSetAt: now });
      return { match, side, sideId };
    });
  });
  if (results.length === 0) return;
  if (added.length > 0) await tx.sportEventRoundMatchSide.createMany({ data: added });
  const named: Prisma.SportEventRoundMatchGameSideResultWhereInput = {
    sportEventRoundMatchGameId: { in: rounds.map(({ match }) => match.gameId) },
    sportEventRoundMatchSideId: { in: results.map((result) => result.sideId) },
  };
  // Free side results go; one an override holds stays, as its key refuses the delete (#3500).
  await tx.sportEventRoundMatchGameSideResult.deleteMany({ where: { ...named, adminOverrides: { none: {} } } });
  const columnsOf = (side: FieldGameWrite['sides'][number]) => ({
    score: side.score,
    scoreToPar: side.scoreToPar,
    periodsCompleted: side.periodsCompleted,
    position: side.position,
    startPosition: side.startPosition,
    status: side.status,
  });
  // Every named side result inserted again; a held one is still there, so its insert is skipped and it is written in place below.
  const inserted = await createMissingSideResults(tx, results.map(({ match, side, sideId }) => ({
    sportEventRoundMatchId: match.id,
    sportEventRoundMatchGameId: match.gameId,
    sportEventRoundMatchSideId: sideId,
    homeAway: HomeAway.NONE,
    ...columnsOf(side),
  })));
  if (inserted.length === results.length) return;
  const insertedSides = new Set(inserted.map((row) => row.sportEventRoundMatchSideId));
  const heldResults = results.filter((result) => !insertedSides.has(result.sideId));
  const held = await tx.sportEventRoundMatchGameSideResult.findMany({
    where: { sportEventRoundMatchGameId: { in: heldResults.map(({ match }) => match.gameId) }, sportEventRoundMatchSideId: { in: heldResults.map((result) => result.sideId) } },
    select: { id: true, sportEventRoundMatchSideId: true },
  });
  // A field round's match has one Game, so a side has one result in it: the side's id is the key.
  const heldBySide = new Map(held.map((row) => [row.sportEventRoundMatchSideId, row]));
  for (const result of heldResults) {
    const row = heldBySide.get(result.sideId);
    if (row === undefined) continue;
    // A side result an override holds, a few at most, each written in place with what the writer
    // sent: the writer decided the round against its override (`decideAutoWrite`) and sends only a
    // round that decision writes.
    await updateSideResult(tx, row.id, columnsOf(result.side));
  }
}
