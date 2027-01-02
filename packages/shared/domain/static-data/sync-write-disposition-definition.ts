/**
 * What each sync write disposition is (#4494). The composition root alone reads this list
 * (`packages/core-api/src/composition/definitions.ts`); everything else asks
 * `SyncWriteDispositionDefinitionReader`. Read `README.md` beside this file before changing it.
 */
import { SyncWriteDisposition } from '@poolmaster/contract';
import type { SyncWriteDispositionDefinition } from '../sync-write-disposition-definition';

export const SYNC_WRITE_DISPOSITION_DEFINITIONS = {
  [SyncWriteDisposition.UNCHANGED]: {
    code: SyncWriteDisposition.UNCHANGED,
    description: 'The provider sent what is stored already.',
    isFailedRow: false,
  },
  [SyncWriteDisposition.CREATED]: {
    code: SyncWriteDisposition.CREATED,
    description: 'The row was written for the first time.',
    isFailedRow: false,
  },
  [SyncWriteDisposition.UPDATED]: {
    code: SyncWriteDisposition.UPDATED,
    description: 'The stored row was changed to what the provider sent.',
    isFailedRow: false,
  },
  [SyncWriteDisposition.DELETED]: {
    code: SyncWriteDisposition.DELETED,
    description: 'The stored row was removed: the provider no longer lists it.',
    isFailedRow: false,
  },
  [SyncWriteDisposition.WITHDRAWN]: {
    code: SyncWriteDisposition.WITHDRAWN,
    description: 'A field row was moved to withdrawn: the feed no longer lists its team.',
    isFailedRow: false,
  },
  [SyncWriteDisposition.NOT_MATCHED]: {
    code: SyncWriteDisposition.NOT_MATCHED,
    description: 'The row was left out: nothing of ours holds the provider\'s id.',
    isFailedRow: false,
  },
  [SyncWriteDisposition.HELD]: {
    code: SyncWriteDisposition.HELD,
    description: 'A root admin\'s override stands, so the provider\'s value was not written.',
    isFailedRow: false,
  },
  [SyncWriteDisposition.ENTRY_REPLACED]: {
    code: SyncWriteDisposition.ENTRY_REPLACED,
    description: 'The provider\'s value was written over a root admin\'s, and the entry closed.',
    isFailedRow: false,
  },
  [SyncWriteDisposition.ENTRY_AGREED]: {
    code: SyncWriteDisposition.ENTRY_AGREED,
    description: 'The provider now sends what a root admin entered, and the entry closed.',
    isFailedRow: false,
  },
  [SyncWriteDisposition.YEAR_CLOSED]: {
    code: SyncWriteDisposition.YEAR_CLOSED,
    description: 'The row was not written: its championship year is closing or settled.',
    isFailedRow: false,
  },
  [SyncWriteDisposition.FAILED]: {
    code: SyncWriteDisposition.FAILED,
    description: 'The provider\'s row could not be used, so it was set aside and the rest were written.',
    isFailedRow: true,
  },
} as const satisfies Record<SyncWriteDisposition, SyncWriteDispositionDefinition>;
