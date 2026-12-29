import { ContestType, type Contest } from '@poolmaster/shared/domain';
import type { ContestEntryStandingResult, ContestEntryWithSquad } from '@poolmaster/shared/db';
import { readFinalPlaces, readFinalStandings, type FinalPlacesReadDeps, type FinalStandingsReadDeps } from '../../../packages/core-api/src/modules/contests/final-standings';
import { buildContest, buildContestConfiguration } from '../../factories';
import { fakeContestConfigurationRepo } from '../../support/repo-fakes';

// A settled contest's final places (#845 F1, #863): the order the championship and the final
// results email take, from the frozen standings alone.

const T = new Date('2026-11-01T00:00:00.000Z');

function entry(id: string, entryNumber: number, name: string): ContestEntryWithSquad {
  return { id, contestId: 'pool', squadId: `squad-${id}`, squadName: `Squad ${id}`, entryNumber, name, slots: [], createdAt: T, updatedAt: T };
}

function standing(contestEntryId: string, position: number | null): ContestEntryStandingResult {
  return {
    id: `standing-${contestEntryId}`, contestId: 'pool', contestEntryId, position, displayPosition: position === null ? null : String(position),
    scoredPickCount: 1, correctPickCount: null, totalScore: position === null ? null : 10 - position, asOf: T, settledAt: T,
  };
}

function deps(standings: ContestEntryStandingResult[], entries: ContestEntryWithSquad[], configurations = fakeContestConfigurationRepo()): FinalStandingsReadDeps & FinalPlacesReadDeps {
  return {
    standings: { findByContest: async () => standings },
    entries: { findNamesByContest: async () => entries },
    entriesWithSquads: { findNamesByContestWithSquad: async () => entries },
    configurations,
  };
}

const squares: Contest = buildContest({ id: 'pool', contestType: ContestType.SQUARES });
const tiered: Contest = buildContest({ id: 'pool', contestType: ContestType.TIERED });
const strokePlay = buildContestConfiguration({ contestId: 'pool' });

describe('readFinalStandings', () => {
  it('orders places best first, entries sharing a place by entry number then name, and unplaced entries last', async () => {
    const final = await readFinalStandings(deps(
      [standing('unplaced', null), standing('b', 1), standing('a', 1), standing('c', 1), standing('late', null)],
      [entry('unplaced', 1, 'Zed'), entry('late', 1, 'Yan'), entry('a', 1, 'Bravo'), entry('b', 1, 'Alpha'), entry('c', 2, 'Alpha')],
    ), squares);

    expect(final.entries.map((row) => [row.entryId, row.position])).toEqual([['b', 1], ['a', 1], ['c', 1], ['late', null], ['unplaced', null]]);
    expect(final.scoringDefinitionId).toBeNull();
  });

  it('leaves out a standing whose entry has since been removed', async () => {
    const final = await readFinalStandings(deps([standing('gone', 1), standing('a', 2)], [entry('a', 1, 'Alpha')]), squares);

    expect(final.entries.map((row) => row.entryId)).toEqual(['a']);
  });

  it('gives settlement a roster contest\'s places without reading its configuration', async () => {
    const findForEditByContest = jest.fn(async () => strokePlay);

    const places = await readFinalPlaces(deps([standing('b', 2), standing('a', 1)], [entry('a', 1, 'Alpha'), entry('b', 1, 'Bravo')], fakeContestConfigurationRepo({ findForEditByContest })), 'pool');

    expect(places.map((row) => [row.squadId, row.position])).toEqual([['squad-a', 1], ['squad-b', 2]]);
    expect(findForEditByContest).not.toHaveBeenCalled();
  });

  it('names a roster contest\'s scoring definition, which writes its totals', async () => {
    const final = await readFinalStandings(deps([standing('a', 1)], [entry('a', 1, 'Alpha')], fakeContestConfigurationRepo({ findForEditByContest: async () => strokePlay })), tiered);

    expect(final.scoringDefinitionId).toBe('STROKES_TO_PAR_TOTAL');
  });

  it('names no scoring definition for a count contest, even where its configuration holds one', async () => {
    const final = await readFinalStandings(deps([standing('a', 1)], [entry('a', 1, 'Alpha')], fakeContestConfigurationRepo({ findForEditByContest: async () => strokePlay })), squares);

    expect(final.scoringDefinitionId).toBeNull();
  });

  it('reads no configuration for a roster contest that ended with no standings, and names no scoring definition', async () => {
    const findByContest = jest.fn(async () => strokePlay);
    const final = await readFinalStandings(deps([], [entry('a', 1, 'Alpha')], fakeContestConfigurationRepo({ findForEditByContest: findByContest })), tiered);

    expect(final).toEqual({ scoringDefinitionId: null, entries: [] });
    expect(findByContest).not.toHaveBeenCalled();
  });

  it('names no scoring definition for a roster contest whose configuration is gone', async () => {
    const final = await readFinalStandings(deps([standing('a', 1)], [entry('a', 1, 'Alpha')]), tiered);

    expect(final.scoringDefinitionId).toBeNull();
  });
});
