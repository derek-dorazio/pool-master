/**
 * The readers of closed years and crowned cups cannot be given a read of the season being played
 * (#4016, rules/domain-model-concepts.md §1 *A closed year is read from its own record*). Held by
 * their dependency types: each `@ts-expect-error` below is a type error today, and the type check of
 * these tests fails on one that stops being an error.
 */
import type { ClosedYearReader, ContestFinishRepository, ContestRepository, CrownedCupReader, CupRepository, PointsProfileRepository, SportEventRepository } from '@poolmaster/shared/db';
import { ClosedChampionshipReader, type ClosedChampionshipReaderDeps } from '../../../packages/core-api/src/modules/championship/closed-championship-reader';
import { CrownedCupHistory, type CrownedCupHistoryDeps } from '../../../packages/core-api/src/modules/cups/crowned-cup-history';
import { ClosedHistoryReader, type ClosedHistoryReaderDeps } from '../../../packages/core-api/src/modules/history/closed-history-reader';

declare const closedYears: ClosedYearReader;
declare const crownedCups: CrownedCupReader;
declare const finishes: ContestFinishRepository;
declare const contests: ContestRepository;
declare const cups: CupRepository;
declare const pointsProfiles: PointsProfileRepository;
declare const sportEvents: SportEventRepository;

/** What each reader may be built on. Never run: the compiler reads it. */
export const refused = () => {
  const now = () => new Date();
  // @ts-expect-error a closed championship year is not read from finishes
  const championship: ClosedChampionshipReaderDeps = { closedYears, finishes };
  // @ts-expect-error nor scored on a profile again
  const rescored: ClosedChampionshipReaderDeps = { closedYears, pointsProfiles };
  // @ts-expect-error a closed year's contests are not read from the contests
  const history: ClosedHistoryReaderDeps = { closedYears, contests };
  // @ts-expect-error nor from the finishes settlement wrote
  const settled: ClosedHistoryReaderDeps = { closedYears, finishes };
  // @ts-expect-error nor from their events
  const played: ClosedHistoryReaderDeps = { closedYears, sportEvents };
  // @ts-expect-error a crowned cup is not read from the contests its definition counts
  const cup: CrownedCupHistoryDeps = { crownedCups, now, cups };
  // @ts-expect-error a reader of finishes does not stand in for the closed years
  const swapped: ClosedHistoryReaderDeps = { closedYears: finishes };
  return [championship, rescored, history, settled, played, cup, swapped];
};

describe('The readers of closed years and crowned cups (#4016)', () => {
  it('are built on their saved records alone, so nothing of the season being played has to exist for them to be made', () => {
    const saved = {} as ClosedYearReader & CrownedCupReader;

    expect([
      new ClosedChampionshipReader({ closedYears: saved }),
      new ClosedHistoryReader({ closedYears: saved }),
      new CrownedCupHistory({ crownedCups: saved, now: () => new Date() }),
    ]).toHaveLength(3);
  });
});
