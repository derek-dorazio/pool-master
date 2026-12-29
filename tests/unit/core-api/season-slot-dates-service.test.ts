/**
 * Dating an event's Season slots from their placed Games (#2689): `SeasonSlotDatesService`
 * writes only the slots whose Games moved them; its event's derivation follows the new dates.
 */
import { expect } from '@jest/globals';
import type { EventSlotKickoffs, SeasonSlotDates, SyncedSlotsRecord } from '@poolmaster/shared/db';
import { AdminOverrideFact, AdminOverrideKind, BackgroundJobType, SeasonSlotStatus, StartPrecision, type StandingAdminOverride } from '@poolmaster/shared/domain';
import { DomainEventType } from '../../../packages/core-api/src/modules/domain-events';
import { RecordingDomainEvents } from '../../support/recording-domain-events';
import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { AutoWriteFlag } from '../../../packages/core-api/src/modules/admin-overrides/decide-auto-write';
import { factAt, standingOverrideOn } from '../../support/standing-overrides';
import { SeasonSlotDatesService } from '../../../packages/core-api/src/modules/events/season-slot-dates-service';

const at = (hour: number) => new Date(Date.UTC(2026, 11, 13, hour));
/** A Game's kickoff the feed sent with its time. */
const timed = (hour: number) => ({ at: at(hour), precision: StartPrecision.DATE_TIME });
/** A Game's kickoff the feed sent as a day only, held at the day's first moment. */
const dayOnly = () => ({ at: at(0), precision: StartPrecision.DATE });

/** A slot an event plays, with its Games' kickoffs and the dates it holds. */
type DatedSlot = EventSlotKickoffs & SeasonSlotDates;

function slot(overrides: Partial<DatedSlot> = {}): DatedSlot {
  return { sportEventId: 'event-week-14', seasonSlotId: 'slot-week-14', startsAt: at(18), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at(21), endsAtPrecision: StartPrecision.DATE_TIME, status: SeasonSlotStatus.SCHEDULED, kickoffs: [timed(18), timed(21)], ...overrides };
}

/** A root admin's standing start fill on the slot (#3498). */
function startFill(seasonSlotId = 'slot-week-14'): StandingAdminOverride {
  return standingOverrideOn(seasonSlotId, { id: `fill-${seasonSlotId}`, kind: AdminOverrideKind.FILL, subjectId: seasonSlotId, ...factAt(AdminOverrideFact.SEASON_SLOT_START, { seasonSlotId }) });
}

function serviceOver(slots: DatedSlot[], fills: StandingAdminOverride[] = [], skippedSeasonSlotIds: string[] = []) {
  const domainEvents = new RecordingDomainEvents();
  const written: SyncedSlotsRecord[] = [];
  const raised: unknown[] = [];
  const steps: string[] = [];
  const resolved: string[][] = [];
  // The dates job runs it in the app (#3152); a slot's moved dates queue the event pages' clear.
  const service = calledVia(new SeasonSlotDatesService({
    seasons: {
      findSlotDates: async (ids) => new Map(slots.filter((held) => ids.includes(held.seasonSlotId)).map(({ sportEventId: _event, seasonSlotId, kickoffs: _kickoffs, ...dates }) => [seasonSlotId, dates])),
      recordSyncedSlots: async (record) => { steps.push('dates'); written.push(record); return { skippedSeasonSlotIds }; },
    },
    slotPlays: { findSlotKickoffs: async () => slots.map(({ sportEventId, seasonSlotId, kickoffs }) => ({ sportEventId, seasonSlotId, kickoffs })), findSlotIdsOfEvents: async (sportEventIds) => { steps.push(`slots of ${sportEventIds.join()}`); return new Map(sportEventIds.map((id) => [id, [`held-by-${id}`]])); } },
    slotPlayWriter: { takeSlots: async (taken) => { steps.push(`take ${taken.map(({ seasonSlotId }) => seasonSlotId).join()}`); } },
    bracketSeats: { linkTestPlayInSlots: async (groups) => { steps.push(`link ${groups.map((group) => group.join('+')).join()}`); } },
    overrides: { standingOverridesOn: async (_subject, ids) => fills.filter((fill) => fill.fact === AdminOverrideFact.SEASON_SLOT_START && ids.includes(fill.where.seasonSlotId)) },
    findings: {
      raiseOverrideFlags: async (input) => { raised.push(input); },
      resolveOfClosedOverrides: async (ids) => { resolved.push([...ids]); return ids.length; },
    },
    domainEvents,
    now: () => at(12),
  }), viaJobHandler);
  return { service, steps, written, raised, resolved, domainEvents };
}


describe('SeasonSlotDatesService.refreshFromGames', () => {
  it('moves a slot to its Games\' earliest and latest kickoff when a kickoff moved later, and queues no lock or tiebreaker job: its event\'s derivation works out its locks and tiebreaker games next (#3111)', async () => {
    const { service, written } = serviceOver([slot({ kickoffs: [timed(20), null, timed(23)] })]);

    await expect(service.refreshFromGames(['event-week-14'])).resolves.toEqual({ changedCount: 1 });
    expect(written.map((record) => record.slotDates)).toEqual([[{ seasonSlotId: 'slot-week-14', startsAt: at(20), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at(23), endsAtPrecision: StartPrecision.DATE_TIME, read: { startsAt: at(18), startsAtPrecision: StartPrecision.DATE_TIME } }]]);
  });

  it('moves a slot\'s posted start later with its earliest kickoff though that start has passed, the feed\'s start being honest, and queues no job for its lock, which its event\'s derivation works out next (#3078, #3111)', async () => {
    const { service, written } = serviceOver([slot({ kickoffs: [timed(20), timed(23)] })]);

    await expect(service.refreshFromGames(['event-week-14'])).resolves.toEqual({ changedCount: 1 });
    expect(written.map((record) => record.slotDates)).toEqual([[{ seasonSlotId: 'slot-week-14', startsAt: at(20), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at(23), endsAtPrecision: StartPrecision.DATE_TIME, read: { startsAt: at(18), startsAtPrecision: StartPrecision.DATE_TIME } }]]);
  });

  it('moves a slot whose kickoff came earlier, queueing no lock or tiebreaker job: its event\'s derivation refreshes its tiebreakers and locks next (#3111)', async () => {
    const { service, written } = serviceOver([slot({ kickoffs: [timed(16), timed(21)] })]);

    await expect(service.refreshFromGames(['event-week-14'])).resolves.toEqual({ changedCount: 1 });
    expect(written.map((record) => record.slotDates)).toEqual([[{ seasonSlotId: 'slot-week-14', startsAt: at(16), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at(21), endsAtPrecision: StartPrecision.DATE_TIME, read: { startsAt: at(18), startsAtPrecision: StartPrecision.DATE_TIME } }]]);
  });

  it('says the moved slots\' dates moved, once for the write, with the event pages\' clear written beside the dates, and says nothing when no slot moved (#3884)', async () => {
    const moved = serviceOver([slot({ kickoffs: [timed(20), timed(23)] }), slot({ seasonSlotId: 'slot-week-15', kickoffs: [timed(16), timed(19)] })]);
    await moved.service.refreshFromGames(['event-week-14']);
    expect(moved.domainEvents.committed).toEqual([{ type: DomainEventType.SEASON_SLOT_DATES_MOVED, seasonSlotIds: ['slot-week-14', 'slot-week-15'] }]);
    expect(moved.written.map((record) => record.jobs.map((job) => job.type))).toEqual([[BackgroundJobType.CLEAR_EVENT_PAGES]]);

    const unmoved = serviceOver([slot()]);
    await unmoved.service.refreshFromGames(['event-week-14']);
    expect(unmoved.domainEvents.collected).toEqual([]);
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

  it('dates a slot that had no dates yet from its first placed Game, queueing no lock or tiebreaker job either', async () => {
    const { service, written } = serviceOver([slot({ startsAt: null, startsAtPrecision: null, endsAt: null, endsAtPrecision: null, kickoffs: [timed(18)] })]);

    await expect(service.refreshFromGames(['event-week-14'])).resolves.toEqual({ changedCount: 1 });
    expect(written[0]?.slotDates).toEqual([{ seasonSlotId: 'slot-week-14', startsAt: at(18), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at(18), endsAtPrecision: StartPrecision.DATE_TIME, read: { startsAt: null, startsAtPrecision: null } }]);
  });

  it('dates a slot whose Games came as days only with a day-only start, so the slot\'s missing time is flagged and the clock never starts it', async () => {
    const { service, written } = serviceOver([slot({ startsAt: null, startsAtPrecision: null, endsAt: null, endsAtPrecision: null, kickoffs: [dayOnly(), dayOnly()] })]);

    await expect(service.refreshFromGames(['event-week-14'])).resolves.toEqual({ changedCount: 1 });
    expect(written[0]?.slotDates).toEqual([{ seasonSlotId: 'slot-week-14', startsAt: at(0), startsAtPrecision: StartPrecision.DATE, endsAt: at(0), endsAtPrecision: StartPrecision.DATE, read: { startsAt: null, startsAtPrecision: null } }]);
  });

  it('rewrites a day-only start when its earliest Game\'s time arrives at that same moment, so the slot can start by the clock', async () => {
    const { service, written } = serviceOver([slot({ startsAt: at(0), startsAtPrecision: StartPrecision.DATE, endsAt: at(0), endsAtPrecision: StartPrecision.DATE, kickoffs: [timed(0)] })]);

    await expect(service.refreshFromGames(['event-week-14'])).resolves.toEqual({ changedCount: 1 });
    expect(written[0]?.slotDates).toEqual([{ seasonSlotId: 'slot-week-14', startsAt: at(0), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at(0), endsAtPrecision: StartPrecision.DATE_TIME, read: { startsAt: at(0), startsAtPrecision: StartPrecision.DATE } }]);
  });

  it('takes a timed kickoff over a day-only one at the same moment as the slot\'s start', async () => {
    const { service, written } = serviceOver([slot({ startsAt: null, startsAtPrecision: null, endsAt: null, endsAtPrecision: null, kickoffs: [dayOnly(), timed(0)] })]);

    await service.refreshFromGames(['event-week-14']);
    expect(written[0]?.slotDates).toEqual([{ seasonSlotId: 'slot-week-14', startsAt: at(0), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at(0), endsAtPrecision: StartPrecision.DATE_TIME, read: { startsAt: null, startsAtPrecision: null } }]);
  });

  describe('a root admin\'s start fill on the slot (#3498)', () => {
    /** The slot as a root admin filled it: their start at 13:00, its end kept no earlier than it. */
    const filled = (kickoffs: EventSlotKickoffs['kickoffs']) => slot({ startsAt: at(13), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at(13), endsAtPrecision: StartPrecision.DATE_TIME, kickoffs });

    it('leaves the fill standing and the slot\'s start as entered when its first Game is placed with no kickoff', async () => {
      const { service, written, raised } = serviceOver([filled([null])], [startFill()]);

      await expect(service.refreshFromGames(['event-week-14'])).resolves.toEqual({ changedCount: 0 });
      expect([written, raised]).toEqual([[], []]);
    });

    it('keeps the entered start, and the end no earlier than it, when its Games come as a day only, writing and closing nothing', async () => {
      const { service, written, resolved } = serviceOver([filled([dayOnly()])], [startFill()]);

      await service.refreshFromGames(['event-week-14']);

      expect([written, resolved]).toEqual([[], []]);
    });

    it('replaces the entered start with a Game\'s different timed kickoff, closing the fill with what it held and raising its warning with the slot\'s event', async () => {
      const { service, written, raised, resolved } = serviceOver([filled([timed(14), timed(18)])], [startFill()]);

      await expect(service.refreshFromGames(['event-week-14'])).resolves.toEqual({ changedCount: 1 });

      expect(written[0]?.slotDates).toEqual([{ seasonSlotId: 'slot-week-14', startsAt: at(14), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at(18), endsAtPrecision: StartPrecision.DATE_TIME, read: { startsAt: at(13), startsAtPrecision: StartPrecision.DATE_TIME } }]);
      expect(written[0]?.startFills.effects).toEqual([expect.objectContaining({ overrideId: 'fill-slot-week-14', effect: 'CLOSE' })]);
      expect(raised).toEqual([{ sportLeagueId: 'league-1', sportEventId: 'event-week-14', flags: [{ overrideId: 'fill-slot-week-14', flag: AutoWriteFlag.FILL_REPLACED }] }]);
      expect(resolved).toEqual([['fill-slot-week-14']]);
    });

    it('closes nothing and raises no warning for a fill on a slot the write skipped because a root admin\'s start moved it since the read, answering no slot moved (#3909)', async () => {
      const { service, written, raised, resolved } = serviceOver([filled([timed(14), timed(18)])], [startFill()], ['slot-week-14']);

      await expect(service.refreshFromGames(['event-week-14'])).resolves.toEqual({ changedCount: 0 });

      expect(written[0]?.startFills.effects).toEqual([expect.objectContaining({ seasonSlotId: 'slot-week-14', overrideId: 'fill-slot-week-14', effect: 'CLOSE' })]);
      expect([raised, resolved]).toEqual([[], []]);
    });

    it('closes the fill with no warning when a Game\'s timed kickoff agrees with the entered start', async () => {
      const { service, written, raised, resolved } = serviceOver([filled([timed(13)])], [startFill()]);

      await service.refreshFromGames(['event-week-14']);

      expect(written[0]?.startFills.effects).toEqual([expect.objectContaining({ overrideId: 'fill-slot-week-14', effect: 'CLOSE', closedValue: null })]);
      expect([raised, resolved]).toEqual([[], [['fill-slot-week-14']]]);
    });
  });
});

describe('SeasonSlotDatesService.record', () => {
  const NO_DATES = { slotDates: [], confirmedWindows: [], startFills: { at: at(12), effects: [] } };

  it('gives the events their slots and links the test slots each event then plays, before it writes any date', async () => {
    const { service, steps } = serviceOver([]);

    await service.record({ ...NO_DATES, eventSlots: [{ sportEventId: 'event-1', sportLeagueSeasonId: 'season', seasonSlotId: 'slot-a' }] });

    expect(steps).toEqual(['take slot-a', 'slots of event-1', 'link held-by-event-1', 'dates']);
  });

  it('asks nothing about slots an event plays when no event takes one', async () => {
    const { service, steps } = serviceOver([]);

    await service.record({ ...NO_DATES, eventSlots: [] });

    expect(steps).toEqual(['dates']);
  });
});
