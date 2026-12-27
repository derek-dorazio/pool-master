/**
 * The one step every result writer takes before changing a result (18.B): a change in a Season
 * slot that has COMPLETED raises RESULT_CHANGED_AFTER_SETTLEMENT for that slot, in one slot read,
 * and so does a change to a Game a COMPLETED squares contest was played on, whatever its slot's
 * status (#2019), in one more read of those contests.
 */
import { expect } from '@jest/globals';
import { MatchStatus, ProviderSyncFindingKind, ProviderSyncFindingSeverity, SeasonSlotStatus } from '@poolmaster/shared/domain';
import type { SlotStatusState } from '@poolmaster/shared/db';
import type { Contest } from '@poolmaster/shared/domain';
import type { ProviderSyncFindingRaise } from '@poolmaster/shared/domain';
import { fakeLogger } from '../../support/fake-logger';
import { SettledSlotCorrections, settledSlotsOf } from '../../../packages/core-api/src/modules/scoring-families/settled-slot-corrections';

const slot = (seasonSlotId: string, status: SeasonSlotStatus): SlotStatusState => ({
  sportEventId: 'event-1', seasonSlotId, sportLeagueSeasonId: 'season-1', seasonCompetitionId: 'competition-1', sportLeagueId: 'league-1', status, isTestData: false, feedFinal: false, matchStatuses: [MatchStatus.COMPLETED],
});

function setup(slots: SlotStatusState[], settledSquaresGameIds: readonly string[] = []) {
  const reads: string[] = [];
  const raised: ProviderSyncFindingRaise[] = [];
  const logger = fakeLogger();
  const step = new SettledSlotCorrections({
    logger,
    contests: {
      findSquaresOnGames: (gameIds, statuses) => {
        reads.push(`squares:${gameIds.join(',')}:${statuses.join(',')}`);
        return Promise.resolve(gameIds.filter((id) => settledSquaresGameIds.includes(id)).map((id) => ({ id: `contest-on-${id}`, squaresGame: { sportEventRoundMatchGameId: id } }) as Contest));
      },
    },
    slots: { findSlots: (asked) => { reads.push(...asked.map((each) => `${each.sportEventId}:${each.seasonSlotId}`)); return Promise.resolve(slots.filter((each) => asked.some((key) => key.sportEventId === each.sportEventId && key.seasonSlotId === each.seasonSlotId))); } },
    findings: { raise: (raises) => { raised.push(...raises); return Promise.resolve(); } },
  });
  return { step, reads, raised, logger };
}

describe('SettledSlotCorrections', () => {
  it('raises RESULT_CHANGED_AFTER_SETTLEMENT once for each named slot that has COMPLETED, in one slot read however many results name it', async () => {
    const { step, reads, raised, logger } = setup([slot('week-1', SeasonSlotStatus.COMPLETED), slot('week-2', SeasonSlotStatus.COMPLETED), slot('week-3', SeasonSlotStatus.IN_PROGRESS)]);

    await step.raiseIfSettled('event-1', ['week-1', 'week-1', 'week-3']);

    expect(reads).toEqual(['event-1:week-1', 'event-1:week-3']);
    expect(raised).toEqual([{
      kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: 'league-1',
      sportEventId: 'event-1',
      providerId: null,
      providerValue: null,
      providerValueName: null,
      seasonSlotId: 'week-1',
    }]);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'results.changedAfterSettlement', seasonSlotIds: ['week-1'] }), expect.any(String));
  });

  it('raises by the settled slots an entry asked of the same change under its lock, reading no slot again, and reads for a change it was not asked of (#3731)', async () => {
    const { step, reads, raised } = setup([slot('week-1', SeasonSlotStatus.COMPLETED), slot('week-2', SeasonSlotStatus.COMPLETED)]);
    const asked = { sportEventId: 'event-1', seasonSlotIds: ['week-1'], gameIds: [], settled: [slot('week-1', SeasonSlotStatus.COMPLETED)] };

    await step.raiseIfSettled('event-1', ['week-1'], [], asked);
    expect([reads, raised.map((raise) => raise.seasonSlotId)]).toEqual([[], ['week-1']]);

    await step.raiseIfSettled('event-1', ['week-1', 'week-2'], [], asked);
    expect([reads, raised.map((raise) => raise.seasonSlotId)]).toEqual([['event-1:week-1', 'event-1:week-2'], ['week-1', 'week-1', 'week-2']]);
  });

  it('raises by the asked settled slots of a change to a Game when the asked Games are the changed ones, and reads again when they differ (#3731)', async () => {
    const { step, reads, raised } = setup([slot('week-1', SeasonSlotStatus.IN_PROGRESS)], ['game-1']);
    const asked = { sportEventId: 'event-1', seasonSlotIds: [], gameIds: ['game-1'], settled: [slot('week-1', SeasonSlotStatus.IN_PROGRESS)] };

    await step.raiseIfSettled('event-1', [], [{ id: 'game-1', seasonSlotId: 'week-1' }], asked);
    expect([reads, raised.map((raise) => raise.seasonSlotId)]).toEqual([[], ['week-1']]);

    await step.raiseIfSettled('event-1', [], [{ id: 'game-2', seasonSlotId: 'week-1' }], asked);
    expect(reads).toEqual(['squares:game-2:COMPLETED']);
  });

  it('raises nothing for a change in a slot still being played', async () => {
    const { step, reads, raised } = setup([slot('week-1', SeasonSlotStatus.IN_PROGRESS)]);

    await step.raiseIfSettled('event-1', ['week-1']);

    expect(reads).toEqual(['event-1:week-1']);
    expect(raised).toEqual([]);
  });

  it('raises for the slot of a changed Game a COMPLETED squares contest was played on while the slot is still being played, in one read of the Games\' contests', async () => {
    const { step, reads, raised } = setup([slot('finals', SeasonSlotStatus.IN_PROGRESS)], ['game-3']);

    await step.raiseIfSettled('event-1', [], [{ id: 'game-3', seasonSlotId: 'finals' }, { id: 'game-4', seasonSlotId: 'finals' }]);

    expect(reads).toEqual(['squares:game-3,game-4:COMPLETED', 'event-1:finals']);
    expect(raised).toEqual([expect.objectContaining({ kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT, seasonSlotId: 'finals' })]);
  });

  it('raises nothing, and reads no slot, for a changed Game no settled squares contest was played on in a slot still being played', async () => {
    const { step, reads, raised } = setup([slot('finals', SeasonSlotStatus.IN_PROGRESS)]);

    await step.raiseIfSettled('event-1', [], [{ id: 'game-3', seasonSlotId: 'finals' }]);

    expect(reads).toEqual(['squares:game-3:COMPLETED']);
    expect(raised).toEqual([]);
  });

  it('raises nothing, and reads no slot, when the COMPLETED contest found on a changed Game names no squares Game of its own', async () => {
    const reads: string[] = [];
    const raised: ProviderSyncFindingRaise[] = [];
    const step = new SettledSlotCorrections({
      contests: { findSquaresOnGames: () => Promise.resolve([{ id: 'contest-without-game' } as Contest]) },
      slots: { findSlots: (asked) => { reads.push(...asked.map((each) => each.seasonSlotId)); return Promise.resolve([slot('finals', SeasonSlotStatus.IN_PROGRESS)]); } },
      findings: { raise: (raises) => { raised.push(...raises); return Promise.resolve(); } },
    });

    await step.raiseIfSettled('event-1', [], [{ id: 'game-3', seasonSlotId: 'finals' }]);

    expect(reads).toEqual([]);
    expect(raised).toEqual([]);
  });

  it('reads no slot and raises nothing when no result changed', async () => {
    const { step, reads, raised } = setup([slot('week-1', SeasonSlotStatus.COMPLETED)]);

    await step.raiseIfSettled('event-1', []);

    expect(reads).toEqual([]);
    expect(raised).toEqual([]);
  });

  it('stops before the write when the raise fails, so the failure reaches the writer', async () => {
    const step = new SettledSlotCorrections({
      contests: { findSquaresOnGames: () => Promise.resolve([]) },
      slots: { findSlots: () => Promise.resolve([slot('week-1', SeasonSlotStatus.COMPLETED)]) },
      findings: { raise: () => Promise.reject(new Error('findings write failed')) },
    });

    await expect(step.raiseIfSettled('event-1', ['week-1'])).rejects.toThrow('findings write failed');
  });
});

describe('settledSlotsOf, many changes at once (#3349)', () => {
  /** The reads over two events' slots, with the Games a COMPLETED squares contest was played on. */
  function reading(settledSquaresGameIds: readonly string[]) {
    const reads: string[] = [];
    const slots = [slot('week-1', SeasonSlotStatus.COMPLETED), { ...slot('week-2', SeasonSlotStatus.IN_PROGRESS), sportEventId: 'event-2' }];
    const deps = {
      contests: { findSquaresOnGames: (gameIds: readonly string[]) => { reads.push('squares'); return Promise.resolve(gameIds.filter((id) => settledSquaresGameIds.includes(id)).map((id) => ({ squaresGame: { sportEventRoundMatchGameId: id } }) as Contest)); } },
      slots: { findSlots: (asked: ReadonlyArray<{ sportEventId: string; seasonSlotId: string }>) => { reads.push(`slots:${asked.map((each) => `${each.sportEventId}/${each.seasonSlotId}`).join(',')}`); return Promise.resolve(slots.filter((each) => asked.some((key) => key.sportEventId === each.sportEventId && key.seasonSlotId === each.seasonSlotId))); } },
    };
    return { deps, reads };
  }

  it('answers each change\'s settled slots in its own order across events, in one read of the squares contests and one of the slots named', async () => {
    const { deps, reads } = reading(['game-2']);

    const settled = await settledSlotsOf(deps, [
      { sportEventId: 'event-1', seasonSlotIds: ['week-1'], changedGames: [] },
      { sportEventId: 'event-2', seasonSlotIds: [], changedGames: [{ id: 'game-2', seasonSlotId: 'week-2' }] },
      { sportEventId: 'event-2', seasonSlotIds: ['week-2'], changedGames: [] },
    ]);

    expect(settled.map((slots) => slots.map((each) => each.seasonSlotId))).toEqual([['week-1'], ['week-2'], []]);
    expect(reads).toEqual(['squares', 'slots:event-1/week-1,event-2/week-2']);
  });

  it('reads nothing when no change names a slot or a Game, and no slots when no named Game had a squares contest settle and no slot is named', async () => {
    const none = reading([]);
    const unsettled = reading([]);

    const [nothing, noSquares] = [
      await settledSlotsOf(none.deps, [{ sportEventId: 'event-1', seasonSlotIds: [], changedGames: [] }]),
      await settledSlotsOf(unsettled.deps, [{ sportEventId: 'event-1', seasonSlotIds: [], changedGames: [{ id: 'game-1', seasonSlotId: 'week-1' }] }]),
    ];

    expect([nothing, noSquares]).toEqual([[[]], [[]]]);
    expect([none.reads, unsettled.reads]).toEqual([[], ['squares']]);
  });
});
