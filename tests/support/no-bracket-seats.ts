import type { BracketSeatRepository } from '@poolmaster/shared/db';

/**
 * The bracket-seat read of an event that has no seats (10h.2f.2): no play-in feeds any side, so
 * every pick names a team. For the unit tests whose events are not seated.
 */
export const NO_BRACKET_SEATS: Pick<BracketSeatRepository, 'findForEvent'> = {
  findForEvent: async () => null,
};
