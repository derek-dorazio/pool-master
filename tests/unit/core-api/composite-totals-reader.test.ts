/** Players' composite totals in one contest, joined from the owners of its parts (#2030, #3993). */
import { describe, expect, it, jest } from '@jest/globals';
import { SportStat } from '@poolmaster/shared/domain';
import { CompositeTotalsReader, type CompositeTotalsReaderDeps } from '../../../packages/core-api/src/modules/player-scores/composite-totals-reader';

const AS_OF = new Date('2026-11-22T21:00:00Z');
const GOALS = { stat: SportStat.GOALS, points: 3, perUnits: 1 };
const ASSISTS = { stat: SportStat.ASSISTS, points: 1, perUnits: 1 };
const ASK = { contestId: 'contest-1', sportEventId: 'event-1', participantIds: ['striker', 'keeper'] };

function readerOver({ scored = true, weighted = true } = {}) {
  const findCompositeScope = jest.fn<CompositeTotalsReaderDeps['contests']['findCompositeScope']>().mockResolvedValue(scored ? { platformScoringProfileId: 'profile-1', seasonSlotIds: ['slot-1'] } : null);
  const findWeights = jest.fn<CompositeTotalsReaderDeps['profiles']['findWeights']>().mockResolvedValue(new Map(weighted ? [['profile-1', [GOALS, ASSISTS]]] : []));
  const sumScores = jest.fn<CompositeTotalsReaderDeps['scores']['sumScores']>().mockResolvedValue([
    { participantId: 'striker', total: 7, gameCount: 2, asOf: AS_OF }, { participantId: 'keeper', total: 0, gameCount: 1, asOf: AS_OF },
  ]);
  const sumStats = jest.fn<CompositeTotalsReaderDeps['stats']['sumStats']>().mockResolvedValue(weighted ? [
    { participantId: 'striker', stat: SportStat.ASSISTS, value: 1 }, { participantId: 'striker', stat: SportStat.GOALS, value: 2 },
  ] : []);
  return { findCompositeScope, sumScores, sumStats, reader: new CompositeTotalsReader({ contests: { findCompositeScope }, profiles: { findWeights }, scores: { sumScores }, stats: { sumStats } }) };
}

describe('CompositeTotalsReader.findCompositeTotals', () => {
  it('answers each scored player\'s total with their stat line in the profile\'s order, and an empty line for a player with no stored stat', async () => {
    const { reader, sumScores, sumStats } = readerOver();

    await expect(reader.findCompositeTotals(ASK)).resolves.toEqual([
      { participantId: 'striker', total: 7, gameCount: 2, asOf: AS_OF, stats: [{ weight: GOALS, value: 2 }, { weight: ASSISTS, value: 1 }] },
      { participantId: 'keeper', total: 0, gameCount: 1, asOf: AS_OF, stats: [] },
    ]);
    const covered = { sportEventId: 'event-1', seasonSlotIds: ['slot-1'] };
    expect(sumScores).toHaveBeenCalledWith('profile-1', covered, ASK.participantIds);
    expect(sumStats).toHaveBeenCalledWith(covered, ASK.participantIds, [SportStat.GOALS, SportStat.ASSISTS]);
  });

  it('answers totals with no stat line for a profile that weights nothing', async () => {
    const totals = await readerOver({ weighted: false }).reader.findCompositeTotals(ASK);

    expect(totals.map(({ total, stats }) => [total, stats])).toEqual([[7, []], [0, []]]);
  });

  it('answers none, and sums nothing, for a contest with no scoring profile or for no players', async () => {
    const unscored = readerOver({ scored: false });
    const nobody = readerOver();

    await expect(unscored.reader.findCompositeTotals(ASK)).resolves.toEqual([]);
    await expect(nobody.reader.findCompositeTotals({ ...ASK, participantIds: [] })).resolves.toEqual([]);
    expect(unscored.sumScores).not.toHaveBeenCalled();
    expect(nobody.findCompositeScope).not.toHaveBeenCalled();
  });
});
