/** `SquadsYetToEnterReader`: the league's active teams less those that entered, named with who started. */
import { ContestType } from '@poolmaster/shared/domain';
import { SquadsYetToEnterReader } from '../../../packages/core-api/src/modules/contest-management/squads-yet-to-enter';

const contest = { id: 'contest-1', leagueId: 'league-1', contestType: ContestType.PICK_EM };

function readerOver(names: ReadonlyArray<{ id: string; name: string }>, holding: ReadonlyMap<string, { hasEntered: boolean }>) {
  const findActiveNames = jest.fn(async (_leagueId: string) => [...names]);
  const findSquadsHoldingEntries = jest.fn(async () => holding);
  return { reader: new SquadsYetToEnterReader({ squads: { findActiveNames }, contests: { findSquadsHoldingEntries } }), findActiveNames, findSquadsHoldingEntries };
}

describe('SquadsYetToEnterReader.ofContest', () => {
  it('names the league\'s teams with no entered entry in the order they are read, saying which has started one, and leaves out a team that entered', async () => {
    const { reader, findActiveNames, findSquadsHoldingEntries } = readerOver(
      [{ id: 'absent', name: 'Absent Ants' }, { id: 'entered', name: 'Entered Eagles' }, { id: 'started', name: 'Started Sharks' }],
      new Map([['entered', { hasEntered: true }], ['started', { hasEntered: false }]]),
    );

    await expect(reader.ofContest(contest)).resolves.toEqual([
      { squadId: 'absent', name: 'Absent Ants', hasUnsubmittedEntry: false },
      { squadId: 'started', name: 'Started Sharks', hasUnsubmittedEntry: true },
    ]);
    expect(findActiveNames).toHaveBeenCalledWith('league-1');
    expect(findSquadsHoldingEntries).toHaveBeenCalledWith(contest);
  });

  it('leaves out a team that holds an entry but is no longer active, since nobody waits on it', async () => {
    const { reader } = readerOver([], new Map([['gone', { hasEntered: false }]]));

    await expect(reader.ofContest(contest)).resolves.toEqual([]);
  });
});

describe('SquadsYetToEnterReader.ofContestJustOpened', () => {
  it('names every active team of the league as not started, without reading entries, since Set up takes none', async () => {
    const { reader, findSquadsHoldingEntries } = readerOver([{ id: 'ants', name: 'Ants' }, { id: 'bees', name: 'Bees' }], new Map([['ants', { hasEntered: true }]]));

    await expect(reader.ofContestJustOpened('league-1')).resolves.toEqual([
      { squadId: 'ants', name: 'Ants', hasUnsubmittedEntry: false },
      { squadId: 'bees', name: 'Bees', hasUnsubmittedEntry: false },
    ]);
    expect(findSquadsHoldingEntries).not.toHaveBeenCalled();
  });
});
