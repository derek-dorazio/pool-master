/**
 * Prisma adapter for the results of an event's FIELD Games (#622, #2008): a race, a golf round.
 * Each round holds one FIELD Match with every competitor in it as a side, and one Game; a
 * competitor's result in the round is its side result there. A write puts down the side results,
 * the Games' statuses and each competitor's core standing in one transaction, so a reader never
 * sees a result without the place it gives the competitor in the event.
 */

import type { ClientFor, TransactionClientFor } from '../composition/model-owners';
import type { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { FieldGameRepository, FieldGameSideKey, FieldGameWrite, FieldResultsApply, FieldResultsWritten, FieldRound, FieldRoundGame, FieldRoundGameInSlot, FieldRoundResults, FieldSideResult, FieldSideResultWritten, FieldStanding, AdminOverrideSyncEffectWriter, BackgroundJobRepository, ProviderSyncFindingRepository } from '@poolmaster/shared/db';
import { HomeAway, MatchStatus, matchStatusMoveFrom, matchStatusMoveTo, atMostOne, isRoundCalledOff, isTestEvent, MatchFormat, firstAndLastBy, UNDECIDED_MATCH_STATUSES } from '@poolmaster/shared/domain';
import { createGames, createMatches, createMissingSideResults, updateSideResult, moveGamesWhere, moveGameStatus, moveMatchesWhere, moveMatchStatus } from './match-status';
import { COMPETITOR_NAME_SELECT, competitorNameOf } from './prisma-sport-league-participant-repository';
import { rewriteStandings } from './prisma-standing-rewrite';
import { forgettingReads, memoizedRead, ReadMemoKey } from '../core/request-read-memo';
import { readFieldMatchIds } from './field-match-read';
import { FIELD_MATCH_WHERE, UNDECIDED_FIELD_ROUND_WHERE } from './season-slot-select';
import { SLOT_PLAY_SELECT, SLOT_START_SELECT, slotPlayOf } from './event-season-select';

type Tx = TransactionClientFor<'events'>;

/** A round's FIELD Match as a write needs it: its Game 1 and the sides already in it. */
interface FieldMatch {
  id: string;
  roundNumber: number;
  gameId: string;
  sides: Array<{ id: string; sideNumber: number; sportEventParticipantId: string | null }>;
}

/** A round's FIELD Game with its round's number and Season slot. */
const ROUND_GAME_SELECT = {
  id: true,
  sportEventId: true,
  status: true,
  match: { select: { sportEventRound: { select: { roundNumber: true } } } },
} as const satisfies Prisma.SportEventRoundMatchGameSelect;

/** The same with the Season slot the round is played in. */
const ROUND_GAME_IN_SLOT_SELECT = {
  ...ROUND_GAME_SELECT,
  match: { select: { sportEventRound: { select: { roundNumber: true, eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } } } } } },
} as const satisfies Prisma.SportEventRoundMatchGameSelect;

function toFieldRoundGame({ id, sportEventId, status, match }: Prisma.SportEventRoundMatchGameGetPayload<{ select: typeof ROUND_GAME_SELECT }>): FieldRoundGame {
  return { sportEventId, roundNumber: match.sportEventRound.roundNumber, gameId: id, status };
}

/** The other owners' named writes a result write makes in its own unit of work. */
export interface FieldGameRepositoryDeps {
  /** The admin overrides owner's write of what a fed result does to the overrides it met. */
  readonly overrideSyncEffects: AdminOverrideSyncEffectWriter;
  /** The job queue owner's write of the jobs a result starts. */
  readonly jobQueue: Pick<BackgroundJobRepository, 'enqueueAll'>;
  /** The provider data owner's close of a round's finding once the round is scored. */
  readonly findings: Pick<ProviderSyncFindingRepository, 'resolveEventRoundNotScored'>;
}

export class PrismaFieldGameRepository implements FieldGameRepository {
  constructor(private readonly prisma: ClientFor<'events'>, private readonly deps: FieldGameRepositoryDeps) {}

  /** Remembered for the request (#2371): a round's upload reads them for its preview and again for its write. Every result write forgets them. */
  async findResults(sportEventId: string): Promise<FieldSideResult[]> {
    return memoizedRead(this.prisma, `${ReadMemoKey.sportEventFieldResults}${sportEventId}`, () => this.readResults(sportEventId));
  }

  async findSideResults(sides: readonly FieldGameSideKey[]): Promise<FieldSideResult[]> {
    if (sides.length === 0) return [];
    return this.readResultsWhere({ OR: sides.map(({ gameId, sideNumber }) => ({ sportEventRoundMatchGameId: gameId, side: { sideNumber } })) });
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
    return (await this.prisma.sportEventRound.findFirst({ where: { sportEventId, ...UNDECIDED_FIELD_ROUND_WHERE }, select: { id: true } })) !== null;
  }

  /** One statement: the rounds joined to their FIELD Match, if any (`relationLoadStrategy: 'join'`); `isRoundCalledOff` decides. */
  async findFieldRounds(sportEventIds: readonly string[]): Promise<FieldRound[]> {
    if (sportEventIds.length === 0) return [];
    const rows = await this.prisma.sportEventRound.findMany({
      relationLoadStrategy: 'join',
      where: { sportEventId: { in: [...new Set(sportEventIds)] } },
      select: {
        sportEventId: true,
        roundNumber: true,
        // The round's first FIELD Match holds its results, as `findOrCreateFieldMatches` reads it.
        matches: { where: FIELD_MATCH_WHERE, orderBy: { matchNumber: 'asc' }, select: { status: true }, take: 1 },
      },
      orderBy: [{ sportEventId: 'asc' }, { roundNumber: 'asc' }],
    });
    return rows.map((row) => {
      const match = atMostOne(row.matches, 'FIELD match of the round');
      return { sportEventId: row.sportEventId, roundNumber: row.roundNumber, calledOff: match !== undefined && isRoundCalledOff(match.status) };
    });
  }

  async findRoundGamesByIds(gameIds: readonly string[]): Promise<FieldRoundGame[]> {
    if (gameIds.length === 0) return [];
    const rows = await this.prisma.sportEventRoundMatchGame.findMany({
      relationLoadStrategy: 'join',
      where: { id: { in: [...gameIds] }, gameNumber: 1, match: FIELD_MATCH_WHERE },
      select: ROUND_GAME_SELECT,
      orderBy: [{ match: { sportEventRound: { roundNumber: 'asc' } } }, { id: 'asc' }],
    });
    return rows.map(toFieldRoundGame);
  }

  async findRoundGamesInSlots(gameIds: readonly string[]): Promise<FieldRoundGameInSlot[]> {
    if (gameIds.length === 0) return [];
    const rows = await this.prisma.sportEventRoundMatchGame.findMany({
      relationLoadStrategy: 'join',
      where: { id: { in: [...gameIds] }, gameNumber: 1, match: FIELD_MATCH_WHERE },
      select: ROUND_GAME_IN_SLOT_SELECT,
      orderBy: [{ match: { sportEventRound: { roundNumber: 'asc' } } }, { id: 'asc' }],
    });
    return rows.map((row) => ({ ...toFieldRoundGame(row), seasonSlotId: row.match.sportEventRound.eventSlot.sportLeagueSeasonCompetitionSlotId }));
  }

  async findRoundGame(sportEventId: string, roundNumber: number): Promise<FieldRoundGame | null> {
    const row = await this.prisma.sportEventRoundMatchGame.findFirst({
      relationLoadStrategy: 'join',
      where: { sportEventId, gameNumber: 1, match: { sportEventRound: { ...FIELD_MATCH_WHERE.sportEventRound, roundNumber } } },
      select: ROUND_GAME_SELECT,
    });
    return row === null ? null : toFieldRoundGame(row);
  }

  async findRoundResults(sportEventId: string, roundNumber: number): Promise<FieldRoundResults | null> {
    const row = await this.prisma.sportEventRoundMatchGame.findFirst({
      relationLoadStrategy: 'join',
      where: { sportEventId, gameNumber: 1, match: { sportEventRound: { ...FIELD_MATCH_WHERE.sportEventRound, roundNumber } } },
      select: {
        ...ROUND_GAME_SELECT,
        sideResults: {
          select: {
            score: true, scoreToPar: true, periodsCompleted: true, position: true, status: true,
            side: { select: { sideNumber: true, sportEventParticipant: { select: { id: true, participant: COMPETITOR_NAME_SELECT } } } },
          },
        },
      },
    });
    return row === null ? null : {
      ...toFieldRoundGame(row),
      // A field's side always names its competitor: the one write of it puts it there.
      sides: row.sideResults.flatMap(({ side, ...result }) => (side.sportEventParticipant === null ? [] : [{
        ...result,
        sideNumber: side.sideNumber,
        sportEventParticipantId: side.sportEventParticipant.id,
        name: competitorNameOf(side.sportEventParticipant.participant).name,
      }])),
    };
  }

  async findRoundGameById(sportEventId: string, gameId: string): Promise<FieldRoundGame | null> {
    const row = await this.prisma.sportEventRoundMatchGame.findUnique({
      relationLoadStrategy: 'join',
      where: { id: gameId, sportEventId, gameNumber: 1, match: FIELD_MATCH_WHERE },
      select: ROUND_GAME_SELECT,
    });
    return row === null ? null : toFieldRoundGame(row);
  }

  async findStandings(sportEventId: string): Promise<FieldStanding[]> {
    const rows = await this.prisma.sportEventParticipantStanding.findMany({
      where: { sportEventParticipant: { sportEventId } },
      orderBy: { sportEventParticipantId: 'asc' },
    });
    return rows.map(toFieldStanding);
  }

  async findStandingsOfRows(sportEventParticipantIds: readonly string[]): Promise<FieldStanding[]> {
    if (sportEventParticipantIds.length === 0) return [];
    const rows = await this.prisma.sportEventParticipantStanding.findMany({
      where: { sportEventParticipantId: { in: [...sportEventParticipantIds] } },
      orderBy: { sportEventParticipantId: 'asc' },
    });
    return rows.map(toFieldStanding);
  }

  /**
   * In a fixed number of statements however big the field (#1252), and two more for each round
   * written (its Match's and Game's statuses): the rounds' Matches and Games are found or
   * created, a competitor new to a round gets its next side number, and the named competitors'
   * side results are deleted and inserted again. A round's status is the feed's value, moved by
   * the one writer of Match and Game status (`match-status.ts`).
   */
  async applyResults(sportEventId: string, apply: FieldResultsApply): Promise<FieldResultsWritten> {
    // A round named twice keeps the later write, and in it a competitor named twice the later result.
    const games = [...new Map(apply.games.map((game) => [game.roundNumber, game])).values()].map((game) => ({
      ...game,
      sides: [...new Map(game.sides.map((side) => [side.sportEventParticipantId, side])).values()],
    }));
    return forgettingReads(ReadMemoKey.sportEventFieldResults, () => this.prisma.$transaction(async (tx) => {
      // A test event never holds EVENT_ROUND_NOT_SCORED: the check reads only events that count as real (REAL_EVENT).
      let onTestEvent = false;
      let sideResults: FieldSideResultWritten[] = [];
      if (games.length > 0) {
        const { rounds, testEvent } = await findOrCreateFieldMatches(tx, sportEventId, games, apply.writtenAt);
        onTestEvent = testEvent;
        for (const { match, game } of rounds) {
          // One status update per round written, never per competitor.
          await moveMatchStatus(tx, [match.id], matchStatusMoveTo(game.status));
          await moveGameStatus(tx, [match.gameId], matchStatusMoveTo(game.status), apply.writtenAt, game.completedAt);
        }
        sideResults = await writeSideResults(tx, sportEventId, rounds, apply.writtenAt);
      }
      await rewriteStandings(tx, apply.standings.map(({ sportEventParticipantId, ...standing }) => ({ sportEventParticipantId, standing })), apply.standingsBefore);
      if (apply.cancelUnfinished) {
        // A round never played has no FIELD Match yet: it gets one, CANCELLED, with no side.
        const unplayed = await tx.sportEventRound.findMany({ where: { sportEventId, NOT: { matches: { some: FIELD_MATCH_WHERE } } }, select: { roundNumber: true } });
        if (unplayed.length > 0) await findOrCreateFieldMatches(tx, sportEventId, unplayed.map(({ roundNumber }) => ({ roundNumber, status: MatchStatus.CANCELLED, completedAt: null, sides: [] })), apply.writtenAt);
        // Only a round still unfinished is cancelled: one decided stands.
        const cancelUnfinished = matchStatusMoveFrom(MatchStatus.CANCELLED, UNDECIDED_MATCH_STATUSES);
        await moveMatchesWhere(tx, { sportEventId, ...FIELD_MATCH_WHERE }, cancelUnfinished);
        await moveGamesWhere(tx, { sportEventId, match: FIELD_MATCH_WHERE }, cancelUnfinished, apply.writtenAt);
      }
      if (apply.feedFinalAt) await tx.sportEventSlot.updateMany({ where: { sportEventId, feedFinalAt: null }, data: { feedFinalAt: apply.feedFinalAt } });
      if (apply.enterableFacts !== undefined) await this.deps.overrideSyncEffects.applySyncEffects(apply.enterableFacts.overrideEffects, apply.enterableFacts.at);
      // A write that decides rounds (a score, a call-off) resolves the event's EVENT_ROUND_NOT_SCORED
      // findings whose slot it left with none undecided (#3523), in this transaction: past the
      // event's correction window nothing else does. A test event holds none (the check never
      // reads one), so its writes send no resolve.
      if ((games.length > 0 || apply.cancelUnfinished) && !onTestEvent) await this.deps.findings.resolveEventRoundNotScored(sportEventId, apply.writtenAt);
      await this.deps.jobQueue.enqueueAll(apply.jobs ?? []);
      return { sideResults };
    }));
  }
}

const byMatchNumber = (left: { matchNumber: number }, right: { matchNumber: number }): number => left.matchNumber - right.matchNumber;

/**
 * Each round's FIELD Match and its Game 1, in the order of `games`, created for a round that has
 * none yet: four statements at most. Ids are chosen here, so a new Match and Game go in one
 * insert each. Also answers whether the event is a test event.
 */
async function findOrCreateFieldMatches(tx: Tx, sportEventId: string, games: readonly FieldGameWrite[], writtenAt: Date): Promise<{ rounds: Array<{ match: FieldMatch; game: FieldGameWrite }>; testEvent: boolean }> {
  // One joined statement: the rounds, their slot's match format, every match of each with its Game 1
  // and sides (a FIELD round holds one; its last number is the next match's too), and the event's
  // slots' test flags.
  const eventRounds = await tx.sportEventRound.findMany({
    relationLoadStrategy: 'join',
    where: { sportEventId, roundNumber: { in: games.map((game) => game.roundNumber) } },
    select: {
      id: true,
      roundNumber: true,
      sportEventSlotId: true,
      // The event's slots' test flags, read in the same statement, so isTestEvent decides the test
      // event as REAL_EVENT does on the raise side: a test event's writes resolve no finding.
      sportEvent: { select: { slots: { select: { seasonSlot: SLOT_START_SELECT } } } },
      // What FIELD_MATCH_WHERE reads: a match is FIELD when its round's slot plays the FIELD format.
      eventSlot: { select: { seasonSlot: SLOT_PLAY_SELECT } },
      matches: {
        orderBy: { matchNumber: 'asc' },
        select: { id: true, matchNumber: true, games: { where: { gameNumber: 1 }, select: { id: true, gameNumber: true } }, sides: { select: { id: true, sideNumber: true, sportEventParticipantId: true } } },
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
    // The round's first FIELD match by matchNumber is the one that holds its results.
    const existing = slotPlayOf(round.eventSlot.seasonSlot).matchFormat === MatchFormat.FIELD ? firstAndLastBy(round.matches, byMatchNumber)?.first : undefined;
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
    // The round's last match number, from the matches read above: the round is not read again.
    const lastMatchNumberOf = (round: (typeof eventRounds)[number]): number => firstAndLastBy(round.matches, byMatchNumber)?.last.matchNumber ?? 0;
    await createMatches(tx, toCreate.map(({ round, game, match }) => ({ id: match.id, sportEventId, sportEventRoundId: round.id, matchNumber: lastMatchNumberOf(round) + 1, status: game.status })));
    await createGames(tx, toCreate.map(({ round, game, match }) => ({ id: match.gameId, sportEventId, sportEventRoundMatchId: match.id, sportEventSlotId: round.sportEventSlotId, gameNumber: 1, status: game.status })), writtenAt);
  }
  const event = eventRounds[0]?.sportEvent;
  return { rounds: resolved, testEvent: event !== undefined && isTestEvent(event.slots.map(({ seasonSlot }) => seasonSlot)) };
}

/**
 * Every round's new sides, then its named side results deleted and inserted again, except a side result
 * an override holds (#3500): its key refuses the delete, so it is written in place with the values sent.
 * Whether the feed's value is written over an override is the writer's decision (`decideAutoWrite`,
 * #3284), never this adapter's. Three statements with none held; with any, one
 * read of the held rows and one more per held row. Answers each named side's result as written:
 * the inserted row's new id, or the held row's own (#3731).
 */
async function writeSideResults(tx: Tx, sportEventId: string, rounds: ReadonlyArray<{ match: FieldMatch; game: FieldGameWrite }>, now: Date): Promise<FieldSideResultWritten[]> {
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
  if (results.length === 0) return [];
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
  const insertedBySide = new Map(inserted.map((row) => [row.sportEventRoundMatchSideId, row.id]));
  const writtenOf = (resultIdOf: (sideId: string) => string | undefined): FieldSideResultWritten[] => results.flatMap(({ match, side, sideId }) => {
    const sideResultId = resultIdOf(sideId);
    return sideResultId === undefined ? [] : [{ roundNumber: match.roundNumber, sportEventParticipantId: side.sportEventParticipantId, sideResultId }];
  });
  if (inserted.length === results.length) return writtenOf((sideId) => insertedBySide.get(sideId));
  const insertedSides = new Set(insertedBySide.keys());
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
  return writtenOf((sideId) => insertedBySide.get(sideId) ?? heldBySide.get(sideId)?.id);
}

/** A standing row as the field results read it. */
function toFieldStanding(row: Prisma.SportEventParticipantStandingGetPayload<object>): FieldStanding {
  return {
    id: row.id,
    sportEventParticipantId: row.sportEventParticipantId,
    position: row.position,
    displayPosition: row.displayPosition,
    status: row.status,
    asOf: row.asOf,
    total: row.total,
    scoreToPar: row.scoreToPar,
    createdAt: row.createdAt,
  };
}
