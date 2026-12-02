/**
 * The rating profiles (#2028) as the root admin reads them. A migration seeds them, and nothing
 * changes one once made (#2364): a league selects a profile by id.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { PlatformRatingProfileRepository, PlatformRatingProfileSummary } from '@poolmaster/shared/db';

/** The root admin's reads and number edits of rating profiles; a profile's code never changes. */
export class PlatformRatingProfileService {
  constructor(private readonly deps: { profiles: PlatformRatingProfileRepository; logger?: FastifyBaseLogger }) {}

  /** Every profile, by code, each with how many sport leagues name it. */
  list(): Promise<PlatformRatingProfileSummary[]> {
    return this.deps.profiles.findAll();
  }
}
