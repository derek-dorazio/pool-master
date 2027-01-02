import type { FeedRows, SyncWriteDiagnostics, WrittenSyncRow } from '../../packages/core-api/src/modules/ingestion/core/sync-write-diagnostics';
import type { UnreadGame } from '../../packages/core-api/src/modules/ingestion/core/short-game-list';
import { ProviderCode, SyncRowFailureReason, SyncWriteDisposition, SyncWriteSubject } from '@poolmaster/shared/domain';

/** A provider's read in which every row could be read. */
export const allRead = <Row>(rows: readonly Row[]): FeedRows<Row> => ({ rows: [...rows], failedRows: [] });

/** A Season's slate in which every event and game could be read. */
export const allReadSlate = <Event>(events: readonly Event[]) => ({ ...allRead(events), unreadGames: [] });

/** The change rows of the provider's rows a write used: those it could not read name no row of ours. */
export const writtenRowsOf = (diagnostics: SyncWriteDiagnostics): WrittenSyncRow[] =>
  diagnostics.rows.filter((row) => row.disposition !== SyncWriteDisposition.FAILED);

/** A game the provider listed that could not be read, as far as it names itself: its id, and its home and away teams. */
export const unreadGameOf = (externalId?: string, teams: readonly [home: string, away: string] | null = null): UnreadGame => ({
  failedRow: {
    entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME, disposition: SyncWriteDisposition.FAILED, failureReason: SyncRowFailureReason.UNREADABLE,
    error: 'the game has no status', providerCode: ProviderCode.BALLDONTLIE, ...(externalId !== undefined && { externalId }),
  },
  teams: teams === null ? null : { homeExternalId: teams[0], awayExternalId: teams[1] },
});
