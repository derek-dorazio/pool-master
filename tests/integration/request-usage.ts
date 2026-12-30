import { jest } from '@jest/globals';
import { RequestQueryUsage } from '../../packages/core-api/src/core/request-query-usage';
import { expectDefined } from '../support/expect-defined';
import { leagueMembershipCache } from './helpers';

/**
 * `send`'s answer, and the query usage of the request it made with the caller's league membership
 * not cached, so the request reads it too (#4198). The request's usage holds the queries the API
 * counts against its route's limit, which the statement log does not: it also has a relation's own.
 */
export async function sendWithUncachedMembership<T>(leagueId: string, userId: string, send: () => Promise<T>): Promise<{ answer: T; usage: RequestQueryUsage }> {
  leagueMembershipCache.forget(leagueId, userId);
  // The budget check asks each finished request's usage whether it went over.
  const asked = jest.spyOn(RequestQueryUsage.prototype, 'overBudget', 'get');
  try {
    const answer = await send();
    return { answer, usage: expectDefined(asked.mock.contexts.find((each): each is RequestQueryUsage => each instanceof RequestQueryUsage)) };
  } finally {
    asked.mockRestore();
  }
}
