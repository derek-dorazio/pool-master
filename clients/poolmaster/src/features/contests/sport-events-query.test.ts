import { skipToken } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { apiSuccess } from '@/features/leagues/test/fixtures';
import { sportEventsQueryOptions } from './sport-events-query';
import { buildSportEvent } from './test/contest-admin-fixtures';

const listEventsMock = vi.fn();

bindApiMocks({ listEvents: listEventsMock });

afterEach(() => {
  listEventsMock.mockReset();
});

describe('sportEventsQueryOptions', () => {
  it("asks for the sport alone and keeps the API's order as sent, never re-sorting it: the API decides which events can take a contest and their order", async () => {
    const later = buildSportEvent({ id: 'event-2', startDate: '2099-05-14T12:00:00.000Z' });
    const sooner = buildSportEvent({ id: 'event-1', startDate: '2099-04-09T12:40:00.000Z' });
    listEventsMock.mockResolvedValue(apiSuccess({ events: [later, sooner] }));

    const { queryFn } = sportEventsQueryOptions('GOLF', true);
    if (typeof queryFn !== 'function') throw new Error('A sport on offer reads its events.');
    const events = await queryFn({} as Parameters<typeof queryFn>[0]);

    expect(listEventsMock).toHaveBeenCalledWith(expect.objectContaining({ query: { sport: 'GOLF' } }));
    expect(events).toEqual([later, sooner]);
  });

  it('reads no events while no sport is on offer', () => {
    expect(sportEventsQueryOptions(null, true).queryFn).toBe(skipToken);
  });
});
