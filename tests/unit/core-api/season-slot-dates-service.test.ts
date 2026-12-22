/**
 * Dating an event's Season slots from their placed Games (#2689): `SeasonSlotDatesService`
 * writes only the slots whose Games moved them; its event's derivation follows the new dates.
 */
import { expect } from '@jest/globals';
import type { EventSlotKickoffs, SyncedSlotsRecord } from '@poolmaster/shared/db';
import { SeasonSlotStatus, StartPrecision } from '@poolmaster/shared/domain';
import { SeasonSlotDatesService } from '../../../packages/core-api/src/modules/events/season-slot-dates-service';

const at = (hour: number) => new Date(Date.UTC(2026, 11, 13, hour));
/** A Game's kickoff the feed sent with its time. */
const timed = (hour: number) => ({ at: at(hour), precision: StartPrecision.DATE_TIME });
/** A Game's kickoff the feed sent as a day only, held at the day's first moment. */
const dayOnly = () => ({ at: at(0), precision: StartPrecision.DATE });

function slot(overrides: Partial<EventSlotKickoffs> = {}): EventSlotKickoffs {
  return { sportEventId: 'event-week-14', seasonSlotId: 'slot-week-14', startsAt: at(18), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at(21), endsAtPrecision: StartPrecision.DATE_TIME, status: SeasonSlotStatus.SCHEDULED, kickoffs: [timed(18), timed(21)], ...overrides };
}

function serviceOver(slots: EventSlotKickoffs[]) {
  const written: SyncedSlotsRecord[] = [];
  const service = new SeasonSlotDatesService({
    seasons: {
      findEventSlotKickoffs: async () => slots,
      recordSyncedSlots: async (record) => { written.push(record); },
    },
  });
  return { service, written };
}


describe('SeasonSlotDatesService.refreshFromGames', () => {
  it('moves a slot to its Games\' earliest and latest kickoff when a kickoff moved later, and queues nothing: its event\'s derivation works out its locks and tiebreaker games next (#3111)', async () => {
    const { service, written } = serviceOver([slot({ kickoffs: [timed(20), null, timed(23)] })]);

    await expect(service.refreshFromGames(['event-week-14'])).resolves.toEqual({ changedCount: 1 });
    expect(written.map((record) => record.slotDates)).toEqual([[{ seasonSlotId: 'slot-week-14', startsAt: at(20), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at(23), endsAtPrecision: StartPrecision.DATE_TIME }]]);
  });

  it('moves a slot\'s posted start later with its earliest kickoff though that start has passed, the feed\'s start being honest, and queues nothing for its lock, which its event\'s derivation works out next (#3078, #3111)', async () => {
    const { service, written } = serviceOver([slot({ kickoffs: [timed(20), timed(23)] })]);

    await expect(service.refreshFromGames(['event-week-14'])).resolves.toEqual({ changedCount: 1 });
    expect(written.map((record) => record.slotDates)).toEqual([[{ seasonSlotId: 'slot-week-14', startsAt: at(20), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at(23), endsAtPrecision: StartPrecision.DATE_TIME }]]);
  });

  it('moves a slot whose kickoff came earlier, queueing nothing: its event\'s derivation refreshes its tiebreakers and locks next (#3111)', async () => {
    const { service, written } = serviceOver([slot({ kickoffs: [timed(16), timed(21)] })]);

    await expect(service.refreshFromGames(['event-week-14'])).resolves.toEqual({ changedCount: 1 });
    expect(written.map((record) => record.slotDates)).toEqual([[{ seasonSlotId: 'slot-week-14', startsAt: at(16), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at(21), endsAtPrecision: StartPrecision.DATE_TIME }]]);
  });

  it('writes nothing when every slot already has its Games\' dates, has no kickoff yet, or is completed', async () => {
    const { service, written } = serviceOver([
      slot(),
      slot({ seasonSlotId: 'slot-no-kickoff', kickoffs: [null] }),
      slot({ seasonSlotId: 'slot-completed', status: SeasonSlotStatus.COMPLETED, kickoffs: [timed(19), timed(20)] }),
    ]);

    await expect(service.refreshFromGames(['event-week-14'])).resolves.toEqual({ changedCount: 0 });
    expect(written).toEqual([]);
  });

  it('dates a slot that had no dates yet from its first placed Game, queueing nothing either', async () => {
    const { service, written } = serviceOver([slot({ startsAt: null, startsAtPrecision: null, endsAt: null, endsAtPrecision: null, kickoffs: [timed(18)] })]);

    await expect(service.refreshFromGames(['event-week-14'])).resolves.toEqual({ changedCount: 1 });
    expect(written[0]?.slotDates).toEqual([{ seasonSlotId: 'slot-week-14', startsAt: at(18), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at(18), endsAtPrecision: StartPrecision.DATE_TIME }]);
  });

  it('dates a slot whose Games came as days only with a day-only start, so the slot\'s missing time is flagged and the clock never starts it', async () => {
    const { service, written } = serviceOver([slot({ startsAt: null, startsAtPrecision: null, endsAt: null, endsAtPrecision: null, kickoffs: [dayOnly(), dayOnly()] })]);

    await expect(service.refreshFromGames(['event-week-14'])).resolves.toEqual({ changedCount: 1 });
    expect(written[0]?.slotDates).toEqual([{ seasonSlotId: 'slot-week-14', startsAt: at(0), startsAtPrecision: StartPrecision.DATE, endsAt: at(0), endsAtPrecision: StartPrecision.DATE }]);
  });

  it('rewrites a day-only start when its earliest Game\'s time arrives at that same moment, so the slot can start by the clock', async () => {
    const { service, written } = serviceOver([slot({ startsAt: at(0), startsAtPrecision: StartPrecision.DATE, endsAt: at(0), endsAtPrecision: StartPrecision.DATE, kickoffs: [timed(0)] })]);

    await expect(service.refreshFromGames(['event-week-14'])).resolves.toEqual({ changedCount: 1 });
    expect(written[0]?.slotDates).toEqual([{ seasonSlotId: 'slot-week-14', startsAt: at(0), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at(0), endsAtPrecision: StartPrecision.DATE_TIME }]);
  });

  it('takes a timed kickoff over a day-only one at the same moment as the slot\'s start', async () => {
    const { service, written } = serviceOver([slot({ startsAt: null, startsAtPrecision: null, endsAt: null, endsAtPrecision: null, kickoffs: [dayOnly(), timed(0)] })]);

    await service.refreshFromGames(['event-week-14']);
    expect(written[0]?.slotDates).toEqual([{ seasonSlotId: 'slot-week-14', startsAt: at(0), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at(0), endsAtPrecision: StartPrecision.DATE_TIME }]);
  });
});
