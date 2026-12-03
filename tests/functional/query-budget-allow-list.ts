import type { QueryBudgetAllowList } from '../support/query-budget';

/**
 * Routes the functional suite saw over the per-request query budget when it was introduced
 * (#1244), each with the open ticket whose fix brings it under. A fix PR removes its entry; a
 * new route is never added here without a ticket.
 */
export const QUERY_BUDGET_ALLOW_LIST: QueryBudgetAllowList = {
  // The field grid save: a whole field of new rankings or odds is one update per row without raw SQL.
  'PATCH /api/v1/events/:eventId/participants': { ticket: 1308 },
  // A Season slot's seats: each seat takes a different team, one update per seat for the same reason.
  'PUT /api/v1/events/season-slots/:seasonSlotId/bracket-seats': { ticket: 1308 },
  // A field read also reads the event's seats once per request (10h.2c.5), and these read the field or its results more than once.
  'POST /api/v1/events/:eventId/rounds/:roundNumber/golf-scores': { ticket: 2371 },
  'POST /api/v1/leagues/:id/contest-management/contests/:contestId/open': { ticket: 2371 },
  // Counts the field before and after the move; with the caller's user row read on every request (#2407) that is one over.
  'PUT /api/v1/leagues/:id/contest-management/contests/:contestId/coverage': { ticket: 2371 },
};
