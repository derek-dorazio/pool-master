/** `SquadsYetToEnterReader`: the league's active teams less those that entered, named with who started. */
import { ContestType } from '@poolmaster/shared/domain';
import { SquadsYetToEnterReader } from '../../../packages/core-api/src/modules/contest-management/squads-yet-to-enter';
import { typeDefinitionOf } from '../../support/contest-type-definitions';

const contest = { id: 'contest-1', leagueId: 'league-1', typeDefinition: typeDefinitionOf(ContestType.PICK_EM) };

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

    await expect(reader.ofContest(contest)).resolves.toEqual({
      squadsYetToEnter: [
        { squadId: 'absent', name: 'Absent Ants', hasUnsubmittedEntry: false },
        { squadId: 'started', name: 'Started Sharks', hasUnsubmittedEntry: true },
      ],
      nobodyHasEntered: false,
    });
    expect(findActiveNames).toHaveBeenCalledWith('league-1');
    expect(findSquadsHoldingEntries).toHaveBeenCalledWith(contest);
  });

  it('leaves out a team that holds an entry but is no longer active, since nobody waits on it', async () => {
    const { reader } = readerOver([], new Map([['gone', { hasEntered: false }]]));

    await expect(reader.ofContest(contest)).resolves.toEqual({ squadsYetToEnter: [], nobodyHasEntered: true });
  });

  it.each([
    ['no team holds an entry', new Map<string, { hasEntered: boolean }>(), true],
    ['the only entry is started and not submitted', new Map([['ants', { hasEntered: false }]]), true],
    ['one of two teams has entered', new Map([['ants', { hasEntered: true }], ['bees', { hasEntered: false }]]), false],
    ['the only team that entered is no longer active, though every active team is still to enter', new Map([['gone', { hasEntered: true }]]), false],
  ])('answers whether nobody has entered when %s', async (_label, holding, nobodyHasEntered) => {
    const { reader } = readerOver([{ id: 'ants', name: 'Ants' }, { id: 'bees', name: 'Bees' }], holding);

    await expect(reader.ofContest(contest)).resolves.toMatchObject({ nobodyHasEntered });
  });
});

describe('SquadsYetToEnterReader.ofContestJustOpened', () => {
  it('names every active team of the league as not started and says nobody has entered, without reading entries, since Set up takes none', async () => {
    const { reader, findSquadsHoldingEntries } = readerOver([{ id: 'ants', name: 'Ants' }, { id: 'bees', name: 'Bees' }], new Map([['ants', { hasEntered: true }]]));

    await expect(reader.ofContestJustOpened('league-1')).resolves.toEqual({
      squadsYetToEnter: [
        { squadId: 'ants', name: 'Ants', hasUnsubmittedEntry: false },
        { squadId: 'bees', name: 'Bees', hasUnsubmittedEntry: false },
      ],
      nobodyHasEntered: true,
    });
    expect(findSquadsHoldingEntries).not.toHaveBeenCalled();
  });
});
