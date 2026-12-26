/**
 * requireSport — resolves a `Sport` enum value to its persisted `Sport` row
 * (`SportLeague.sportId`, etc. are real FKs to this
 * row, not the bare enum). The one "no Sport row exists for this sport"
 * failure mode for every caller, a broken install (a 500).
 */

import type { SportRepository } from '@poolmaster/shared/db';
import type { Sport, SportConfig } from '@poolmaster/shared/domain';

export async function requireSport(sports: Pick<SportRepository, 'findBySport'>, sport: Sport): Promise<SportConfig> {
  const sportRow = await sports.findBySport(sport);
  // A migration writes a row for every Sport value, and none is ever deleted: a missing one is a
  // broken install (a 500), not a refusal.
  if (!sportRow) {
    throw new Error(`No Sport row exists for ${sport}.`);
  }
  return sportRow;
}
