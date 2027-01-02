/**
 * Unit tests: the Upcoming starts service and mapper (#3065, epic #3063). The service judges each
 * row the reader gives at one moment; the mapper writes the DTO.
 */

import { expect } from '@jest/globals';
import type { UpcomingStartSlotView } from '@poolmaster/shared/db';
import type { UpcomingStartsReader } from '../../../packages/core-api/src/modules/ingestion/upcoming-starts-reader';
import { LockSource, MatchStatus, ProviderSyncFindingKind, ProviderSyncFindingStatus, type AdminOverrideFact, SeasonSlotStatus, SlotKind, Sport, SportEventStatus, StartPrecision, StartWatchAction, StartWatchHorizon, StartWatchState } from '@poolmaster/shared/domain';
import { UpcomingStartsResponseSchema } from '@poolmaster/shared/dto';
import { toUpcomingStartsResponse } from '../../../packages/core-api/src/mappers/upcoming-starts.mapper';
import { UpcomingStartsService } from '../../../packages/core-api/src/modules/ingestion/upcoming-starts-service';
import { factAt, standingOverrideOn } from '../../support/standing-overrides';

const NOW = new Date('2026-12-10T18:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

const slotView = (overrides: Partial<UpcomingStartSlotView>): UpcomingStartSlotView => ({
  seasonSlotId: '00000000-0000-4000-8000-000000000001',
  sportLeague: { id: '00000000-0000-4000-8000-000000000002', name: 'Tour', sport: Sport.GOLF, sportUrlSegment: 'golf', timeZone: 'America/New_York' },
  name: 'Open',
  slotKind: SlotKind.TOURNAMENT,
  weekNumber: null,
  startsAt: at(2 * HOUR), startsAtPrecision: StartPrecision.DATE_TIME,
  status: SeasonSlotStatus.SCHEDULED,
  event: { id: '00000000-0000-4000-8000-000000000003', name: { name: 'The Open', weekName: null }, status: SportEventStatus.SCHEDULED },
  placedByWindow: false,
  placedByConfirmedGames: false,
  covered: true,
  openFindings: [],
  lock: null,
  games: [],
  ...overrides,
});

/** The reader answering `views`, and the overrides answering the Games in `entered` as holding a root admin's kickoff (#3281). */
function serviceReading(views: UpcomingStartSlotView[], entered: readonly string[] = []) {
  const calls: Array<{ from: Date; to: Date }> = [];
  const asked: string[][] = [];
  const reader: Pick<UpcomingStartsReader, 'findUpcomingStarts'> = { findUpcomingStarts: async (input) => { calls.push(input); return views; } };
  const overrides = {
    standingOverridesForGames: async (gameIds: readonly string[], facts: readonly AdminOverrideFact[]) => {
      asked.push([...gameIds]);
      return gameIds.filter((id) => entered.includes(id)).flatMap((gameId) => facts.map((fact) => standingOverrideOn(gameId, factAt(fact, { gameId }))));
    },
  };
  return { calls, asked, service: new UpcomingStartsService({ reader, overrides, now: () => NOW }) };
}

const MAPPED = { sportEventId: '00000000-0000-4000-8000-000000000003', lock: null };

/** The counted states in their order, with nothing in any. */
describe('UpcomingStartsService.list', () => {
  it('asks the reader for 12 hours back to 48 ahead of the one moment it judges every row at', async () => {
    const { calls, service } = serviceReading([]);

    const starts = await service.list();

    expect(calls).toEqual([{ from: at(-12 * HOUR), to: at(48 * HOUR) }]);
    expect(starts).toEqual({ asOf: NOW, horizon: StartWatchHorizon.NEXT_2_DAYS, window: { from: at(-12 * HOUR), to: at(48 * HOUR) }, stateCounts: [], slots: [] });
  });

  it('asks the reader for 12 hours back to 7 days ahead when the next 7 days are asked for, and says which horizon it read', async () => {
    const { calls, service } = serviceReading([]);

    const starts = await service.list(StartWatchHorizon.NEXT_7_DAYS);

    expect(calls).toEqual([{ from: at(-12 * HOUR), to: at(7 * 24 * HOUR) }]);
    expect(starts).toMatchObject({ horizon: StartWatchHorizon.NEXT_7_DAYS, window: { from: at(-12 * HOUR), to: at(7 * 24 * HOUR) } });
  });

  it('judges a slot and its Games by its event: a Game whose kickoff passed with the feed scheduled is NOT_LIVE_AFTER_START, minutes since negative', async () => {
    // Its lock passed five minutes before its kickoff, so the lock is not offered to move.
    const passed = { locksAt: at(-HOUR - 5 * MINUTE), lockSource: LockSource.START_TIME };
    const game = { id: 'g1', matchNumber: 1, gameNumber: 1, kickoff: at(-HOUR), kickoffPrecision: StartPrecision.DATE_TIME, status: MatchStatus.SCHEDULED, isNeutralSite: false, sides: [], openFindings: [], ...MAPPED, lock: passed };
    const { service } = serviceReading([slotView({ startsAt: at(-HOUR), lock: passed, games: [game] })]);

    const [slot] = (await service.list()).slots;

    expect(slot).toMatchObject({ watchState: StartWatchState.NOT_LIVE_AFTER_START, minutesToStart: -60, actions: [StartWatchAction.SYNC_SCORES, StartWatchAction.OPEN_EVENT] });
    expect(slot.games).toEqual([{ ...game, kickoffOverrideId: null, watchState: StartWatchState.NOT_LIVE_AFTER_START, minutesToStart: -60, actions: [StartWatchAction.SYNC_SCORES, StartWatchAction.OPEN_EVENT] }]);
  });

  it('lists the slots that need a look now first, by their own state or a Game\'s, and keeps the reader\'s order within each part', async () => {
    const late = { id: 'g1', matchNumber: 1, gameNumber: 1, kickoff: at(-HOUR), kickoffPrecision: StartPrecision.DATE_TIME, status: MatchStatus.SCHEDULED, isNeutralSite: false, sides: [], openFindings: [], ...MAPPED };
    const { service } = serviceReading([
      slotView({ seasonSlotId: 'under-way', status: SeasonSlotStatus.IN_PROGRESS }),
      slotView({ seasonSlotId: 'game-late', status: SeasonSlotStatus.IN_PROGRESS, games: [late] }),
      slotView({ seasonSlotId: 'upcoming' }),
      slotView({ seasonSlotId: 'undated', startsAt: null }),
    ]);

    expect((await service.list()).slots.map((slot) => slot.seasonSlotId)).toEqual(['game-late', 'undated', 'under-way', 'upcoming']);
  });

  it('counts slots and Games alike in each state shown above the list, in its order, leaving out a state with none', async () => {
    const live = { id: 'g1', matchNumber: 1, gameNumber: 1, kickoff: at(-HOUR), kickoffPrecision: StartPrecision.DATE_TIME, status: MatchStatus.IN_PROGRESS, isNeutralSite: false, sides: [], openFindings: [], ...MAPPED };
    const { service } = serviceReading([
      slotView({ status: SeasonSlotStatus.IN_PROGRESS, games: [live, { ...live, id: 'g2', status: MatchStatus.SCHEDULED }] }),
      slotView({ startsAt: at(30 * MINUTE) }),
      slotView({ startsAt: at(3 * HOUR) }),
    ]);

    expect((await service.list()).stateCounts).toEqual([
      { watchState: StartWatchState.NOT_LIVE_AFTER_START, count: 1 },
      { watchState: StartWatchState.STARTS_WITHIN_HOUR, count: 1 },
      { watchState: StartWatchState.LIVE, count: 2 },
    ]);
  });

  it('offers correcting a kickoff a root admin entered on an upcoming Game, and carries that it was entered', async () => {
    const game = { id: 'g1', matchNumber: 1, gameNumber: 1, kickoff: at(3 * HOUR), kickoffPrecision: StartPrecision.DATE_TIME, status: MatchStatus.SCHEDULED, isNeutralSite: false, sides: [], openFindings: [], ...MAPPED };
    const other = { ...game, id: 'g2' };
    const { service, asked } = serviceReading([slotView({ startsAt: at(3 * HOUR), games: [game, other] })], ['g1']);

    const [slot] = (await service.list()).slots;

    expect(asked).toEqual([['g1', 'g2']]);
    expect(slot.games).toEqual([
      { ...game, kickoffOverrideId: `override-${game.id}`, watchState: StartWatchState.UPCOMING, minutesToStart: 180, actions: [StartWatchAction.ENTER_KICKOFF, StartWatchAction.ADJUST_LOCK, StartWatchAction.OPEN_EVENT] },
      { ...other, kickoffOverrideId: null, watchState: StartWatchState.UPCOMING, minutesToStart: 180, actions: [StartWatchAction.ADJUST_LOCK, StartWatchAction.OPEN_EVENT] },
    ]);
  });

  it('marks a slot no event plays yet NOT_RELEASED and offers the events sync, and an undated slot holding its finding START_MISSING with no minutes', async () => {
    const { service } = serviceReading([
      slotView({ event: null }),
      slotView({ startsAt: null, placedByWindow: true, openFindings: [{ id: 'f1', kind: ProviderSyncFindingKind.START_TIME_MISSING, status: ProviderSyncFindingStatus.OPEN }] }),
    ]);

    const [undated, unmade] = (await service.list()).slots;

    expect(unmade).toMatchObject({ watchState: StartWatchState.NOT_RELEASED, actions: [StartWatchAction.SYNC_SCHEDULE] });
    expect(undated).toMatchObject({
      watchState: StartWatchState.START_MISSING,
      minutesToStart: null,
      actions: [StartWatchAction.SYNC_SCHEDULE, StartWatchAction.SET_SLOT_WINDOW, StartWatchAction.ADJUST_LOCK, StartWatchAction.WAIVE_FINDING, StartWatchAction.OPEN_EVENT],
    });
  });

  it('offers adjusting a lock only while it has not passed, never on a cancelled Game or a slot no event plays (#3080)', async () => {
    const ahead = { locksAt: at(2 * HOUR - 5 * MINUTE), lockSource: LockSource.START_TIME };
    const passed = { locksAt: at(-5 * MINUTE), lockSource: LockSource.START_TIME };
    const game = { id: 'g1', matchNumber: 1, gameNumber: 1, kickoff: at(2 * HOUR), kickoffPrecision: StartPrecision.DATE_TIME, status: MatchStatus.SCHEDULED, isNeutralSite: false, sides: [], openFindings: [], ...MAPPED, lock: ahead };
    const cancelled = { ...game, id: 'g2', status: MatchStatus.CANCELLED };
    const { service } = serviceReading([
      slotView({ lock: ahead, games: [game, cancelled] }),
      slotView({ lock: passed, startsAt: at(5 * MINUTE) }),
      slotView({ event: null, lock: ahead }),
    ]);

    const [open, locked, unmade] = (await service.list()).slots;

    expect(open.actions).toContain(StartWatchAction.ADJUST_LOCK);
    expect(open.games.map((each) => each.actions.includes(StartWatchAction.ADJUST_LOCK))).toEqual([true, false]);
    expect(open.lock).toEqual(ahead);
    expect(locked.actions).not.toContain(StartWatchAction.ADJUST_LOCK);
    expect(unmade.actions).not.toContain(StartWatchAction.ADJUST_LOCK);
  });
});

describe('toUpcomingStartsResponse', () => {
  it('writes a response its schema accepts, with dates as ISO strings and an unmade event as null', async () => {
    const game = { id: '00000000-0000-4000-8000-000000000009', matchNumber: 2, gameNumber: 1, kickoff: null, kickoffPrecision: null, status: MatchStatus.SCHEDULED, isNeutralSite: false, sides: [{ sideNumber: 1, participantName: 'A' }, { sideNumber: 2, participantName: null }], openFindings: [{ id: '00000000-0000-4000-8000-00000000000a', kind: ProviderSyncFindingKind.GAME_KICKOFF_MISSING, status: ProviderSyncFindingStatus.OPEN }], ...MAPPED };
    const { service } = serviceReading([slotView({ games: [game] }), slotView({ event: null, startsAt: null, openFindings: [{ id: '00000000-0000-4000-8000-00000000000b', kind: ProviderSyncFindingKind.START_TIME_MISSING, status: ProviderSyncFindingStatus.OPEN }] })]);

    const response = toUpcomingStartsResponse(await service.list());

    expect(UpcomingStartsResponseSchema.parse(response)).toEqual(response);
    expect(response.asOf).toBe(NOW.toISOString());
    expect(response.slots[0]?.games[0]).toMatchObject({ kickoff: null, watchState: StartWatchState.START_MISSING, sides: game.sides });
    expect(response.slots[1]).toMatchObject({ event: null, startsAt: null });
  });
});
