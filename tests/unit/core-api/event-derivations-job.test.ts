import { expect, it, jest } from '@jest/globals';
import { EventWrite, type EventDerivations } from '../../../packages/core-api/src/modules/events/event-derivations';
import { refreshEventDerivationsJobHandler } from '../../../packages/core-api/src/modules/events/event-derivations-job';

it('REFRESH_EVENT_DERIVATIONS asks the event\'s derivations once, as a write of its games does, and answers what they changed, so the job composes no step itself', async () => {
  const report: Awaited<ReturnType<EventDerivations['afterWrite']>> = {
    changedCount: 3, dates: 1, locks: 1, tiebreakers: 1, slotStatuses: 0, eventStatus: 0, results: 1,
  };
  const afterWrite = jest.fn<EventDerivations['afterWrite']>().mockResolvedValue(report);

  await expect(refreshEventDerivationsJobHandler({ afterWrite })({ sportEventId: 'event-1' })).resolves.toEqual(report);

  expect(afterWrite.mock.calls).toEqual([[['event-1'], [EventWrite.GAMES_CHANGED]]]);
});
