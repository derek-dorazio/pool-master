/**
 * Dating an event's Season slots from their placed Games (#2689): `SeasonSlotDatesService`
 * writes only the slots whose Games moved them, with the jobs that follow a slot's new dates.
 */
import { expect } from '@jest/globals';
import type { EventSlotKickoffs, SyncedSlotsRecord } from '@poolmaster/shared/db';
import { BackgroundJobType, SeasonSlotStatus } from '@poolmaster/shared/domain';
import { SeasonSlotDatesService } from '../../../packages/core-api/src/modules/events/season-slot-dates-service';
import { testDomainEvents } from '../../support/domain-events';

const at = (hour: number) => new Date(Date.UTC(2026, 11, 13, hour));

function slot(overrides: Partial<EventSlotKickoffs> = {}): EventSlotKickoffs {
  return { seasonSlotId: 'slot-week-14', startsAt: at(18), endsAt: at(21), status: SeasonSlotStatus.SCHEDULED, kickoffs: [at(18), at(21)], ...overrides };
}

function serviceOver(slots: EventSlotKickoffs[]) {
  const written: SyncedSlotsRecord[] = [];
  const service = new SeasonSlotDatesService({
    seasons: {
      findEventSlotKickoffs: async () => slots,
      recordSyncedSlots: async (record) => { written.push(record); },
    },
    domainEvents: testDomainEvents(),
  });
  return { service, written };
}

const jobTypesOf = (record: SyncedSlotsRecord | undefined) => (record?.jobs ?? []).map((job) => job.type).sort();

describe('SeasonSlotDatesService.refreshFromGames', () => {
  it('moves a slot to its Games\' earliest and latest kickoff when a kickoff moved later, with the tiebreaker and lock-time jobs', async () => {
    const { service, written } = serviceOver([slot({ kickoffs: [at(20), null, at(23)] })]);

    await expect(service.refreshFromGames('event-week-14')).resolves.toEqual({ changedCount: 1 });
    expect(written.map((record) => record.slotDates)).toEqual([[{ seasonSlotId: 'slot-week-14', startsAt: at(20), endsAt: at(23) }]]);
    expect(jobTypesOf(written[0])).toEqual([BackgroundJobType.REFRESH_SLOT_TIEBREAKERS, BackgroundJobType.REFRESH_EVENT_LOCKS].sort());
  });

  it('moves a slot\'s posted start later with its earliest kickoff though that start has passed, the feed\'s start being honest, and leaves the lock to the lock-time job (#3078)', async () => {
    const { service, written } = serviceOver([slot({ kickoffs: [at(20), at(23)] })]);

    await expect(service.refreshFromGames('event-week-14')).resolves.toEqual({ changedCount: 1 });
    expect(written.map((record) => record.slotDates)).toEqual([[{ seasonSlotId: 'slot-week-14', startsAt: at(20), endsAt: at(23) }]]);
    expect(jobTypesOf(written[0])).toEqual([BackgroundJobType.REFRESH_SLOT_TIEBREAKERS, BackgroundJobType.REFRESH_EVENT_LOCKS].sort());
  });

  it('moves a slot whose kickoff came earlier, refreshing its tiebreakers and working out its locks again', async () => {
    const { service, written } = serviceOver([slot({ kickoffs: [at(16), at(21)] })]);

    await expect(service.refreshFromGames('event-week-14')).resolves.toEqual({ changedCount: 1 });
    expect(jobTypesOf(written[0])).toEqual([BackgroundJobType.REFRESH_SLOT_TIEBREAKERS, BackgroundJobType.REFRESH_EVENT_LOCKS].sort());
  });

  it('writes nothing when every slot already has its Games\' dates, has no kickoff yet, or is completed', async () => {
    const { service, written } = serviceOver([
      slot(),
      slot({ seasonSlotId: 'slot-no-kickoff', kickoffs: [null] }),
      slot({ seasonSlotId: 'slot-completed', status: SeasonSlotStatus.COMPLETED, kickoffs: [at(19), at(20)] }),
    ]);

    await expect(service.refreshFromGames('event-week-14')).resolves.toEqual({ changedCount: 0 });
    expect(written).toEqual([]);
  });

  it('dates a slot that had no dates yet from its first placed Game, with the same follow-ups', async () => {
    const { service, written } = serviceOver([slot({ startsAt: null, endsAt: null, kickoffs: [at(18)] })]);

    await expect(service.refreshFromGames('event-week-14')).resolves.toEqual({ changedCount: 1 });
    expect(written[0]?.slotDates).toEqual([{ seasonSlotId: 'slot-week-14', startsAt: at(18), endsAt: at(18) }]);
    expect(jobTypesOf(written[0])).toEqual([BackgroundJobType.REFRESH_SLOT_TIEBREAKERS, BackgroundJobType.REFRESH_EVENT_LOCKS].sort());
  });
});
