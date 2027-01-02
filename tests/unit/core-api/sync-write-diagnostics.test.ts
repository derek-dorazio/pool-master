import { z } from 'zod';
import { ProviderCode, SyncRowFailureReason, SyncWriteDisposition, SyncWriteSubject } from '@poolmaster/shared/domain';
import {
  failedRowsOf,
  mergeSyncWriteDiagnostics,
  summarizeSyncWriteRows,
  syncChangedRows,
  syncWriteStats,
  type WrittenSyncRow,
  unreadableRow,
} from '../../../packages/core-api/src/modules/ingestion/core/sync-write-diagnostics';
import { expectDefined } from '../../support/expect-defined';

// What a sync wrote, summed by what happened to each row, for the sync run's log and stats.

const row = (name: string, disposition: WrittenSyncRow['disposition']) => ({ name, entityType: SyncWriteSubject.SPORT_EVENT_PARTICIPANT, disposition });

describe('sync write diagnostics', () => {
  it('counts each row under what happened to it, and merges several syncs, one that wrote nothing included', () => {
    const first = summarizeSyncWriteRows([row('a', SyncWriteDisposition.CREATED), row('b', SyncWriteDisposition.UNCHANGED)]);
    const second = summarizeSyncWriteRows([row('c', SyncWriteDisposition.UPDATED), row('d', SyncWriteDisposition.DELETED), row('e', SyncWriteDisposition.DELETED)]);

    const merged = mergeSyncWriteDiagnostics([first, summarizeSyncWriteRows([]), second]);

    expect(merged.summary).toEqual({ total: 5, unchanged: 1, created: 1, updated: 1, deleted: 2 });
    expect(merged.rows.map((each) => each.name)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(syncWriteStats(merged)).toEqual({ writeRows: 5, writeUnchanged: 1, writeCreated: 1, writeUpdated: 1, writeDeleted: 2 });
  });

  it('counts a withdrawn field row as updated and a provider row nothing of ours holds as unchanged, so only the withdrawal is a changed row (#3283)', () => {
    const diagnostics = summarizeSyncWriteRows([row('a', SyncWriteDisposition.WITHDRAWN), row('b', SyncWriteDisposition.NOT_MATCHED)]);

    expect(diagnostics.summary).toEqual({ total: 2, unchanged: 1, created: 0, updated: 1, deleted: 0 });
    expect(syncChangedRows(diagnostics)).toBe(1);
  });

  it('counts a FAILED row among the rows and as no change of any kind, and picks it out of a write\'s rows (#4494)', () => {
    const unread = z.object({ rounds: z.array(z.object({ strokes: z.number() })) }).safeParse({ rounds: [{ strokes: 'x' }] });
    const failed = unreadableRow({ entityType: SyncWriteSubject.SPORT_EVENT_PARTICIPANT, externalId: 'g1' }, expectDefined(unread.error), ProviderCode.BALLDONTLIE);
    const diagnostics = summarizeSyncWriteRows([row('a', SyncWriteDisposition.CREATED), failed]);

    expect(diagnostics.summary).toEqual({ total: 2, unchanged: 0, created: 1, updated: 0, deleted: 0 });
    expect(syncChangedRows(diagnostics)).toBe(1);
    expect(failedRowsOf(diagnostics)).toEqual([expect.objectContaining({ externalId: 'g1', failureReason: SyncRowFailureReason.UNREADABLE, error: expect.stringMatching(/^rounds\.0\.strokes: /) as unknown })]);
  });

  it('counts the rows a sync created, updated or deleted as its job\'s changed rows, leaving out unchanged ones (#1861)', () => {
    const diagnostics = summarizeSyncWriteRows([
      row('a', SyncWriteDisposition.CREATED), row('b', SyncWriteDisposition.UPDATED), row('c', SyncWriteDisposition.DELETED), row('d', SyncWriteDisposition.UNCHANGED), row('e', SyncWriteDisposition.UPDATED),
    ]);

    expect(syncChangedRows(diagnostics)).toBe(4);
  });
});
