/** Port to the contest setups a slot's tier sets are held for. */

import type { SetTemplateListing } from '../domain/tier-sets';

/** The active contest setups that list a slot and pick from its tier set. */
export interface SetTemplateReader {
  /**
   * The active templates that list each of these slot definitions and pick from a tier set, of teams
   * or of players (`SET_READING_CONTEST_TYPES`), by slot definition id, empty where none does. No
   * ids read nothing. One read, remembered for the request.
   * Returns: each template's id, coverage and contest type, which the choice of the slots that hold
   * a set reads.
   * Called by: `EventSetSlotReader`.
   * Don't use for: a league's setups as they are offered (`ContestConfigTemplateRepository`).
   * Cases: an inactive template and one of a contest type that picks from no set are left out.
   */
  findListings(slotDefinitionIds: readonly string[]): Promise<ReadonlyMap<string, SetTemplateListing[]>>;
}
