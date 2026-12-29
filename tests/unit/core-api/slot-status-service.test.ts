import { calledVia, viaJobHandler, viaAdmin } from '../../support/in-memory-background-jobs';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import type { EventSlotState, SeasonSlotOfSeason, SeasonSlotStatusState, SlotPlay, SlotPlayReader, SlotPlayWriter, SlotStatusRepository, SlotStatusSetBy, UnplayedSlotCandidate } from '@poolmaster/shared/db';
import {
  AdminOverrideLockScope,
  BackgroundJobType,
  CONTEST_GOES_LIVE_FROM,
  CONTEST_SETTLES_FROM,
  MatchStatus,
  ScoringFamily,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  SeasonScheduleState,
  SeasonSlotStatus,
  SportEventStatus,
  type BackgroundJobRequest,
  type ContestStatus,
  type ProviderSyncFindingRaise,
} from '@poolmaster/shared/domain';
import { SlotStatusService } from '../../../packages/core-api/src/modules/events/slot-status-service';
import { AdminSlotStatusService } from '../../../packages/core-api/src/modules/events/admin-slot-status-service';
import { EventDerivations } from '../../../packages/core-api/src/modules/events/event-derivations';
import { testDomainEvents } from '../../support/domain-events';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import { sportEventPlayOf, type WholeSportEvent } from '../../support/sport-event-reads';

const EVENT_ID = 'event-1';
/** What the contest counts answer: a start takes 2 contests of 1 league live; a finish settles 5 in 3 leagues and finishes 4 in 2. */
const GOES_LIVE = { contests: 2, leagues: 1 };
const FINISH = { settles: { contests: 5, leagues: 3 }, finishes: { contests: 4, leagues: 2 } };

/** One slot of an event as the store holds it: where it stands, and what its event has played in it. */
type StoredSlot = EventSlotState & SlotPlay;

const stateOf = ({ matchStatuses: _matches, feedFinal: _feedFinal, ...state }: StoredSlot): EventSlotState => state;
const playOf = ({ matchStatuses, feedFinal }: StoredSlot): SlotPlay => ({ matchStatuses: [...matchStatuses], feedFinal });

/** Slots in memory, with a guarded write that can be told another writer moved a slot first. */
function slotStore(slots: StoredSlot[]) {
  const written: Array<{ seasonSlotId: string; from: SeasonSlotStatus; to: SeasonSlotStatus; jobs: BackgroundJobRequest[]; setBy?: SlotStatusSetBy; startsNow?: Date }> = [];
  const movedElsewhere = new Set<string>();
  /** Slots no event plays and no contest covers, by id: the ones the feed may cancel as unplayed. */
  const unplayed = new Map<string, UnplayedSlotCandidate>();
  const cancelled: Array<{ seasonSlotId: string; cancelledAt: Date }> = [];
  /** Slots no event plays, as the root admin's move from their Season reads them (#2644). */
  const noEventPlays = new Map<string, SeasonSlotStatusState>();
  const repo: SlotStatusRepository = {
    findStates: async (seasonSlotIds) => slots.filter((slot) => seasonSlotIds.includes(slot.seasonSlotId)).map(stateOf),
    findEventSlots: async (sportEventId) => slots.filter((slot) => slot.sportEventId === sportEventId).map(stateOf),
    findSlots: async (asked) => slots.filter((slot) => asked.some((each) => each.sportEventId === slot.sportEventId && each.seasonSlotId === slot.seasonSlotId)).map(stateOf),
    findStatus: async (seasonSlotId) => slots.find((each) => each.seasonSlotId === seasonSlotId)?.status ?? null,
    findSeasonSlot: async (seasonSlotId) => {
      const slot = slots.find((each) => each.seasonSlotId === seasonSlotId);
      if (slot !== undefined) return { seasonSlotId, sportLeagueId: slot.sportLeagueId, sportLeagueSeasonId: slot.sportLeagueSeasonId, seasonCompetitionId: slot.seasonCompetitionId, status: slot.status, isTestData: slot.isTestData, seasonScheduleState: null };
      const lone = noEventPlays.get(seasonSlotId);
      return lone === undefined ? null : { ...lone };
    },
    findUnplayedCandidate: async (seasonSlotId) => unplayed.get(seasonSlotId) ?? null,
    cancelUnplayed: async (seasonSlotId, cancelledAt) => {
      if (!unplayed.has(seasonSlotId) || movedElsewhere.has(seasonSlotId)) return false;
      unplayed.delete(seasonSlotId);
      cancelled.push({ seasonSlotId, cancelledAt });
      return true;
    },
    // Guarded by the move's `from`, as the adapter is; `from` here is the status the slot moved from.
    moveStatus: async (seasonSlotId, { from: froms, to, setBy, startsNow }, jobs) => {
      const slot = slots.find((each) => each.seasonSlotId === seasonSlotId) ?? noEventPlays.get(seasonSlotId);
      if (!slot || !(froms as readonly SeasonSlotStatus[]).includes(slot.status) || movedElsewhere.has(seasonSlotId)) return false;
      const from = slot.status;
      slot.status = to;
      written.push({ seasonSlotId, from, to, jobs: [...jobs], ...(setBy && { setBy }), ...(startsNow && { startsNow }) });
      return true;
    },
  };
  const plays: Pick<SlotPlayReader, 'findOfEvents' | 'findOfSlot' | 'findEventIdOnSlot'> = {
    findOfEvents: async (sportEventIds) => slots.filter((slot) => sportEventIds.includes(slot.sportEventId)).map((slot) => ({ sportEventId: slot.sportEventId, seasonSlotId: slot.seasonSlotId, ...playOf(slot) })),
    findOfSlot: async (key) => {
      const slot = slots.find((each) => each.sportEventId === key.sportEventId && each.seasonSlotId === key.seasonSlotId);
      return slot === undefined ? null : playOf(slot);
    },
    findEventIdOnSlot: async (seasonSlotId) => slots.find((each) => each.seasonSlotId === seasonSlotId)?.sportEventId ?? null,
  };
  /** The test slots whose play was started now, and when (#3078). */
  const playsStarted: Array<{ seasonSlotId: string; startsNow: Date }> = [];
  const playWriter: Pick<SlotPlayWriter, 'startPlayNow'> = { startPlayNow: async ({ seasonSlotId }, startsNow) => { playsStarted.push({ seasonSlotId, startsNow }); } };
  return { repo, plays, playWriter, playsStarted, written, movedElsewhere, unplayed, noEventPlays, cancelled };
}

const slot = (seasonSlotId: string, status: SeasonSlotStatus, matchStatuses: MatchStatus[], feedFinal = false): StoredSlot => ({ sportEventId: EVENT_ID, seasonSlotId, sportLeagueSeasonId: 'season-1', seasonCompetitionId: 'competition-1', sportLeagueId: 'league-1', isTestData: false, status, matchStatuses, feedFinal });

function eventOf(overrides: Partial<WholeSportEvent> = {}) {
  return { id: EVENT_ID, status: SportEventStatus.SCHEDULED, autoLifecycleEnabled: true, scoringFamily: ScoringFamily.HEAD_TO_HEAD, ...overrides } as WholeSportEvent;
}

function service(slots: StoredSlot[], event: WholeSportEvent | null = eventOf(), now: () => Date = () => new Date(), otherEvents: readonly WholeSportEvent[] = []) {
  const store = slotStore(slots);
  const transitions: Array<{ fromStatus?: SportEventStatus; toStatus: SportEventStatus }> = [];
  let current = event;
  const eventLifecycle = {
    applySportEventStatusTransition: jest.fn(async (input: { sportEventId: string; toStatus: SportEventStatus; fromStatus?: SportEventStatus }) => {
      transitions.push({ fromStatus: input.fromStatus, toStatus: input.toStatus });
      current = current && { ...current, status: input.toStatus };
      return { sportEvent: current as WholeSportEvent, fromStatus: input.fromStatus ?? SportEventStatus.SCHEDULED, toStatus: input.toStatus };
    }),
  };
  const findings = { raise: jest.fn(async (_raises: readonly ProviderSyncFindingRaise[]) => undefined) };
  const locks = {
    refreshHeldEventLocks: jest.fn(async (_sportEventIds: readonly string[], _created: readonly string[]) => ({ changedCount: 1 })),
    refreshHeldSlotLocks: jest.fn(async (_sportEventId: string, _seasonSlotId: string) => ({ changedCount: 1 })),
  };
  const competitions = {
    refreshOfEvents: jest.fn(async (_events: ReadonlyArray<Pick<WholeSportEvent, 'id' | 'slotDefinitions'>>, _movedCompetitionIds: readonly string[]) => undefined),
    refreshCompetition: jest.fn(async (_seasonCompetitionId: string) => undefined),
  };
  const tiebreakers = {
    refreshHeld: jest.fn(async (_sportEventIds: readonly string[], _options?: { recordsResults?: boolean }) => ({ changedCount: 0, replacedCount: 0, changedEventIds: [] as string[] })),
    refreshHeldSlot: jest.fn(async (_sportEventId: string, _seasonSlotId: string) => ({ changedCount: 0, replacedCount: 0, changedEventIds: [] as string[] })),
  };
  const contests = {
    countCoveringSeasonSlot: jest.fn(async (_slot: SeasonSlotOfSeason, _statuses: readonly ContestStatus[]) => GOES_LIVE),
    countFinishingWithSeasonSlot: jest.fn(async (_slot: SeasonSlotOfSeason, _statuses: readonly ContestStatus[]) => FINISH),
  };
  const slotStatuses = calledVia(new SlotStatusService({
    now,
    slots: store.repo,
    slotPlays: store.plays,
    sportEvents: { findPlays: async (ids) => [...(current === null ? [] : [current]), ...otherEvents].filter((each) => ids.includes(each.id)).map(sportEventPlayOf) },
    eventLifecycle,
    domainEvents: testDomainEvents(),
    findings,
    competitions,
    unitOfWork: passThroughUnitOfWork,
  }), viaJobHandler);
  // The one derivation, over this slot status service, as the app wires it (#3389).
  const derivations = new EventDerivations({
    dates: { refreshFromGames: async () => ({ changedCount: 0 }) },
    locks,
    tiebreakers,
    slotStatuses,
    competitions,
    results: { record: async () => 0 },
    schedule: { markScheduleChanged: async () => undefined },
    scopeLocks: { lockEach: async () => undefined },
    unitOfWork: passThroughUnitOfWork,
  });
  const scopeLocks = { lock: jest.fn(async () => undefined) };
  const admin = calledVia(new AdminSlotStatusService({
    years: OPEN_CHAMPIONSHIP_YEARS,
    now,
    slots: store.repo,
    slotPlays: store.plays,
    slotPlayWriter: store.playWriter,
    contests,
    sportEvents: { findPlay: async () => (current === null ? null : sportEventPlayOf(current)) },
    domainEvents: testDomainEvents(),
    derivations,
    competitions,
    scopeLocks,
  }), viaAdmin());
  return { slotStatuses, admin, store, transitions, eventLifecycle, findings, locks, tiebreakers, contests, competitions, scopeLocks };
}

describe('SlotStatusService.refreshSlots', () => {
  it('moves each slot its Matches have moved, queuing no refresh of its event or competition but the event pages\' clear, answers the competitions of the slots it moved, and leaves the rest alone', async () => {
    const { slotStatuses, store } = service([
      slot('slot-started', SeasonSlotStatus.SCHEDULED, [MatchStatus.IN_PROGRESS, MatchStatus.SCHEDULED]),
      slot('slot-waiting', SeasonSlotStatus.SCHEDULED, [MatchStatus.SCHEDULED]),
    ]);

    await expect(slotStatuses.refreshSlots([EVENT_ID])).resolves.toMatchObject({ changedCount: 1, movedCompetitionIds: ['competition-1'] });

    expect(store.written).toEqual([{
      seasonSlotId: 'slot-started',
      from: SeasonSlotStatus.SCHEDULED,
      to: SeasonSlotStatus.IN_PROGRESS,
      // The event pages' clear alone (#3884): a page shows whether the slot's offer still opens.
      jobs: [expect.objectContaining({ type: BackgroundJobType.CLEAR_EVENT_PAGES })],
    }]);
  });

  it('reads no event the caller holds as its write left it, moving that event\'s slots by the held event; an event it does not hold is read', async () => {
    const held = eventOf();
    const other = eventOf({ id: 'event-other' });
    const { slotStatuses, store } = service([slot('slot-started', SeasonSlotStatus.SCHEDULED, [MatchStatus.IN_PROGRESS])], null, () => new Date(), [other]);

    const refreshed = await slotStatuses.refreshSlots([EVENT_ID, other.id], [sportEventPlayOf(held)]);

    expect(refreshed.events.map((event) => event.id)).toEqual([EVENT_ID, other.id]);
    expect(store.written.map((write) => write.seasonSlotId)).toEqual(['slot-started']);
  });

  it('completes a slot by its event\'s scoring family: a golf slot whose rounds are all complete waits for the feed\'s final call', async () => {
    const golf = service([slot('slot-golf', SeasonSlotStatus.IN_PROGRESS, [MatchStatus.COMPLETED, MatchStatus.COMPLETED])], eventOf({ scoringFamily: ScoringFamily.STROKE_PLAY }));
    await expect(golf.slotStatuses.refreshSlots([EVENT_ID])).resolves.toMatchObject({ changedCount: 0, movedCompetitionIds: [] });

    const called = service([slot('slot-golf', SeasonSlotStatus.IN_PROGRESS, [MatchStatus.COMPLETED, MatchStatus.COMPLETED], true)], eventOf({ scoringFamily: ScoringFamily.STROKE_PLAY }));
    await called.slotStatuses.refreshSlots([EVENT_ID]);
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

    await expect(slotStatuses.refreshSlots([EVENT_ID])).resolves.toMatchObject({ changedCount: 0, movedCompetitionIds: [] });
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
    await teams.slotStatuses.refreshSlots([EVENT_ID]);
    expect(teams.findings.raise).not.toHaveBeenCalled();

    const golf = service([slot('slot-golf', SeasonSlotStatus.COMPLETED, [MatchStatus.COMPLETED], true)], eventOf({ scoringFamily: ScoringFamily.STROKE_PLAY }));
    await golf.slotStatuses.refreshSlots([EVENT_ID]);
    expect(golf.findings.raise).not.toHaveBeenCalled();
  });

  it('raises the late-change finding when the feed takes back a golf tournament\'s final call after its slot completed', async () => {
    const { slotStatuses, findings } = service([slot('slot-golf', SeasonSlotStatus.COMPLETED, [MatchStatus.COMPLETED], false)], eventOf({ scoringFamily: ScoringFamily.STROKE_PLAY }));

    await slotStatuses.refreshSlots([EVENT_ID]);

    expect(findings.raise).toHaveBeenCalledTimes(1);
  });

  it('leaves every slot of an event a root admin just moved by hand as it stands, the set one though its Matches would move it, moves the event by them, and answers the set slot\'s competition (#3389)', async () => {
    const slots = [
      slot('slot-set', SeasonSlotStatus.IN_PROGRESS, [MatchStatus.SCHEDULED]),
      { ...slot('slot-other', SeasonSlotStatus.SCHEDULED, [MatchStatus.COMPLETED]), seasonCompetitionId: 'competition-2' },
    ];
    const { slotStatuses, store, transitions } = service(slots);
    const readSlots = jest.spyOn(store.plays, 'findOfEvents');

    const refreshed = await slotStatuses.refreshSlots([EVENT_ID], [], [{ sportEventId: EVENT_ID, seasonSlotId: 'slot-set', slots }]);
    await refreshed.followEvents();

    expect(store.written).toEqual([]);
    expect(readSlots).not.toHaveBeenCalled();
    expect(refreshed.movedCompetitionIds).toEqual(['competition-1']);
    expect(transitions).toEqual([{ fromStatus: SportEventStatus.SCHEDULED, toStatus: SportEventStatus.IN_PROGRESS }]);
  });

  it('takes a slot started by hand whose Matches have not started back to SCHEDULED on a refresh that names no admin move, as only its Matches keep a slot started (#3389)', async () => {
    const { slotStatuses, store } = service([slot('slot-1', SeasonSlotStatus.IN_PROGRESS, [MatchStatus.SCHEDULED])]);

    await slotStatuses.refreshSlots([EVENT_ID]);

    expect(store.written.map(({ seasonSlotId, from, to }) => ({ seasonSlotId, from, to }))).toEqual([{ seasonSlotId: 'slot-1', from: SeasonSlotStatus.IN_PROGRESS, to: SeasonSlotStatus.SCHEDULED }]);
  });

  it('moves an event whose automatic lifecycle is off by a slot a root admin just set, as the root admin, leaving its other slots unread by their Matches (#3389)', async () => {
    const slots = [slot('slot-set', SeasonSlotStatus.IN_PROGRESS, []), slot('slot-other', SeasonSlotStatus.SCHEDULED, [MatchStatus.COMPLETED])];
    const { slotStatuses, store, eventLifecycle } = service(slots, eventOf({ autoLifecycleEnabled: false }));

    await (await slotStatuses.refreshSlots([EVENT_ID], [], [{ sportEventId: EVENT_ID, seasonSlotId: 'slot-set', slots }])).followEvents();

    expect(store.written).toEqual([]);
    expect(eventLifecycle.applySportEventStatusTransition).toHaveBeenCalledWith(expect.objectContaining({ toStatus: SportEventStatus.IN_PROGRESS, actor: { type: 'ROOT_ADMIN' } }));
  });

  it('holds every slot of an event whose automatic lifecycle is off, however its Matches moved: a root admin moves them by hand', async () => {
    const { slotStatuses, store } = service([slot('slot-1', SeasonSlotStatus.SCHEDULED, [MatchStatus.COMPLETED])], eventOf({ autoLifecycleEnabled: false }));

    await expect(slotStatuses.refreshSlots([EVENT_ID])).resolves.toMatchObject({ changedCount: 0, movedCompetitionIds: [] });
    expect(store.written).toEqual([]);
  });

  it('counts no move a concurrent refresh already made, and refreshes nothing for an event that is gone', async () => {
    const raced = service([slot('slot-1', SeasonSlotStatus.SCHEDULED, [MatchStatus.IN_PROGRESS])]);
    raced.store.movedElsewhere.add('slot-1');
    await expect(raced.slotStatuses.refreshSlots([EVENT_ID])).resolves.toMatchObject({ changedCount: 0, movedCompetitionIds: [] });

    const gone = service([slot('slot-1', SeasonSlotStatus.SCHEDULED, [MatchStatus.IN_PROGRESS])], null);
    await expect(gone.slotStatuses.refreshSlots([EVENT_ID])).resolves.toMatchObject({ changedCount: 0, movedCompetitionIds: [] });
    expect(gone.store.written).toEqual([]);
  });
});

describe('SlotStatusService.refreshSlots over several events', () => {
  it('reads the slots of every event with its lifecycle on in one read, moves each event\'s own slots by its own scoring family, then each event by its own slots, leaving an event whose lifecycle is off unread', async () => {
    const other = eventOf({ id: 'event-2' });
    const held = eventOf({ id: 'event-held', autoLifecycleEnabled: false });
    const { slotStatuses, store, transitions } = service([
      slot('slot-1', SeasonSlotStatus.SCHEDULED, [MatchStatus.IN_PROGRESS]),
      { ...slot('slot-2', SeasonSlotStatus.SCHEDULED, [MatchStatus.SCHEDULED]), sportEventId: 'event-2' },
      { ...slot('slot-held', SeasonSlotStatus.SCHEDULED, [MatchStatus.IN_PROGRESS]), sportEventId: 'event-held' },
    ], eventOf(), () => new Date(), [other, held]);
    const reads = jest.spyOn(store.plays, 'findOfEvents');

    const refreshed = await slotStatuses.refreshSlots([EVENT_ID, 'event-2', 'event-held']);

    expect(reads).toHaveBeenCalledTimes(1);
    expect(reads).toHaveBeenCalledWith([EVENT_ID, 'event-2']);
    expect(refreshed).toMatchObject({ changedCount: 1, movedCompetitionIds: ['competition-1'] });
    expect(refreshed.events.map((each) => each.id)).toEqual([EVENT_ID, 'event-2', 'event-held']);
    expect(store.written.map((write) => write.seasonSlotId)).toEqual(['slot-1']);
    await expect(refreshed.followEvents()).resolves.toEqual({ changedCount: 1 });
    expect(transitions).toEqual([{ fromStatus: SportEventStatus.SCHEDULED, toStatus: SportEventStatus.IN_PROGRESS }]);
  });
});

describe('SlotStatusService.refreshSlots followEvents', () => {
  /** Refreshes the event's slots, which the slots given leave where they are, then follows them. */
  const followEvent = async (slotStatuses: SlotStatusService) => (await slotStatuses.refreshSlots([EVENT_ID])).followEvents();

  it('starts a scheduled event once any of its slots has started, through the event lifecycle, as the system', async () => {
    const { slotStatuses, eventLifecycle } = service([slot('slot-1', SeasonSlotStatus.IN_PROGRESS, [MatchStatus.IN_PROGRESS]), slot('slot-2', SeasonSlotStatus.SCHEDULED, [])]);

    await expect(followEvent(slotStatuses)).resolves.toEqual({ changedCount: 1 });
    expect(eventLifecycle.applySportEventStatusTransition).toHaveBeenCalledWith({
      sportEventId: EVENT_ID, fromStatus: SportEventStatus.SCHEDULED, toStatus: SportEventStatus.IN_PROGRESS, actor: { type: 'SYSTEM' },
    });
  });

  it('completes an in-progress event once every slot is complete, and walks a scheduled one through in progress first', async () => {
    const live = service([slot('slot-1', SeasonSlotStatus.COMPLETED, [])], eventOf({ status: SportEventStatus.IN_PROGRESS }));
    await followEvent(live.slotStatuses);
    expect(live.transitions).toEqual([{ fromStatus: SportEventStatus.IN_PROGRESS, toStatus: SportEventStatus.COMPLETED }]);

    const unstarted = service([slot('slot-1', SeasonSlotStatus.COMPLETED, [])]);
    await followEvent(unstarted.slotStatuses);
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
      await expect(followEvent(slotStatuses)).resolves.toEqual({ changedCount: 0 });
      expect(eventLifecycle.applySportEventStatusTransition).not.toHaveBeenCalled();
    }
  });

  it('leaves an event with no slots to its own status', async () => {
    const { slotStatuses, eventLifecycle } = service([]);

    await expect(followEvent(slotStatuses)).resolves.toEqual({ changedCount: 0 });
    expect(eventLifecycle.applySportEventStatusTransition).not.toHaveBeenCalled();
  });
});

describe('AdminSlotStatusService.setSlotStatus', () => {
  const SET_AT = new Date('2026-11-28T06:00:00.000Z');
  const set = (admin: AdminSlotStatusService, seasonSlotId: string, toStatus: SeasonSlotStatus) =>
    admin.setSlotStatus({ sportEventId: EVENT_ID, seasonSlotId, toStatus, actorUserId: 'admin-1' });

  it('completes a slot by hand, keeping who set it, with its follow-ups in the same write, then completes the event its slots now finish and refreshes the slot\'s competition in the same request', async () => {
    const { admin, store, transitions, competitions } = service([slot('slot-1', SeasonSlotStatus.IN_PROGRESS, [MatchStatus.POSTPONED])], eventOf({ status: SportEventStatus.IN_PROGRESS }), () => SET_AT);

    await expect(set(admin, 'slot-1', SeasonSlotStatus.COMPLETED)).resolves.toMatchObject({ changedCount: 1 });

    expect(store.written.map(({ jobs: _jobs, ...write }) => write)).toEqual([{
      seasonSlotId: 'slot-1', from: SeasonSlotStatus.IN_PROGRESS, to: SeasonSlotStatus.COMPLETED,
      setBy: { userId: 'admin-1', at: SET_AT },
    }]);
    expect(transitions).toEqual([{ fromStatus: SportEventStatus.IN_PROGRESS, toStatus: SportEventStatus.COMPLETED }]);
    expect(competitions.refreshOfEvents).toHaveBeenCalledWith([expect.objectContaining({ id: EVENT_ID })], ['competition-1']);
  });

  it('takes the event\'s row lock before it reads or writes the slot, so it never holds the slot while waiting on a lock refresh that holds the event (#3080)', async () => {
    const { admin, store, scopeLocks } = service([slot('slot-1', SeasonSlotStatus.IN_PROGRESS, [MatchStatus.COMPLETED])], eventOf({ status: SportEventStatus.IN_PROGRESS }), () => SET_AT);
    let writtenWhenLocked: number | null = null;
    scopeLocks.lock.mockImplementation(async () => { writtenWhenLocked = store.written.length; });

    await set(admin, 'slot-1', SeasonSlotStatus.COMPLETED);

    expect(scopeLocks.lock).toHaveBeenCalledWith({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId: EVENT_ID });
    expect(writtenWhenLocked).toBe(0);
    expect(store.written).toHaveLength(1);
  });

  it('cancels one slot of two and leaves the event scheduled with the other still to play, and cancels the event once both are', async () => {
    const { admin, transitions } = service([slot('slot-1', SeasonSlotStatus.SCHEDULED, []), slot('slot-2', SeasonSlotStatus.SCHEDULED, [])], undefined, () => SET_AT);

    await set(admin, 'slot-1', SeasonSlotStatus.CANCELLED);
    expect(transitions).toEqual([]);
    await set(admin, 'slot-2', SeasonSlotStatus.CANCELLED);
    expect(transitions).toEqual([{ fromStatus: SportEventStatus.SCHEDULED, toStatus: SportEventStatus.CANCELLED }]);
  });

  it('starts a slot whose Matches have not started by hand and derives through the one derivation, which keeps the slot started and starts the event (#3389)', async () => {
    const { admin, store, transitions, slotStatuses } = service([slot('slot-1', SeasonSlotStatus.SCHEDULED, [MatchStatus.SCHEDULED])], undefined, () => SET_AT);
    const refreshSlots = jest.spyOn(slotStatuses, 'refreshSlots');

    await set(admin, 'slot-1', SeasonSlotStatus.IN_PROGRESS);

    expect(refreshSlots).toHaveBeenCalledWith([EVENT_ID], [expect.objectContaining({ id: EVENT_ID })], [expect.objectContaining({ sportEventId: EVENT_ID, seasonSlotId: 'slot-1', slots: [expect.objectContaining({ seasonSlotId: 'slot-1', status: SeasonSlotStatus.IN_PROGRESS })] })]);
    expect(store.written.map(({ seasonSlotId, to }) => ({ seasonSlotId, to }))).toEqual([{ seasonSlotId: 'slot-1', to: SeasonSlotStatus.IN_PROGRESS }]);
    expect(transitions).toEqual([{ fromStatus: SportEventStatus.SCHEDULED, toStatus: SportEventStatus.IN_PROGRESS }]);
  });

  it('starts an event whose automatic lifecycle is off when a root admin starts its slot, as the root admin, but never moves a draft', async () => {
    const off = service([slot('slot-1', SeasonSlotStatus.SCHEDULED, [])], eventOf({ autoLifecycleEnabled: false }), () => SET_AT);
    await set(off.admin, 'slot-1', SeasonSlotStatus.IN_PROGRESS);
    expect(off.eventLifecycle.applySportEventStatusTransition).toHaveBeenCalledWith(expect.objectContaining({ toStatus: SportEventStatus.IN_PROGRESS, actor: { type: 'ROOT_ADMIN' } }));

    const draft = service([slot('slot-1', SeasonSlotStatus.SCHEDULED, [])], eventOf({ status: SportEventStatus.DRAFT }), () => SET_AT);
    await set(draft.admin, 'slot-1', SeasonSlotStatus.IN_PROGRESS);
    expect(draft.transitions).toEqual([]);
  });

  it.each([SeasonSlotStatus.IN_PROGRESS, SeasonSlotStatus.COMPLETED])('starts a scheduled test slot at the moment a root admin sets it %s: its starts move to then in the status write, and its locks (which re-time go-live) and tiebreaker games are worked out again in the same unit of work', async (toStatus) => {
    const test = service([{ ...slot('slot-1', SeasonSlotStatus.SCHEDULED, []), isTestData: true }], undefined, () => SET_AT);

    await set(test.admin, 'slot-1', toStatus);

    expect(test.store.written[0].startsNow).toEqual(SET_AT);
    expect(test.store.playsStarted.map((each) => each.startsNow)).toEqual([SET_AT]);
    expect(test.store.written[0].jobs.map((job) => job.type)).not.toContain(BackgroundJobType.REFRESH_EVENT_LOCKS);
    expect(test.locks.refreshHeldSlotLocks).toHaveBeenCalledWith(EVENT_ID, 'slot-1');
    expect(test.tiebreakers.refreshHeldSlot).toHaveBeenCalledWith(EVENT_ID, 'slot-1');
    expect(test.locks.refreshHeldEventLocks).not.toHaveBeenCalled();
    expect(test.tiebreakers.refreshHeld).not.toHaveBeenCalled();
  });

  it('never moves a real slot\'s starts or locks when a root admin starts it, nor a test slot\'s when it is cancelled or completed after it started: the feed\'s starts lock a real slot', async () => {
    const real = service([slot('slot-1', SeasonSlotStatus.SCHEDULED, [])], undefined, () => SET_AT);
    await set(real.admin, 'slot-1', SeasonSlotStatus.IN_PROGRESS);
    expect(real.store.written[0].startsNow).toBeUndefined();
    expect(real.store.playsStarted).toEqual([]);
    expect(real.store.written[0].jobs.map((job) => job.type)).not.toContain(BackgroundJobType.REFRESH_EVENT_LOCKS);
    expect(real.locks.refreshHeldSlotLocks).not.toHaveBeenCalled();
    expect(real.locks.refreshHeldEventLocks).not.toHaveBeenCalled();

    const cancelled = service([{ ...slot('slot-1', SeasonSlotStatus.SCHEDULED, []), isTestData: true }], undefined, () => SET_AT);
    await set(cancelled.admin, 'slot-1', SeasonSlotStatus.CANCELLED);
    expect(cancelled.store.written[0].startsNow).toBeUndefined();
    expect(cancelled.locks.refreshHeldSlotLocks).not.toHaveBeenCalled();
    expect(cancelled.locks.refreshHeldEventLocks).not.toHaveBeenCalled();

    const started = service([{ ...slot('slot-1', SeasonSlotStatus.IN_PROGRESS, []), isTestData: true }], undefined, () => SET_AT);
    await set(started.admin, 'slot-1', SeasonSlotStatus.COMPLETED);
    expect(started.store.written[0].startsNow).toBeUndefined();
    expect(started.locks.refreshHeldSlotLocks).not.toHaveBeenCalled();
    expect(started.locks.refreshHeldEventLocks).not.toHaveBeenCalled();
  });

  it('changes nothing when the slot already has the status', async () => {
    const { admin, store, eventLifecycle } = service([slot('slot-1', SeasonSlotStatus.IN_PROGRESS, [])], undefined, () => SET_AT);

    await expect(set(admin, 'slot-1', SeasonSlotStatus.IN_PROGRESS)).resolves.toEqual({ changedCount: 0, consequence: null });
    expect(store.written).toEqual([]);
    expect(eventLifecycle.applySportEventStatusTransition).not.toHaveBeenCalled();
  });

  it('refuses a slot the event does not cover with 404, and a status the slot cannot be set to now with 409', async () => {
    const { admin, store } = service([slot('slot-done', SeasonSlotStatus.COMPLETED, []), slot('slot-live', SeasonSlotStatus.IN_PROGRESS, [])], undefined, () => SET_AT);

    await expect(set(admin, 'slot-elsewhere', SeasonSlotStatus.COMPLETED)).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_FOUND', statusCode: 404 });
    await expect(set(admin, 'slot-done', SeasonSlotStatus.CANCELLED)).rejects.toMatchObject({ code: 'SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED', statusCode: 409 });
    await expect(set(admin, 'slot-live', SeasonSlotStatus.SCHEDULED)).rejects.toMatchObject({ code: 'SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED', statusCode: 409 });
    expect(store.written).toEqual([]);
  });

  it('refuses with 409, writing no follow-up, when the slot moved on elsewhere while it was set', async () => {
    const { admin, store, eventLifecycle } = service([slot('slot-1', SeasonSlotStatus.SCHEDULED, [])], undefined, () => SET_AT);
    store.movedElsewhere.add('slot-1');

    await expect(set(admin, 'slot-1', SeasonSlotStatus.IN_PROGRESS)).rejects.toMatchObject({ code: 'SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED', statusCode: 409 });
    expect(store.written).toEqual([]);
    expect(eventLifecycle.applySportEventStatusTransition).not.toHaveBeenCalled();
  });
});

describe('AdminSlotStatusService.statusMoves: what each move of a slot by hand will do', () => {
  const live = (...matchStatuses: MatchStatus[]) => slot('slot-1', SeasonSlotStatus.IN_PROGRESS, matchStatuses);

  it('offers a scheduled real slot its start, which takes no contest live and is counted for none, then its completion and its cancellation with the contests a finish reaches, counted once for both', async () => {
    const { admin, contests } = service([slot('slot-1', SeasonSlotStatus.SCHEDULED, [MatchStatus.SCHEDULED, MatchStatus.COMPLETED]), slot('slot-2', SeasonSlotStatus.SCHEDULED, [])]);

    await expect(admin.statusMoves(EVENT_ID, 'slot-1')).resolves.toEqual([
      { toStatus: SeasonSlotStatus.IN_PROGRESS, startsNow: false, goesLive: { contests: 0, leagues: 0 }, eventBecomes: SportEventStatus.IN_PROGRESS, undoable: false },
      { toStatus: SeasonSlotStatus.COMPLETED, resultsFinal: false, matches: 2, matchesNotDecided: 1, ...FINISH, eventMayStillBeMade: false, eventBecomes: SportEventStatus.IN_PROGRESS, undoable: false },
      { toStatus: SeasonSlotStatus.CANCELLED, ...FINISH, eventMayStillBeMade: false, eventBecomes: null, undoable: false },
    ]);
    expect(contests.countCoveringSeasonSlot).not.toHaveBeenCalled();
    expect(contests.countFinishingWithSeasonSlot.mock.calls).toEqual([[expect.objectContaining({ seasonSlotId: 'slot-1', sportLeagueSeasonId: 'season-1' }), CONTEST_SETTLES_FROM]]);
  });

  it('tells a scheduled test slot\'s start it starts now and takes its open contests live', async () => {
    const { admin, contests } = service([{ ...slot('slot-1', SeasonSlotStatus.SCHEDULED, []), isTestData: true }]);

    const [start] = await admin.statusMoves(EVENT_ID, 'slot-1');

    expect(start).toEqual({ toStatus: SeasonSlotStatus.IN_PROGRESS, startsNow: true, goesLive: GOES_LIVE, eventBecomes: SportEventStatus.IN_PROGRESS, undoable: false });
    expect(contests.countCoveringSeasonSlot.mock.calls).toEqual([[expect.objectContaining({ seasonSlotId: 'slot-1', sportLeagueSeasonId: 'season-1' }), CONTEST_GOES_LIVE_FROM]]);
  });

  it('says a completion\'s results are final when every Match is decided, and for a stroke-play slot only once the feed called it final', async () => {
    const decided = service([live(MatchStatus.COMPLETED, MatchStatus.COMPLETED)], eventOf({ status: SportEventStatus.IN_PROGRESS }));
    await expect(decided.admin.statusMoves(EVENT_ID, 'slot-1')).resolves.toEqual([
      { toStatus: SeasonSlotStatus.COMPLETED, resultsFinal: true, matches: 2, matchesNotDecided: 0, ...FINISH, eventMayStillBeMade: false, eventBecomes: SportEventStatus.COMPLETED, undoable: false },
      { toStatus: SeasonSlotStatus.CANCELLED, ...FINISH, eventMayStillBeMade: false, eventBecomes: SportEventStatus.CANCELLED, undoable: false },
    ]);

    const strokePlay = eventOf({ status: SportEventStatus.IN_PROGRESS, scoringFamily: ScoringFamily.STROKE_PLAY });
    const notCalled = service([live(MatchStatus.COMPLETED)], strokePlay);
    await expect(notCalled.admin.statusMoves(EVENT_ID, 'slot-1')).resolves.toEqual(expect.arrayContaining([expect.objectContaining({ toStatus: SeasonSlotStatus.COMPLETED, resultsFinal: false, matchesNotDecided: 0 })]));
    const called = service([{ ...live(MatchStatus.COMPLETED), feedFinal: true }], strokePlay);
    await expect(called.admin.statusMoves(EVENT_ID, 'slot-1')).resolves.toEqual(expect.arrayContaining([expect.objectContaining({ toStatus: SeasonSlotStatus.COMPLETED, resultsFinal: true })]));
  });

  it('says an event its slots finish before it started becomes completed, and a draft stays where it is', async () => {
    const scheduled = service([slot('slot-1', SeasonSlotStatus.SCHEDULED, [])]);
    await expect(scheduled.admin.statusMoves(EVENT_ID, 'slot-1')).resolves.toEqual(expect.arrayContaining([expect.objectContaining({ toStatus: SeasonSlotStatus.COMPLETED, eventBecomes: SportEventStatus.COMPLETED })]));

    const draft = service([slot('slot-1', SeasonSlotStatus.SCHEDULED, [])], eventOf({ status: SportEventStatus.DRAFT }));
    expect((await draft.admin.statusMoves(EVENT_ID, 'slot-1')).map((move) => move.eventBecomes)).toEqual([null, null, null]);
  });

  it('offers a slot that is over no move and counts nothing, and refuses an unknown event and a slot the event does not cover with 404', async () => {
    const over = service([slot('slot-1', SeasonSlotStatus.COMPLETED, [])]);
    await expect(over.admin.statusMoves(EVENT_ID, 'slot-1')).resolves.toEqual([]);
    expect(over.contests.countFinishingWithSeasonSlot).not.toHaveBeenCalled();

    await expect(over.admin.statusMoves(EVENT_ID, 'slot-elsewhere')).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_FOUND', statusCode: 404 });
    await expect(service([], null).admin.statusMoves(EVENT_ID, 'slot-1')).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', statusCode: 404 });
  });

  it.each([SeasonSlotStatus.IN_PROGRESS, SeasonSlotStatus.COMPLETED, SeasonSlotStatus.CANCELLED])('the move to %s answers the consequence the read offered for it, counted after the status write', async (toStatus) => {
    const slots = () => [{ ...slot('slot-1', SeasonSlotStatus.SCHEDULED, [MatchStatus.SCHEDULED]), isTestData: true }, slot('slot-2', SeasonSlotStatus.SCHEDULED, [])];
    const offered = (await service(slots()).admin.statusMoves(EVENT_ID, 'slot-1')).find((move) => move.toStatus === toStatus);
    const moved = service(slots());
    const counted: number[] = [];
    moved.contests.countCoveringSeasonSlot.mockImplementation(async () => { counted.push(moved.store.written.length); return GOES_LIVE; });
    moved.contests.countFinishingWithSeasonSlot.mockImplementation(async () => { counted.push(moved.store.written.length); return FINISH; });

    const answered = await moved.admin.setSlotStatus({ sportEventId: EVENT_ID, seasonSlotId: 'slot-1', toStatus, actorUserId: 'admin-1' });

    expect(offered).toBeDefined();
    expect(answered).toEqual({ changedCount: 1, consequence: offered });
    expect(counted).toEqual([1]);
  });
});

describe('AdminSlotStatusService for a Season slot no event plays (#2644)', () => {
  const SET_AT = new Date('2026-11-28T06:00:00.000Z');
  const WHERE = { sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1', seasonSlotId: 'lone-1' };
  /** The service with one real slot of the Season that no event plays, in `status`. */
  function withLoneSlot(status: SeasonSlotStatus = SeasonSlotStatus.SCHEDULED, seasonScheduleState: SeasonScheduleState | null = null) {
    const built = service([slot('slot-1', SeasonSlotStatus.SCHEDULED, [])], undefined, () => SET_AT);
    built.store.noEventPlays.set('lone-1', { seasonSlotId: 'lone-1', sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1', seasonCompetitionId: 'competition-2', status, isTestData: false, seasonScheduleState });
    return built;
  }
  const set = (admin: AdminSlotStatusService, toStatus: SeasonSlotStatus, where: typeof WHERE = WHERE) =>
    admin.setUnplayedSlotStatus({ ...where, toStatus, actorUserId: 'admin-1' });

  it('offers a scheduled slot no event plays only its completion and its cancellation, never its start, each with the contests its finish reaches and no event to move', async () => {
    const { admin, contests } = withLoneSlot();

    await expect(admin.unplayedSlotMoves(WHERE)).resolves.toEqual([
      { toStatus: SeasonSlotStatus.COMPLETED, resultsFinal: false, matches: 0, matchesNotDecided: 0, ...FINISH, eventMayStillBeMade: true, eventBecomes: null, undoable: false },
      { toStatus: SeasonSlotStatus.CANCELLED, ...FINISH, eventMayStillBeMade: true, eventBecomes: null, undoable: false },
    ]);
    expect(contests.countFinishingWithSeasonSlot.mock.calls).toEqual([[expect.objectContaining({ seasonSlotId: 'lone-1', sportLeagueSeasonId: 'season-1' }), CONTEST_SETTLES_FROM]]);
  });

  it.each([[null, true], [SeasonScheduleState.INCOMPLETE, true], [SeasonScheduleState.COMPLETE, false]] as const)('answers, for a slot no event plays whose Season\'s schedule state is %s, that an event may still be made for it: %s (#3505)', async (scheduleState, mayStillBeMade) => {
    const { admin } = withLoneSlot(SeasonSlotStatus.SCHEDULED, scheduleState);

    const moves = await admin.unplayedSlotMoves(WHERE);

    expect(moves.map((move) => (move.toStatus === SeasonSlotStatus.IN_PROGRESS ? null : move.eventMayStillBeMade))).toEqual([mayStillBeMade, mayStillBeMade]);
  });

  it('offers nothing once the slot is completed or cancelled, and counts no contest', async () => {
    const { admin, contests } = withLoneSlot(SeasonSlotStatus.CANCELLED);

    await expect(admin.unplayedSlotMoves(WHERE)).resolves.toEqual([]);
    expect(contests.countFinishingWithSeasonSlot).not.toHaveBeenCalled();
  });

  it('completes the slot, keeping who set it, with the slot-changed follow-ups in the same write, refreshes its competition in the request and moves no event', async () => {
    const { admin, store, transitions, competitions } = withLoneSlot();

    await expect(set(admin, SeasonSlotStatus.COMPLETED)).resolves.toEqual({
      changedCount: 1,
      consequence: { toStatus: SeasonSlotStatus.COMPLETED, resultsFinal: false, matches: 0, matchesNotDecided: 0, ...FINISH, eventMayStillBeMade: true, eventBecomes: null, undoable: false },
    });

    expect(store.written.map(({ jobs: _jobs, ...write }) => write)).toEqual([{
      seasonSlotId: 'lone-1', from: SeasonSlotStatus.SCHEDULED, to: SeasonSlotStatus.COMPLETED, setBy: { userId: 'admin-1', at: SET_AT },
    }]);
    expect(store.written[0]?.jobs.map((job) => job.type)).toEqual(expect.arrayContaining([BackgroundJobType.SETTLE_SLOT_CONTESTS, BackgroundJobType.CROWN_DUE_CUPS]));
    expect(store.written[0]?.jobs.find((job) => job.type === BackgroundJobType.SETTLE_SLOT_CONTESTS)?.payload).toEqual({ seasonSlotId: 'lone-1', settleAt: SET_AT.toISOString() });
    expect(competitions.refreshCompetition).toHaveBeenCalledWith('competition-2');
    expect(transitions).toEqual([]);
  });

  it('refuses a start with 409, since nothing starts a slot no event plays, and setting the status it has changes nothing', async () => {
    const { admin, store } = withLoneSlot();

    await expect(set(admin, SeasonSlotStatus.IN_PROGRESS)).rejects.toMatchObject({ code: 'SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED', statusCode: 409 });
    await expect(set(admin, SeasonSlotStatus.SCHEDULED)).resolves.toEqual({ changedCount: 0, consequence: null });
    expect(store.written).toEqual([]);
  });

  it('refuses with 409 SEASON_SLOT_HAS_EVENT a slot an event plays, whose event\'s route is the way in', async () => {
    const { admin, store } = withLoneSlot();

    await expect(set(admin, SeasonSlotStatus.COMPLETED, { ...WHERE, seasonSlotId: 'slot-1' })).rejects.toMatchObject({ code: 'SEASON_SLOT_HAS_EVENT', statusCode: 409 });
    await expect(admin.unplayedSlotMoves({ ...WHERE, seasonSlotId: 'slot-1' })).rejects.toMatchObject({ code: 'SEASON_SLOT_HAS_EVENT', statusCode: 409 });
    expect(store.written).toEqual([]);
  });

  it('refuses with 404 a slot of another Season or league, or none', async () => {
    const { admin } = withLoneSlot();

    await expect(set(admin, SeasonSlotStatus.COMPLETED, { ...WHERE, sportLeagueSeasonId: 'season-2' })).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_FOUND', statusCode: 404 });
    await expect(set(admin, SeasonSlotStatus.COMPLETED, { ...WHERE, sportLeagueId: 'league-2' })).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_FOUND', statusCode: 404 });
    await expect(admin.unplayedSlotMoves({ ...WHERE, seasonSlotId: 'none' })).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_FOUND', statusCode: 404 });
  });

  it('refuses with 409 a slot that moved elsewhere while the move ran, and refreshes no competition', async () => {
    const { admin, store, competitions } = withLoneSlot();
    store.movedElsewhere.add('lone-1');

    await expect(set(admin, SeasonSlotStatus.CANCELLED)).rejects.toMatchObject({ code: 'SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED', statusCode: 409 });
    expect(competitions.refreshCompetition).not.toHaveBeenCalled();
  });
});

describe('SlotStatusService.cancelUnplayedWeek', () => {
  it('cancels a slot no event plays and no contest covers, and asks for its Season competition\'s refresh in the same unit of work, with no refresh job', async () => {
    const { slotStatuses, store, competitions } = service([]);
    store.unplayed.set('week-26', { seasonSlotId: 'week-26', sportLeagueId: 'league-1', seasonCompetitionId: 'competition-1' });

    await expect(slotStatuses.cancelUnplayedWeek('week-26')).resolves.toBe(true);

    expect(store.cancelled.map((each) => each.seasonSlotId)).toEqual(['week-26']);
    expect(competitions.refreshCompetition).toHaveBeenCalledWith('competition-1');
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
