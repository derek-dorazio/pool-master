/**
 * The entry's name, and a roster entry's tiebreaker guess, carried by a submit or by a save of game
 * picks (#4313). Their rules and their write are the entry owner's (`ContestService.changeEntryDetails`);
 * this only answers its refusals with this module's statuses.
 */

import type { ContestEntry, ContestWithDraw } from '@poolmaster/shared/domain';
import { ContestEntryOperationError, EntryGuessRefusedError, EntryNameTakenError } from '../contests/entry-operation-error';
import type { ContestService, EntryDetailsChange } from '../contests/service';
import { selectionErrors } from './selection-errors';

/** The entry owner's one change of a name or a roster guess, as a submit and a picks save call it. */
export type EntryDetailsOwner = Pick<ContestService, 'changeEntryDetails'>;

/**
 * Saves what the request carries of the entry's details, inside the caller's unit of work: a
 * refusal here undoes the submit or the picks save it came with. Called once the caller's write
 * holds the entry's row lock, so every writer takes the entry before its slot rows.
 * Returns: the entry as written; null when the request carries none of them, and nothing is read.
 */
export async function saveEntryDetails(
  owner: EntryDetailsOwner,
  contest: ContestWithDraw,
  entryId: string,
  change: EntryDetailsChange,
): Promise<ContestEntry | null> {
  if (change.name === undefined && change.tiebreakerValue === undefined) return null;
  try {
    return await owner.changeEntryDetails(contest, entryId, change, 'entryName');
  } catch (error) {
    if (error instanceof EntryNameTakenError) throw selectionErrors.entryNameTaken(error);
    if (error instanceof EntryGuessRefusedError) throw selectionErrors.entryGuessRefused(error);
    if (error instanceof ContestEntryOperationError) throw selectionErrors.entryDetailsRefused(error);
    throw error;
  }
}
