import { ContestEntryStatus, EnteredBy } from '@poolmaster/contract';
import type { ContestTypeDefinition } from './contest-type-definition';

/**
 * Whether an entry was submitted for at least one of its slots: what enters it where submitting
 * does (`ContestTypeDefinition.enteredBy`), and what gives it a row on a completed contest's leaderboard.
 */
export function hasSubmittedSlot(entry: { readonly slots: readonly { readonly status: ContestEntryStatus }[] }): boolean {
  return entry.slots.some((slot) => slot.status === ContestEntryStatus.SUBMITTED);
}

/**
 * Whether an entry has entered its contest, by what enters one of its type (`ContestTypeDefinition.enteredBy`). Until it
 * has, it shows only to its own team (#1739): the entry list, the selection room, an entry's own
 * page and its game picks all go by this. `holdsABox` matters to a squares contest alone.
 */
export function hasEntered(typeDefinition: Pick<ContestTypeDefinition, 'enteredBy'>, entry: Parameters<typeof hasSubmittedSlot>[0] & { readonly holdsABox: boolean }): boolean {
  switch (typeDefinition.enteredBy) {
    case EnteredBy.SUBMITTING:
      return hasSubmittedSlot(entry);
    case EnteredBy.HOLDING_A_BOX:
      return entry.holdsABox;
    case EnteredBy.JOINING:
      return true;
  }
}
