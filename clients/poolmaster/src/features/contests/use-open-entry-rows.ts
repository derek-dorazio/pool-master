import { useState } from 'react';

/**
 * Which entry rows of a contest page are open (#1739): every row starts closed, since opening one
 * reads that entry's picks, and a row the viewer opens or closes stays that way across the live
 * polls. Keyed by entry id.
 */
export function useOpenEntryRows() {
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(() => new Set());
  return {
    isOpen: (entryId: string) => openIds.has(entryId),
    toggle: (entryId: string) => {
      setOpenIds((current) => {
        const next = new Set(current);
        if (!next.delete(entryId)) next.add(entryId);
        return next;
      });
    },
    /** Opens one row, as a link to its entry does. */
    open: (entryId: string) => {
      setOpenIds((current) => new Set(current).add(entryId));
    },
  };
}
