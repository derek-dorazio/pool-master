/**
 * The rating profiles (#2028) as the root admin reads and edits them. A migration seeds them; the
 * root admin changes a profile's numbers, never its code, and the next rating run reads them.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { PlatformRatingProfileRepository, PlatformRatingProfileSummary } from '@poolmaster/shared/db';
import { ratingProfileProblem, type RatingProfileNumbers } from '@poolmaster/shared/domain';
import type { ApiErrorCode } from '@poolmaster/shared/dto';

class PlatformRatingProfileError extends Error {
  constructor(message: string, readonly code: ApiErrorCode, readonly statusCode: number) {
    super(message);
    this.name = 'PlatformRatingProfileError';
  }
}

/** The root admin's reads and number edits of rating profiles; a profile's code never changes. */
export class PlatformRatingProfileService {
  constructor(private readonly deps: { profiles: PlatformRatingProfileRepository; logger?: FastifyBaseLogger }) {}

  /** Every profile, by code, each with how many sport leagues name it. */
  list(): Promise<PlatformRatingProfileSummary[]> {
    return this.deps.profiles.findAll();
  }

  /**
   * Sets a profile's numbers. 422 PLATFORM_RATING_PROFILE_INVALID when they can't be used together
   * (`ratingProfileProblem`); 404 PLATFORM_RATING_PROFILE_NOT_FOUND for no such profile.
   */
  async updateNumbers(id: string, numbers: RatingProfileNumbers): Promise<PlatformRatingProfileSummary> {
    const problem = ratingProfileProblem(numbers);
    if (problem !== null) throw new PlatformRatingProfileError(problem, 'PLATFORM_RATING_PROFILE_INVALID', 422);
    const updated = await this.deps.profiles.updateNumbers(id, numbers);
    if (updated === null) throw new PlatformRatingProfileError(`Rating profile ${id} was not found.`, 'PLATFORM_RATING_PROFILE_NOT_FOUND', 404);
    this.deps.logger?.info({ platformRatingProfileId: id, ...numbers }, 'Set rating profile numbers');
    return updated;
  }
}
