import type { ContestEntry } from '@poolmaster/shared/domain';
import { EntriesWithSquads } from '../../../packages/core-api/src/modules/contest-entries';
import { fakeContestEntryRepo, fakeSquadRepo } from '../../support/repo-fakes';

// An entry and its team's name have two owners (#3995): every board, entry list, page and email
// that names a team reads them joined here.

const T = new Date('2026-11-01T00:00:00.000Z');

function entryOf(id: string, squadId: string): ContestEntry {
  return { id, contestId: 'contest-1', squadId, entryNumber: 1, name: `Entry ${id}`, slots: [], createdAt: T, updatedAt: T };
}

const ENTRIES = [entryOf('e1', 'squad-1'), entryOf('e2', 'squad-2'), entryOf('e3', 'squad-1')];

function reader(names: ReadonlyMap<string, string> = new Map([['squad-1', 'Aces'], ['squad-2', 'Kings']])) {
  const findNames = jest.fn(async (_ids: readonly string[]) => names);
  const entries = fakeContestEntryRepo({
    findOnRosterBoards: jest.fn(async () => ENTRIES),
    findSubmitted: jest.fn(async () => ENTRIES),
    findSubmittedOfSlot: jest.fn(async () => ENTRIES),
    findSubmittedOfContests: jest.fn(async () => ENTRIES),
    findNamesByContest: jest.fn(async () => ENTRIES.map(({ id, squadId, entryNumber, name }) => ({ id, squadId, entryNumber, name }))),
    findListedTo: jest.fn(async () => ENTRIES.map(({ id, squadId, name }) => ({ id, squadId, name, hasEntered: true }))),
    findListedOnGrid: jest.fn(async () => ENTRIES.map(({ id, squadId, name }) => ({ id, squadId, name, hasEntered: false }))),
  });
  return { findNames, entries, reads: new EntriesWithSquads({ entries, squads: fakeSquadRepo({ findNames }) }) };
}

const named = (rows: readonly { id: string; squadName: string }[]) => rows.map((row) => [row.id, row.squadName]);
const ALL_NAMED = [['e1', 'Aces'], ['e2', 'Kings'], ['e3', 'Aces']];

describe('EntriesWithSquads', () => {
  it('names each entry\'s team in the entries\' order, in one read of the names, for every board and list', async () => {
    const { reads, findNames } = reader();

    const answers = [
      await reads.findOnRosterBoard('contest-1'),
      await reads.findOnRosterBoards(['contest-1']),
      await reads.findSubmittedWithSquad('contest-1'),
      await reads.findSubmittedForSlot('contest-1', 'slot-1'),
      await reads.findSubmittedByContestsWithSquad(['contest-1']),
      await reads.findNamesByContestWithSquad('contest-1'),
      await reads.findSummariesListedTo('contest-1', 'squad-1'),
      await reads.findSummariesOfAll('contest-1'),
      await reads.findSummariesOnGrid('contest-1', null),
    ];

    for (const answer of answers) expect(named(answer)).toEqual(ALL_NAMED);
    expect(findNames).toHaveBeenCalledTimes(answers.length);
  });

  it('asks each list for the contest, slot and viewer it was asked for', async () => {
    const { reads, entries } = reader();

    await reads.findOnRosterBoard('contest-1');
    await reads.findSubmittedForSlot('contest-1', 'slot-1');
    await reads.findSummariesListedTo('contest-1', 'squad-1');
    await reads.findSummariesOnGrid('contest-1', null);

    expect(entries.findOnRosterBoards).toHaveBeenCalledWith(['contest-1']);
    expect(entries.findSubmittedOfSlot).toHaveBeenCalledWith('contest-1', 'slot-1');
    expect(entries.findListedTo).toHaveBeenCalledWith('contest-1', 'squad-1');
    expect(entries.findListedOnGrid).toHaveBeenCalledWith('contest-1', null);
  });

  it('answers a draw\'s list with each entry\'s id, name and team alone, not its number', async () => {
    const [first] = await reader().reads.findSummariesOfAll('contest-1');

    expect(first).toEqual({ id: 'e1', name: 'Entry e1', squadId: 'squad-1', squadName: 'Aces' });
  });

  it('leaves out an entry whose team was deleted between the two reads, since the entry went with it', async () => {
    const { reads } = reader(new Map([['squad-1', 'Aces']]));

    expect(named(await reads.findSubmittedWithSquad('contest-1'))).toEqual([['e1', 'Aces'], ['e3', 'Aces']]);
  });

  it('answers one entry with its team\'s name, and null for an entry or a team that is gone', async () => {
    const findById = jest.fn(async (id: string) => ENTRIES.find((entry) => entry.id === id) ?? null);
    const squad = { id: 'squad-1', leagueId: 'league-1', createdBy: 'user-1', name: 'Aces', iconKey: 'CAPTAIN_SMILE_FIELD' as const, status: 'ACTIVE' as const, createdAt: T, updatedAt: T };
    const squads = fakeSquadRepo({ findById: jest.fn(async (id: string) => (id === 'squad-1' ? squad : null)) });
    const reads = new EntriesWithSquads({ entries: fakeContestEntryRepo({ findById }), squads });

    await expect(reads.findByIdWithSquad('e1')).resolves.toEqual({ ...ENTRIES[0], squadName: 'Aces' });
    await expect(reads.findByIdWithSquad('e2')).resolves.toBeNull();
    await expect(reads.findByIdWithSquad('gone')).resolves.toBeNull();
    expect(squads.findNames).not.toHaveBeenCalled();
  });
});
