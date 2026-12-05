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
  // An entry's submit: its receipt reads again the entry the submit holds, one read past the budget
  // since an email's subject row is its own write (#2418).
  'POST /api/v1/selections/:contestId/entries/:entryId/slots/:contestSeasonSlotId/submit': { ticket: 2600 },
  'POST /api/v1/selections/:contestId/entries/:entryId/slots/:contestSeasonSlotId/game-picks/submit': { ticket: 2600 },
};
