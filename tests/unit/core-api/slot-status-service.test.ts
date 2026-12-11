import type { SlotStatusRepository, SlotStatusSetBy, SlotStatusState, UnplayedSlotCandidate } from '@poolmaster/shared/db';
import {
  BackgroundJobType,
  MatchStatus,
  ScoringFamily,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  SeasonSlotStatus,
  SportEventStatus,
  type BackgroundJobRequest,
  type ProviderSyncFindingRaise,
  type SportEvent,
} from '@poolmaster/shared/domain';
import { SlotStatusService } from '../../../packages/core-api/src/modules/events/slot-status-service';
import { testDomainEvents } from '../../support/domain-events';

const EVENT_ID = 'event-1';

/** Slots in memory, with a guarded write that can be told another writer moved a slot first. */
function slotStore(slots: SlotStatusState[]) {
  const written: Array<{ seasonSlotId: string; from: SeasonSlotStatus; to: SeasonSlotStatus; jobs: BackgroundJobRequest[]; setBy?: SlotStatusSetBy; startsNow?: Date }> = [];
  const movedElsewhere = new Set<string>();
  /** Slots no event plays and no contest covers, by id: the ones the feed may cancel as unplayed. */
  const unplayed = new Map<string, UnplayedSlotCandidate>();
  const cancelled: Array<{ seasonSlotId: string; jobs: BackgroundJobRequest[] }> = [];
  const repo: SlotStatusRepository = {
    findBySportEvent: async () => slots.map((slot) => ({ ...slot, matchStatuses: [...slot.matchStatuses] })),
    findUnplayedCandidate: async (seasonSlotId) => unplayed.get(seasonSlotId) ?? null,
    cancelUnplayed: async (seasonSlotId, jobs) => {
      if (!unplayed.has(seasonSlotId) || movedElsewhere.has(seasonSlotId)) return false;
      unplayed.delete(seasonSlotId);
      cancelled.push({ seasonSlotId, jobs: [...jobs] });
      return true;
    },
    transitionStatus: async (seasonSlotId, { from, to, setBy, startsNow }, jobs) => {
      const slot = slots.find((each) => each.seasonSlotId === seasonSlotId);
      if (!slot || slot.status !== from || movedElsewhere.has(seasonSlotId)) return false;
      slot.status = to;
      written.push({ seasonSlotId, from, to, jobs: [...jobs], ...(setBy && { setBy }), ...(startsNow && { startsNow }) });
      return true;
    },
  };
  return { repo, written, movedElsewhere, unplayed, cancelled };
}

const slot = (seasonSlotId: string, status: SeasonSlotStatus, matchStatuses: MatchStatus[], feedFinal = false): SlotStatusState => ({ seasonSlotId, seasonCompetitionId: 'competition-1', sportLeagueId: 'league-1', isTestData: false, status, matchStatuses, feedFinal });

function eventOf(overrides: Partial<SportEvent> = {}) {
  return { id: EVENT_ID, status: SportEventStatus.SCHEDULED, autoLifecycleEnabled: true, scoringFamily: ScoringFamily.HEAD_TO_HEAD, ...overrides } as SportEvent;
}

function service(slots: SlotStatusState[], event: SportEvent | null = eventOf(), now: () => Date = () => new Date()) {
  const store = slotStore(slots);
  const transitions: Array<{ fromStatus?: SportEventStatus; toStatus: SportEventStatus }> = [];
  let current = event;
  const eventLifecycle = {
    applySportEventStatusTransition: jest.fn(async (input: { sportEventId: string; toStatus: SportEventStatus; fromStatus?: SportEventStatus }) => {
      transitions.push({ fromStatus: input.fromStatus, toStatus: input.toStatus });
      current = current && { ...current, status: input.toStatus };
      return { sportEvent: current as SportEvent, fromStatus: input.fromStatus ?? SportEventStatus.SCHEDULED, toStatus: input.toStatus };
    }),
  };
  const findings = { raise: jest.fn(async (_raises: readonly ProviderSyncFindingRaise[]) => undefined) };
  const locks = { refreshEventLocks: jest.fn(async (_sportEventId: string) => ({ changedCount: 1 })) };
  const slotStatuses = new SlotStatusService({
    now,
    slots: store.repo,
    sportEvents: { findById: async () => current },
    eventLifecycle,
    domainEvents: testDomainEvents(),
    findings,
    locks,
  });
  return { slotStatuses, store, transitions, eventLifecycle, findings, locks };
}

describe('SlotStatusService.refreshSlots', () => {
  it('moves each slot its Matches have moved, with the refresh of its event\'s status, its contests\' activation and its Season competition\'s status written in the same write, and leaves the rest alone', async () => {
    const { slotStatuses, store } = service([
      slot('slot-started', SeasonSlotStatus.SCHEDULED, [MatchStatus.IN_PROGRESS, MatchStatus.SCHEDULED]),
      slot('slot-waiting', SeasonSlotStatus.SCHEDULED, [MatchStatus.SCHEDULED]),
    ]);

    await expect(slotStatuses.refreshSlots(EVENT_ID)).resolves.toEqual({ changedCount: 1 });

    expect(store.written).toEqual([{
      seasonSlotId: 'slot-started',
      from: SeasonSlotStatus.SCHEDULED,
      to: SeasonSlotStatus.IN_PROGRESS,
      jobs: [
        expect.objectContaining({ type: BackgroundJobType.REFRESH_EVENT_STATUS, payload: { sportEventId: EVENT_ID }, dedupeKey: `REFRESH_EVENT_STATUS:${EVENT_ID}` }),
        expect.objectContaining({ type: BackgroundJobType.ACTIVATE_EVENT_CONTESTS, payload: { sportEventId: EVENT_ID }, dedupeKey: `ACTIVATE_EVENT_CONTESTS:${EVENT_ID}` }),
        expect.objectContaining({
          type: BackgroundJobType.REFRESH_SEASON_COMPETITION_STATUS,
          payload: { of: 'COMPETITION', sportLeagueId: 'league-1', seasonCompetitionId: 'competition-1' },
          dedupeKey: 'REFRESH_SEASON_COMPETITION_STATUS:COMPETITION:competition-1',
        }),
      ],
    }]);
  });

  it('completes a slot by its event\'s scoring family: a golf slot whose rounds are all complete waits for the feed\'s final call', async () => {
    const golf = service([slot('slot-golf', SeasonSlotStatus.IN_PROGRESS, [MatchStatus.COMPLETED, MatchStatus.COMPLETED])], eventOf({ scoringFamily: ScoringFamily.STROKE_PLAY }));
    await expect(golf.slotStatuses.refreshSlots(EVENT_ID)).resolves.toEqual({ changedCount: 0 });

    const called = service([slot('slot-golf', SeasonSlotStatus.IN_PROGRESS, [MatchStatus.COMPLETED, MatchStatus.COMPLETED], true)], eventOf({ scoringFamily: ScoringFamily.STROKE_PLAY }));
    await called.slotStatuses.refreshSlots(EVENT_ID);
    expect(called.store.written.map((write) => write.to)).toEqual([SeasonSlotStatus.COMPLETED]);
  });

  it('never moves a completed slot again, though a late result moves one of its Matches back in progress, and raises one late-change finding per changed slot, each naming its slot and the event', async () => {
    const { slotStatuses, store, findings } = service(
      [
        slot('slot-done', SeasonSlotStatus.COMPLETED, [MatchStatus.IN_PROGRESS]),
        slot('slot-also-done', SeasonSlotStatus.COMPLETED, [MatchStatus.SCHEDULED]),
      ],
      eventOf({ sportLeagueId: 'league-1' }),
    );

    await expect(slotStatuses.refreshSlots(EVENT_ID)).resolves.toEqual({ changedCount: 0 });
    expect(store.written).toEqual([]);
    expect(findings.raise).toHaveBeenCalledTimes(1);
    expect(findings.raise).toHaveBeenCalledWith(['slot-done', 'slot-also-done'].map((seasonSlotId) => ({
      kind: ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: 'league-1',
      sportEventId: EVENT_ID,
      providerId: null,
      providerValue: null,
      providerValueName: null,
      seasonSlotId,
    })));
  });

  it('raises no late-change finding for a completed slot whose Matches still complete it, or for a golf slot the feed still calls final', async () => {
    const teams = service([slot('slot-done', SeasonSlotStatus.COMPLETED, [MatchStatus.COMPLETED, MatchStatus.CANCELLED])]);
    await teams.slotStatuses.refreshSlots(EVENT_ID);
    expect(teams.findings.raise).not.toHaveBeenCalled();

    const golf = service([slot('slot-golf', SeasonSlotStatus.COMPLETED, [MatchStatus.COMPLETED], true)], eventOf({ scoringFamily: ScoringFamily.STROKE_PLAY }));
    await golf.slotStatuses.refreshSlots(EVENT_ID);
    expect(golf.findings.raise).not.toHaveBeenCalled();
  });

  it('raises the late-change finding when the feed takes back a golf tournament\'s final call after its slot completed', async () => {
    const { slotStatuses, findings } = service([slot('slot-golf', SeasonSlotStatus.COMPLETED, [MatchStatus.COMPLETED], false)], eventOf({ scoringFamily: ScoringFamily.STROKE_PLAY }));

    await slotStatuses.refreshSlots(EVENT_ID);

    expect(findings.raise).toHaveBeenCalledTimes(1);
  });

  it('holds every slot of an event whose automatic lifecycle is off, however its Matches moved: a root admin moves them by hand', async () => {
    const { slotStatuses, store } = service([slot('slot-1', SeasonSlotStatus.SCHEDULED, [MatchStatus.COMPLETED])], eventOf({ autoLifecycleEnabled: false }));

    await expect(slotStatuses.refreshSlots(EVENT_ID)).resolves.toEqual({ changedCount: 0 });
    expect(store.written).toEqual([]);
  });

  it('counts no move a concurrent refresh already made, and refreshes nothing for an event that is gone', async () => {
    const raced = service([slot('slot-1', SeasonSlotStatus.SCHEDULED, [MatchStatus.IN_PROGRESS])]);
    raced.store.movedElsewhere.add('slot-1');
    await expect(raced.slotStatuses.refreshSlots(EVENT_ID)).resolves.toEqual({ changedCount: 0 });

    const gone = service([slot('slot-1', SeasonSlotStatus.SCHEDULED, [MatchStatus.IN_PROGRESS])], null);
    await expect(gone.slotStatuses.refreshSlots(EVENT_ID)).resolves.toEqual({ changedCount: 0 });
    expect(gone.store.written).toEqual([]);
  });
});

describe('SlotStatusService.refreshEvent', () => {
  it('starts a scheduled event once any of its slots has started, through the event lifecycle, as the system', async () => {
    const { slotStatuses, eventLifecycle } = service([slot('slot-1', SeasonSlotStatus.IN_PROGRESS, []), slot('slot-2', SeasonSlotStatus.SCHEDULED, [])]);

    await expect(slotStatuses.refreshEvent(EVENT_ID)).resolves.toEqual({ changedCount: 1 });
    expect(eventLifecycle.applySportEventStatusTransition).toHaveBeenCalledWith({
      sportEventId: EVENT_ID, fromStatus: SportEventStatus.SCHEDULED, toStatus: SportEventStatus.IN_PROGRESS, actor: { type: 'SYSTEM' },
    });
  });

  it('completes an in-progress event once every slot is complete, and walks a scheduled one through in progress first', async () => {
    const live = service([slot('slot-1', SeasonSlotStatus.COMPLETED, [])], eventOf({ status: SportEventStatus.IN_PROGRESS }));
    await live.slotStatuses.refreshEvent(EVENT_ID);
    expect(live.transitions).toEqual([{ fromStatus: SportEventStatus.IN_PROGRESS, toStatus: SportEventStatus.COMPLETED }]);

    const unstarted = service([slot('slot-1', SeasonSlotStatus.COMPLETED, [])]);
    await unstarted.slotStatuses.refreshEvent(EVENT_ID);
    expect(unstarted.transitions).toEqual([
      { fromStatus: SportEventStatus.SCHEDULED, toStatus: SportEventStatus.IN_PROGRESS },
      { fromStatus: SportEventStatus.IN_PROGRESS, toStatus: SportEventStatus.COMPLETED },
    ]);
  });

  it('leaves a draft, an event whose automatic lifecycle is off, and an event its slots would take back to scheduled where they are', async () => {
    for (const event of [
      eventOf({ status: SportEventStatus.DRAFT }),
      eventOf({ autoLifecycleEnabled: false }),
      eventOf({ status: SportEventStatus.IN_PROGRESS }),
    ]) {
      const slots = event.status === SportEventStatus.IN_PROGRESS ? [slot('slot-1', SeasonSlotStatus.SCHEDULED, [])] : [slot('slot-1', SeasonSlotStatus.IN_PROGRESS, [])];
      const { slotStatuses, eventLifecycle } = service(slots, event);
      await expect(slotStatuses.refreshEvent(EVENT_ID)).resolves.toEqual({ changedCount: 0 });
      expect(eventLifecycle.applySportEventStatusTransition).not.toHaveBeenCalled();
    }
  });

  it('leaves an event with no slots to its own status', async () => {
    const { slotStatuses, eventLifecycle } = service([]);

    await expect(slotStatuses.refreshEvent(EVENT_ID)).resolves.toEqual({ changedCount: 0 });
    expect(eventLifecycle.applySportEventStatusTransition).not.toHaveBeenCalled();
  });
});

describe('SlotStatusService.setSlotStatus', () => {
  const SET_AT = new Date('2026-11-28T06:00:00.000Z');
  const set = (slotStatuses: SlotStatusService, seasonSlotId: string, toStatus: SeasonSlotStatus) =>
    slotStatuses.setSlotStatus({ sportEventId: EVENT_ID, seasonSlotId, toStatus, actorUserId: 'admin-1' });

  it('completes a slot by hand, keeping who set it, with its follow-ups in the same write, then completes the event its slots now finish', async () => {
    const { slotStatuses, store, transitions } = service([slot('slot-1', SeasonSlotStatus.IN_PROGRESS, [MatchStatus.POSTPONED])], eventOf({ status: SportEventStatus.IN_PROGRESS }), () => SET_AT);

    await expect(set(slotStatuses, 'slot-1', SeasonSlotStatus.COMPLETED)).resolves.toEqual({ changedCount: 1 });

    expect(store.written.map(({ jobs: _jobs, ...write }) => write)).toEqual([{
      seasonSlotId: 'slot-1', from: SeasonSlotStatus.IN_PROGRESS, to: SeasonSlotStatus.COMPLETED,
      setBy: { userId: 'admin-1', at: SET_AT },
    }]);
    expect(store.written[0].jobs.map((job) => job.type)).toContain(BackgroundJobType.REFRESH_EVENT_STATUS);
    expect(transitions).toEqual([{ fromStatus: SportEventStatus.IN_PROGRESS, toStatus: SportEventStatus.COMPLETED }]);
  });

  it('cancels one slot of two and leaves the event scheduled with the other still to play, and cancels the event once both are', async () => {
    const { slotStatuses, transitions } = service([slot('slot-1', SeasonSlotStatus.SCHEDULED, []), slot('slot-2', SeasonSlotStatus.SCHEDULED, [])], undefined, () => SET_AT);

    await set(slotStatuses, 'slot-1', SeasonSlotStatus.CANCELLED);
    expect(transitions).toEqual([]);
    await set(slotStatuses, 'slot-2', SeasonSlotStatus.CANCELLED);
    expect(transitions).toEqual([{ fromStatus: SportEventStatus.SCHEDULED, toStatus: SportEventStatus.CANCELLED }]);
  });

  it('starts an event whose automatic lifecycle is off when a root admin starts its slot, as the root admin, but never moves a draft', async () => {
    const off = service([slot('slot-1', SeasonSlotStatus.SCHEDULED, [])], eventOf({ autoLifecycleEnabled: false }), () => SET_AT);
    await set(off.slotStatuses, 'slot-1', SeasonSlotStatus.IN_PROGRESS);
    expect(off.eventLifecycle.applySportEventStatusTransition).toHaveBeenCalledWith(expect.objectContaining({ toStatus: SportEventStatus.IN_PROGRESS, actor: { type: 'ROOT_ADMIN' } }));

    const draft = service([slot('slot-1', SeasonSlotStatus.SCHEDULED, [])], eventOf({ status: SportEventStatus.DRAFT }), () => SET_AT);
    await set(draft.slotStatuses, 'slot-1', SeasonSlotStatus.IN_PROGRESS);
    expect(draft.transitions).toEqual([]);
  });

  it.each([SeasonSlotStatus.IN_PROGRESS, SeasonSlotStatus.COMPLETED])('starts a scheduled test slot at the moment a root admin sets it %s: its starts move to then in the status write, with the lock refresh and go-live retiming jobs, and its locks are worked out again in the same request', async (toStatus) => {
    const test = service([{ ...slot('slot-1', SeasonSlotStatus.SCHEDULED, []), isTestData: true }], undefined, () => SET_AT);

    await set(test.slotStatuses, 'slot-1', toStatus);

    expect(test.store.written[0].startsNow).toEqual(SET_AT);
    expect(test.store.written[0].jobs.map((job) => job.type)).toEqual(expect.arrayContaining([BackgroundJobType.REFRESH_EVENT_LOCKS, BackgroundJobType.ACTIVATE_EVENT_CONTESTS]));
    expect(test.locks.refreshEventLocks).toHaveBeenCalledWith(EVENT_ID);
  });

  it('never moves a real slot\'s starts or locks when a root admin starts it, nor a test slot\'s when it is cancelled or completed after it started: the feed\'s starts lock a real slot', async () => {
    const real = service([slot('slot-1', SeasonSlotStatus.SCHEDULED, [])], undefined, () => SET_AT);
    await set(real.slotStatuses, 'slot-1', SeasonSlotStatus.IN_PROGRESS);
    expect(real.store.written[0].startsNow).toBeUndefined();
    expect(real.store.written[0].jobs.map((job) => job.type)).not.toContain(BackgroundJobType.REFRESH_EVENT_LOCKS);
    expect(real.locks.refreshEventLocks).not.toHaveBeenCalled();

    const cancelled = service([{ ...slot('slot-1', SeasonSlotStatus.SCHEDULED, []), isTestData: true }], undefined, () => SET_AT);
    await set(cancelled.slotStatuses, 'slot-1', SeasonSlotStatus.CANCELLED);
    expect(cancelled.store.written[0].startsNow).toBeUndefined();
    expect(cancelled.locks.refreshEventLocks).not.toHaveBeenCalled();

    const started = service([{ ...slot('slot-1', SeasonSlotStatus.IN_PROGRESS, []), isTestData: true }], undefined, () => SET_AT);
    await set(started.slotStatuses, 'slot-1', SeasonSlotStatus.COMPLETED);
    expect(started.store.written[0].startsNow).toBeUndefined();
    expect(started.locks.refreshEventLocks).not.toHaveBeenCalled();
  });

  it('changes nothing when the slot already has the status', async () => {
    const { slotStatuses, store, eventLifecycle } = service([slot('slot-1', SeasonSlotStatus.IN_PROGRESS, [])], undefined, () => SET_AT);

    await expect(set(slotStatuses, 'slot-1', SeasonSlotStatus.IN_PROGRESS)).resolves.toEqual({ changedCount: 0 });
    expect(store.written).toEqual([]);
    expect(eventLifecycle.applySportEventStatusTransition).not.toHaveBeenCalled();
  });

  it('refuses a slot the event does not cover with 404, and a status the slot cannot be set to now with 409', async () => {
    const { slotStatuses, store } = service([slot('slot-done', SeasonSlotStatus.COMPLETED, []), slot('slot-live', SeasonSlotStatus.IN_PROGRESS, [])], undefined, () => SET_AT);

    await expect(set(slotStatuses, 'slot-elsewhere', SeasonSlotStatus.COMPLETED)).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_FOUND', statusCode: 404 });
    await expect(set(slotStatuses, 'slot-done', SeasonSlotStatus.CANCELLED)).rejects.toMatchObject({ code: 'SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED', statusCode: 409 });
    await expect(set(slotStatuses, 'slot-live', SeasonSlotStatus.SCHEDULED)).rejects.toMatchObject({ code: 'SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED', statusCode: 409 });
    expect(store.written).toEqual([]);
  });

  it('refuses with 409, writing no follow-up, when the slot moved on elsewhere while it was set', async () => {
    const { slotStatuses, store, eventLifecycle } = service([slot('slot-1', SeasonSlotStatus.SCHEDULED, [])], undefined, () => SET_AT);
    store.movedElsewhere.add('slot-1');

    await expect(set(slotStatuses, 'slot-1', SeasonSlotStatus.IN_PROGRESS)).rejects.toMatchObject({ code: 'SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED', statusCode: 409 });
    expect(store.written).toEqual([]);
    expect(eventLifecycle.applySportEventStatusTransition).not.toHaveBeenCalled();
  });
});

describe('SlotStatusService.cancelUnplayedWeek', () => {
  it('cancels a slot no event plays and no contest covers, with its Season competition\'s refresh in the same write', async () => {
    const { slotStatuses, store } = service([]);
    store.unplayed.set('week-26', { seasonSlotId: 'week-26', sportLeagueId: 'league-1', seasonCompetitionId: 'competition-1' });

    await expect(slotStatuses.cancelUnplayedWeek('week-26')).resolves.toBe(true);

    expect(store.cancelled.map((each) => [each.seasonSlotId, each.jobs.map((job) => job.type)])).toEqual([['week-26', [BackgroundJobType.REFRESH_SEASON_COMPETITION_STATUS]]]);
  });

  it('cancels nothing for a slot an event plays, a contest covers or that is no longer scheduled, nor when it moved while this ran', async () => {
    const { slotStatuses, store } = service([]);
    store.unplayed.set('moving', { seasonSlotId: 'moving', sportLeagueId: 'league-1', seasonCompetitionId: 'competition-1' });
    store.movedElsewhere.add('moving');

    await expect(slotStatuses.cancelUnplayedWeek('covered')).resolves.toBe(false);
    await expect(slotStatuses.cancelUnplayedWeek('moving')).resolves.toBe(false);
    expect(store.cancelled).toEqual([]);
  });
});
