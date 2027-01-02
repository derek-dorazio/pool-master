import type { ZodError, ZodType } from 'zod';
import { GameScoreUpdateSchema, GolfRoundUpdateSchema, LiveScoreResultSchema, RaceSessionUpdateSchema, type LiveScoreResult, type RaceSessionUpdate } from '@poolmaster/shared/dto';
import { JobErrorType, SyncWriteSubject, type ProviderCode } from '@poolmaster/shared/domain';
import type { ProviderLiveScores } from './provider-interface';
import type { UnreadGame } from './short-game-list';
import { unreadableRow, type FailedSyncRow } from './sync-write-diagnostics';

export class LiveScoreValidationError extends Error {
  /** Activity's Error column (#1861). */
  readonly jobErrorType = JobErrorType.BAD_DATA;

  constructor(reason: string, public readonly issues: unknown) {
    super(`The provider's scores could not be read: ${reason}`);
    this.name = 'LiveScoreValidationError';
  }
}

/** Where a race session falls among its event's sessions: what numbers each of them as a Round. */
export type RaceSessionPlace = Pick<RaceSessionUpdate, 'providerSessionId' | 'sessionType' | 'startsAt'>;

/**
 * The rows of a batch that could not be read, as its family's writer needs to know them: they are
 * not among the scores it is handed, and their absence is never the feed having nothing to say.
 */
export interface UnreadScores {
  GOLF: { golferExternalIds: readonly string[]; /** Whether a golfer's row named no golfer that can be read, so which one is missing is not known. */ unnamed: boolean; /** The golfers read who have no round yet: read, though no score is theirs. */ notStartedExternalIds: readonly string[] };
  GAME: { games: readonly UnreadGame[] };
  RACE: { sessions: readonly RaceSessionPlace[] };
}

/** A batch's scores that passed their check, one by one, and the rows that did not (#4494). */
export type UsableLiveScores = {
  [Category in LiveScoreResult['category']]: {
    category: Category;
    scores: Extract<LiveScoreResult, { category: Category }>;
    unread: UnreadScores[Category];
    /** How many of the provider's rows read: games, golfers (a golfer's rounds are one row, and one with no round yet is read too) or race sessions. */
    usedRows: number;
    failedRows: readonly FailedSyncRow[];
  };
}[LiveScoreResult['category']];

/**
 * Checks a provider's batch row by row (#4494), so one that does not read is set aside and the rest
 * are written. A row is what a result is decided on: a game, a golfer with every round of theirs (a
 * golfer missing one of their rounds is not a golfer's score), or a race session with its runners.
 * A batch whose own parts do not read (the event it is for, the feed's last word) says nothing of
 * any row, so it is refused whole. So is a session that names no place among its event's sessions:
 * no one could number the others. A game that names no id is set aside as any is (#4602): what the
 * rest may not decide without it, its writer asks `short-game-list.ts`.
 */
export function usableLiveScoresOf(result: ProviderLiveScores, providerCode: ProviderCode): UsableLiveScores {
  const unreadable = (row: Pick<FailedSyncRow, 'entityType' | 'externalId'>, error: ZodError): FailedSyncRow => unreadableRow(row, error, providerCode);
  switch (result.category) {
    case 'GAME': {
      const { read, unread } = checkedRows(result.games, GameScoreUpdateSchema);
      const games = [...result.unreadGames, ...unread.map(({ row, error }): UnreadGame => {
        const [externalId, homeExternalId, awayExternalId] = [idOf(row.providerGameId), idOf(row.homeTeamExternalId), idOf(row.awayTeamExternalId)];
        return {
          failedRow: unreadable({ entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME, ...(externalId !== undefined && { externalId }) }, error),
          teams: homeExternalId === undefined || awayExternalId === undefined ? null : { homeExternalId, awayExternalId },
        };
      })];
      return {
        category: 'GAME',
        scores: checkedBatch({ ...result, games: read }),
        unread: { games },
        usedRows: read.length,
        failedRows: games.map((game) => game.failedRow),
      };
    }
    case 'GOLF': {
      const { read, unread } = checkedRows(result.rounds, GolfRoundUpdateSchema);
      const errorOf = new Map(unread.map(({ row, error }) => [idOf(row.participantExternalId), error]));
      const failedRows = [
        ...result.failedRows,
        ...[...errorOf].map(([externalId, error]) => unreadable({ entityType: SyncWriteSubject.SPORT_EVENT_PARTICIPANT_STANDING, ...(externalId !== undefined && { externalId }) }, error)),
      ];
      const golferExternalIds = failedRows.flatMap(({ externalId }) => (externalId === undefined ? [] : [externalId]));
      const rounds = read.filter((round) => !golferExternalIds.includes(round.participantExternalId));
      return {
        category: 'GOLF',
        scores: checkedBatch({ ...result, rounds }),
        unread: { golferExternalIds, unnamed: golferExternalIds.length < failedRows.length, notStartedExternalIds: result.notStartedExternalIds },
        usedRows: new Set(rounds.map((round) => round.participantExternalId)).size + result.notStartedExternalIds.length,
        failedRows,
      };
    }
    case 'RACE': {
      const { read, unread } = checkedRows(result.sessions, RaceSessionUpdateSchema);
      const failedSessions = unread.map(({ row, error }) => {
        const place = RaceSessionPlaceSchema.safeParse(row);
        if (!place.success) throw new LiveScoreValidationError('a session names no place among its event\'s sessions', error.issues);
        return { place: place.data, error };
      });
      return {
        category: 'RACE',
        scores: checkedBatch({ ...result, sessions: read }),
        unread: { sessions: failedSessions.map(({ place }) => place) },
        usedRows: read.length,
        failedRows: failedSessions.map(({ place, error }) => unreadable({ entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME, externalId: place.providerSessionId }, error)),
      };
    }
  }
}

const RaceSessionPlaceSchema = RaceSessionUpdateSchema.pick({ providerSessionId: true, sessionType: true, startsAt: true });

/** Each row against its schema: those that read, and those that did not with what was wrong. */
function checkedRows<Row>(rows: readonly Row[], schema: ZodType<Row>): { read: Row[]; unread: { row: Row; error: ZodError }[] } {
  const read: Row[] = [];
  const unread: { row: Row; error: ZodError }[] = [];
  for (const row of rows) {
    const parsed = schema.safeParse(row);
    if (parsed.success) read.push(parsed.data);
    else unread.push({ row, error: parsed.error });
  }
  return { read, unread };
}

/** The batch of its checked rows, its own parts checked too. */
function checkedBatch<Batch extends LiveScoreResult>(batch: Batch): Extract<LiveScoreResult, { category: Batch['category'] }> {
  const parsed = LiveScoreResultSchema.safeParse(batch);
  if (!parsed.success) throw new LiveScoreValidationError('the batch does not say which event it is for, or how it stands', parsed.error.issues);
  return parsed.data as Extract<LiveScoreResult, { category: Batch['category'] }>;
}

/** A failed row's provider id, where that much of it can be read. */
function idOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}
