import type { EventBracketSeatsReads } from '../../packages/core-api/src/modules/events/event-bracket-seats-reader';

/**
 * The bracket-seat read of an event that has no seats (10h.2f.2): no play-in feeds any side, so
 * every pick names a team. For the unit tests whose events are not seated.
 */
export const NO_BRACKET_SEATS: Pick<EventBracketSeatsReads, 'findForEvent'> = {
  findForEvent: async () => null,
};
