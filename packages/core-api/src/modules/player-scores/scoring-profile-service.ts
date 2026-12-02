/**
 * The scoring profiles (#2027) as the root admin reads them. A migration seeds them and nothing in
 * the app edits them, so the list is all there is.
 */

import type { PlatformScoringProfileRepository, PlatformScoringProfileSummary } from '@poolmaster/shared/db';

/** Reads the scoring profiles a migration seeds; nothing edits them. */
export class PlatformScoringProfileService {
  constructor(private readonly deps: { profiles: PlatformScoringProfileRepository }) {}

  /** Every profile, by code, each with its weights and how many sport leagues name it. */
  list(): Promise<PlatformScoringProfileSummary[]> {
    return this.deps.profiles.findAll();
  }
}
