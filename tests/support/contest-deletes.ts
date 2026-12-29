import type { ContestDeletes } from '@poolmaster/shared/db';

/** What a squad's delete does to the contests (#3997), over a world where it entered none: no contest to lock and no entry to delete. */
export const NO_CONTESTS_ENTERED: Pick<ContestDeletes, 'lockEnteredBySquad' | 'deleteEntriesOfSquad'> = {
  lockEnteredBySquad: async () => undefined,
  deleteEntriesOfSquad: async () => undefined,
};
