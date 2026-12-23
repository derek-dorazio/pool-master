/**
 * Unit tests: where a start on Upcoming starts stands and what a root admin can do from its row
 * (#3065, epic #3063). The same rules for every league.
 */

import { expect } from '@jest/globals';
import {
  gameNotStartedAtKickoffHolds,
  gameNotStartedWindowOf,
  gameStartWatchActionsOf,
  MatchStatus,
  ProviderSyncFindingKind,
  SeasonSlotStatus,
  slotStartWatchActionsOf,
  SportEventStatus,
  StartPrecision,
  StartWatchAction,
  StartWatchState,
  startWatchStateOf,
  StartWatchHorizon,
  startWatchWindowOf,
  type SlotWatchActionFacts,
} from '@poolmaster/shared/domain';

const NOW = new Date('2026-12-10T18:00:00.000Z');
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);
const released = SportEventStatus.SCHEDULED;

describe('startWatchStateOf', () => {
  it.each([
    [MatchStatus.CANCELLED, StartWatchState.CANCELLED],
    [MatchStatus.COMPLETED, StartWatchState.FINAL],
    [MatchStatus.POSTPONED, StartWatchState.POSTPONED],
    [MatchStatus.IN_PROGRESS, StartWatchState.LIVE],
  ])('follows the feed once it has moved: %s is %s, even with no posted start', (status, state) => {
    expect(startWatchStateOf({ start: null, startPrecision: null, status, eventStatus: released }, NOW)).toBe(state);
  });

  it('is START_MISSING for a row still scheduled with no posted start, released or not', () => {
    expect(startWatchStateOf({ start: null, startPrecision: null, status: SeasonSlotStatus.SCHEDULED, eventStatus: released }, NOW)).toBe(StartWatchState.START_MISSING);
    expect(startWatchStateOf({ start: null, startPrecision: null, status: MatchStatus.SCHEDULED, eventStatus: SportEventStatus.DRAFT }, NOW)).toBe(StartWatchState.START_MISSING);
  });

  it('is START_MISSING for a Game the feed sent a day with no time, even after that day began, since its time is missing, not late', () => {
    expect(startWatchStateOf({ start: at(-2 * HOUR_MS), startPrecision: StartPrecision.DATE, status: MatchStatus.SCHEDULED, eventStatus: released }, NOW)).toBe(StartWatchState.START_MISSING);
    expect(startWatchStateOf({ start: at(5 * HOUR_MS), startPrecision: StartPrecision.DATE, status: MatchStatus.SCHEDULED, eventStatus: released }, NOW)).toBe(StartWatchState.START_MISSING);
  });

  it('is NOT_RELEASED for a dated row whose event is still a draft, or that no event plays yet, even after its start', () => {
    expect(startWatchStateOf({ start: at(30 * HOUR_MS), startPrecision: StartPrecision.DATE_TIME, status: MatchStatus.SCHEDULED, eventStatus: SportEventStatus.DRAFT }, NOW)).toBe(StartWatchState.NOT_RELEASED);
    expect(startWatchStateOf({ start: at(-2 * HOUR_MS), startPrecision: StartPrecision.DATE_TIME, status: SeasonSlotStatus.SCHEDULED, eventStatus: null }, NOW)).toBe(StartWatchState.NOT_RELEASED);
  });

  it('is NOT_LIVE_AFTER_START once the start grace of 30 minutes has passed with the feed still scheduled, and not a minute before', () => {
    expect(startWatchStateOf({ start: at(-30 * MINUTE_MS), startPrecision: StartPrecision.DATE_TIME, status: MatchStatus.SCHEDULED, eventStatus: released }, NOW)).toBe(StartWatchState.NOT_LIVE_AFTER_START);
    expect(startWatchStateOf({ start: at(-29 * MINUTE_MS), startPrecision: StartPrecision.DATE_TIME, status: MatchStatus.SCHEDULED, eventStatus: released }, NOW)).toBe(StartWatchState.STARTS_WITHIN_HOUR);
  });

  it('is STARTS_WITHIN_HOUR up to an hour ahead and UPCOMING beyond it', () => {
    expect(startWatchStateOf({ start: at(HOUR_MS), startPrecision: StartPrecision.DATE_TIME, status: SeasonSlotStatus.SCHEDULED, eventStatus: released }, NOW)).toBe(StartWatchState.STARTS_WITHIN_HOUR);
    expect(startWatchStateOf({ start: at(HOUR_MS + MINUTE_MS), startPrecision: StartPrecision.DATE_TIME, status: SeasonSlotStatus.SCHEDULED, eventStatus: released }, NOW)).toBe(StartWatchState.UPCOMING);
  });
});

describe('gameNotStartedAtKickoffHolds', () => {
  const TYPICAL_GAME_MINUTES = 180;
  /** Placed long before its kickoff: GAME_OVERDUE's wait runs from its expected end. */
  const PLACED_EARLY = at(-30 * 24 * HOUR_MS);
  const timedAt = (offsetMs: number) => ({ at: at(offsetMs), precision: StartPrecision.DATE_TIME });

  it('holds for a Game still scheduled 31 minutes after a kickoff the feed sent with its time, and not at 29', () => {
    expect(gameNotStartedAtKickoffHolds({ status: MatchStatus.SCHEDULED, kickoff: timedAt(-31 * MINUTE_MS), placedAt: PLACED_EARLY }, TYPICAL_GAME_MINUTES, NOW)).toBe(true);
    expect(gameNotStartedAtKickoffHolds({ status: MatchStatus.SCHEDULED, kickoff: timedAt(-29 * MINUTE_MS), placedAt: PLACED_EARLY }, TYPICAL_GAME_MINUTES, NOW)).toBe(false);
  });

  it('never holds for a day-only kickoff, whose time is missing rather than late, nor for a Game with no kickoff', () => {
    expect(gameNotStartedAtKickoffHolds({ status: MatchStatus.SCHEDULED, kickoff: { at: at(-5 * HOUR_MS), precision: StartPrecision.DATE }, placedAt: PLACED_EARLY }, TYPICAL_GAME_MINUTES, NOW)).toBe(false);
    expect(gameNotStartedAtKickoffHolds({ status: MatchStatus.SCHEDULED, kickoff: null, placedAt: PLACED_EARLY }, TYPICAL_GAME_MINUTES, NOW)).toBe(false);
  });

  it.each([MatchStatus.IN_PROGRESS, MatchStatus.COMPLETED, MatchStatus.POSTPONED, MatchStatus.CANCELLED])('stops holding once the feed moves the status to %s', (status) => {
    expect(gameNotStartedAtKickoffHolds({ status, kickoff: timedAt(-HOUR_MS), placedAt: PLACED_EARLY }, TYPICAL_GAME_MINUTES, NOW)).toBe(false);
  });

  it('hands over to GAME_OVERDUE once the Game is overdue by its league\'s typical length, and holds on for a league with none', () => {
    // Overdue more than 4 hours after its expected end: 3 hours of play, so past 7 hours after kickoff.
    expect(gameNotStartedAtKickoffHolds({ status: MatchStatus.SCHEDULED, kickoff: timedAt(-7 * HOUR_MS + MINUTE_MS), placedAt: PLACED_EARLY }, TYPICAL_GAME_MINUTES, NOW)).toBe(true);
    expect(gameNotStartedAtKickoffHolds({ status: MatchStatus.SCHEDULED, kickoff: timedAt(-7 * HOUR_MS - MINUTE_MS), placedAt: PLACED_EARLY }, TYPICAL_GAME_MINUTES, NOW)).toBe(false);
    expect(gameNotStartedAtKickoffHolds({ status: MatchStatus.SCHEDULED, kickoff: timedAt(-7 * HOUR_MS - MINUTE_MS), placedAt: PLACED_EARLY }, undefined, NOW)).toBe(true);
  });
});

describe('gameNotStartedWindowOf', () => {
  it('reads kickoffs from 12 hours ago up to the 30-minute start grace ago', () => {
    expect(gameNotStartedWindowOf(NOW)).toEqual({ from: at(-12 * HOUR_MS), to: at(-30 * MINUTE_MS) });
  });
});

describe('startWatchWindowOf', () => {
  it('lists starts from 12 hours ago to 48 hours ahead', () => {
    expect(startWatchWindowOf(NOW)).toEqual({ from: at(-12 * HOUR_MS), to: at(48 * HOUR_MS) });
  });

  it('lists starts from 12 hours ago to 2 days ahead for the next 2 days, and to 7 days ahead for the next 7 days', () => {
    expect(startWatchWindowOf(NOW, StartWatchHorizon.NEXT_2_DAYS)).toEqual({ from: at(-12 * HOUR_MS), to: at(48 * HOUR_MS) });
    expect(startWatchWindowOf(NOW, StartWatchHorizon.NEXT_7_DAYS)).toEqual({ from: at(-12 * HOUR_MS), to: at(7 * 24 * HOUR_MS) });
  });
});

describe('slotStartWatchActionsOf', () => {
  const slot = (overrides: Partial<SlotWatchActionFacts>): SlotWatchActionFacts => ({
    state: StartWatchState.UPCOMING,
    eventStatus: released,
    placedByWindow: false,
    placedByConfirmedGames: false,
    openFindingKinds: [],
    lockAdjustable: false,
    ...overrides,
  });

  it('offers adjusting a slot\'s lock while it is adjustable, but not before an event plays the slot (#3080)', () => {
    expect(slotStartWatchActionsOf(slot({ lockAdjustable: true }))).toEqual([StartWatchAction.ADJUST_LOCK, StartWatchAction.OPEN_EVENT]);
    expect(slotStartWatchActionsOf(slot({ lockAdjustable: true, eventStatus: null, state: StartWatchState.NOT_RELEASED }))).not.toContain(StartWatchAction.ADJUST_LOCK);
  });

  it('offers only opening the event for a slot on time', () => {
    expect(slotStartWatchActionsOf(slot({}))).toEqual([StartWatchAction.OPEN_EVENT]);
  });

  it('offers a schedule sync, the window and a waive for a slot dated by window holding START_TIME_MISSING', () => {
    expect(slotStartWatchActionsOf(slot({ state: StartWatchState.START_MISSING, placedByWindow: true, openFindingKinds: [ProviderSyncFindingKind.START_TIME_MISSING] })))
      .toEqual([StartWatchAction.SYNC_SCHEDULE, StartWatchAction.SET_SLOT_WINDOW, StartWatchAction.WAIVE_FINDING, StartWatchAction.OPEN_EVENT]);
  });

  it('offers no window for a missing start on a slot its provider does not place by window', () => {
    expect(slotStartWatchActionsOf(slot({ state: StartWatchState.START_MISSING }))).not.toContain(StartWatchAction.SET_SLOT_WINDOW);
  });

  it('offers a scores sync for a slot whose start passed with the feed still scheduled', () => {
    expect(slotStartWatchActionsOf(slot({ state: StartWatchState.NOT_LIVE_AFTER_START }))).toEqual([StartWatchAction.SYNC_SCORES, StartWatchAction.OPEN_EVENT]);
  });

  it('offers confirming games for a slot started with none placed only while its event is unreleased and its provider places it by confirmed games', () => {
    const notPlaced = { openFindingKinds: [ProviderSyncFindingKind.SLOT_GAMES_NOT_PLACED_AT_START] };

    expect(slotStartWatchActionsOf(slot({ ...notPlaced, eventStatus: SportEventStatus.DRAFT, placedByConfirmedGames: true })))
      .toEqual([StartWatchAction.SYNC_SCHEDULE, StartWatchAction.CONFIRM_SLOT_GAMES, StartWatchAction.WAIVE_FINDING, StartWatchAction.OPEN_EVENT]);
    expect(slotStartWatchActionsOf(slot({ ...notPlaced, placedByConfirmedGames: true }))).not.toContain(StartWatchAction.CONFIRM_SLOT_GAMES);
    expect(slotStartWatchActionsOf(slot({ ...notPlaced, eventStatus: SportEventStatus.DRAFT }))).not.toContain(StartWatchAction.CONFIRM_SLOT_GAMES);
  });

  it('offers the events sync, and no event to open, for a slot no event plays yet', () => {
    expect(slotStartWatchActionsOf(slot({ state: StartWatchState.NOT_RELEASED, eventStatus: null }))).toEqual([StartWatchAction.SYNC_SCHEDULE]);
  });
});

describe('gameStartWatchActionsOf', () => {
  it('offers a schedule sync and the admin\'s kickoff for a Game with no kickoff, and never a waive of its finding', () => {
    expect(gameStartWatchActionsOf({ state: StartWatchState.START_MISSING, kickoffEntered: false, lockAdjustable: false }))
      .toEqual([StartWatchAction.SYNC_SCHEDULE, StartWatchAction.ENTER_KICKOFF, StartWatchAction.OPEN_EVENT]);
  });

  it('offers no kickoff entry for a Game whose feed sent its kickoff, and offers correcting one an admin entered until the game is under way', () => {
    expect(gameStartWatchActionsOf({ state: StartWatchState.UPCOMING, kickoffEntered: false, lockAdjustable: false })).toEqual([StartWatchAction.OPEN_EVENT]);
    expect(gameStartWatchActionsOf({ state: StartWatchState.UPCOMING, kickoffEntered: true, lockAdjustable: false })).toEqual([StartWatchAction.ENTER_KICKOFF, StartWatchAction.OPEN_EVENT]);
    expect(gameStartWatchActionsOf({ state: StartWatchState.NOT_LIVE_AFTER_START, kickoffEntered: true, lockAdjustable: false }))
      .toEqual([StartWatchAction.SYNC_SCORES, StartWatchAction.ENTER_KICKOFF, StartWatchAction.OPEN_EVENT]);
    expect(gameStartWatchActionsOf({ state: StartWatchState.LIVE, kickoffEntered: true, lockAdjustable: false })).toEqual([StartWatchAction.OPEN_EVENT]);
  });

  it('offers a scores sync for a Game whose kickoff passed with the feed still scheduled', () => {
    expect(gameStartWatchActionsOf({ state: StartWatchState.NOT_LIVE_AFTER_START, kickoffEntered: false, lockAdjustable: false })).toEqual([StartWatchAction.SYNC_SCORES, StartWatchAction.OPEN_EVENT]);
  });

  it('offers adjusting a Game\'s lock while it is adjustable, before opening the event (#3080)', () => {
    expect(gameStartWatchActionsOf({ state: StartWatchState.UPCOMING, kickoffEntered: true, lockAdjustable: true })).toEqual([StartWatchAction.ENTER_KICKOFF, StartWatchAction.ADJUST_LOCK, StartWatchAction.OPEN_EVENT]);
  });

  it('offers only opening the event for a live Game', () => {
    expect(gameStartWatchActionsOf({ state: StartWatchState.LIVE, kickoffEntered: false, lockAdjustable: false })).toEqual([StartWatchAction.OPEN_EVENT]);
  });
});
