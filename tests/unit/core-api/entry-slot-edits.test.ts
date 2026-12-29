/**
 * Which slots of an entry its team may still change the picks of (#4110), for a contest picked
 * once (a roster, a bracket), one picked game by game (pick'em) and one that holds no picks
 * (squares), against the in-memory world. A survivor entry's are in survivor.test.ts.
 */
import { ContestEntryStatus, ContestStatus, ContestType, PickEmMode, type ContestEntry, type ContestRules } from '@poolmaster/shared/domain';
import { editableEntrySlots } from '../../../packages/core-api/src/modules/contests/entry-slot-edits';
import { entrySlotOfEventInFixture } from '../../support/contest-rows';
import { expectDefined } from '../../support/expect-defined';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { InMemoryGamePicks } from '../../support/in-memory-game-picks';

const HOUR = 60 * 60 * 1000;
const FIRST_LOCK = new Date('2026-09-10T20:00:00.000Z');
const at = (hours: number) => new Date(FIRST_LOCK.getTime() + hours * HOUR);

/** A contest on two weeks a week apart, each with a game at its start and one a day after, and one entry submitted for the first week alone. */
async function setup(contestType: ContestType, rules: ContestRules | undefined, status: ContestStatus = ContestStatus.ACTIVE) {
  const world = new InMemoryContestWorld();
  const games = new InMemoryGamePicks(world);
  const weeks = [0, 168].map((starts, index) => {
    const week = world.addSportEvent({ name: `Week ${String(index + 1)}`, startDate: at(starts) });
    games.addGame(week.id, index * 2 + 1, at(starts));
    games.addGame(week.id, index * 2 + 2, at(starts + 24));
    return week;
  });
  const contest = world.addContest(world.addLeague().id, { name: 'Pool', status, contestType, sportEventIds: weeks.map((week) => week.id) });
  world.addConfiguration(contest.id, rules === undefined ? {} : { rules });
  const slotIds = [...new Set(weeks.map((week) => expectDefined(entrySlotOfEventInFixture(contest, week.id) ?? undefined)))];
  const entry: ContestEntry = {
    id: 'entry', contestId: contest.id, squadId: 'squad', entryNumber: 1, name: 'Mine', createdAt: at(-99), updatedAt: at(-99),
    slots: slotIds.map((contestSeasonSlotId, index) => ({ contestSeasonSlotId, status: index === 0 ? ContestEntryStatus.SUBMITTED : ContestEntryStatus.DRAFT })),
  };
  const read = expectDefined(await world.contestRepo().findWithDrawById(contest.id));
  const readers = games.gameReaders();
  const locksRead = jest.spyOn(readers.eventGames, 'slotsStillToLock');
  const sportEvents = world.sportEventRepo();
  const eventsRead = jest.spyOn(sportEvents, 'findContestEvents');
  const deps = { ...world.contestServiceDeps({ predictions: games.predictionRepo(), ...readers }), sportEvents, eventGames: readers.eventGames };
  const editable = async (hours: number, own = true) => {
    const slots = await editableEntrySlots(deps, read, entry, own, at(hours));
    return slotIds.flatMap((id, index) => (slots.has(id) ? [index + 1] : []));
  };
  return { editable, locksRead, eventsRead, weekIds: weeks.map((week) => week.id) };
}

const PICK_EM: ContestRules = { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null };

describe('editableEntrySlots', () => {
  it('keeps a submitted pick\'em week until its last game locks, and a later week from the start', async () => {
    const { editable } = await setup(ContestType.PICK_EM, PICK_EM);

    expect(await editable(-1)).toEqual([1, 2]);
    expect(await editable(1)).toEqual([1, 2]);
    expect(await editable(24)).toEqual([2]);
  });

  it('drops a pick\'em week left in draft at its first lock, though its last game is still to lock, and reads no lock for it', async () => {
    const { editable, locksRead, weekIds } = await setup(ContestType.PICK_EM, PICK_EM);

    expect(await editable(169)).toEqual([]);
    expect(locksRead.mock.calls.map(([sportEventIds]) => sportEventIds)).toEqual([[weekIds[0]]]);
  });

  it('asks which weeks have a game still to lock of the weeks still open alone, in one read', async () => {
    const { editable, locksRead } = await setup(ContestType.PICK_EM, PICK_EM);

    await editable(1);

    expect(locksRead).toHaveBeenCalledTimes(1);
    expect(locksRead.mock.calls[0]?.[1]).toHaveLength(2);
  });

  it('keeps a bracket\'s one slot until its first lock, reading no game', async () => {
    const { editable, locksRead } = await setup(ContestType.BRACKET, { contestType: ContestType.BRACKET });

    expect(await editable(-1)).toContain(1);
    expect(locksRead).not.toHaveBeenCalled();
  });

  it('keeps a roster while one of its events is still to lock, and drops it once all have', async () => {
    const { editable } = await setup(ContestType.TIERED, undefined);

    expect(await editable(1)).toContain(1);
    expect(await editable(169)).toEqual([]);
  });

  it('is none, with nothing read, for another team\'s entry and for a squares entry, which holds boxes and no picks', async () => {
    const others = await setup(ContestType.PICK_EM, PICK_EM);
    const squares = await setup(ContestType.SQUARES, undefined);

    expect(await others.editable(-1, false)).toEqual([]);
    expect(await squares.editable(-1)).toEqual([]);
    expect(others.eventsRead).not.toHaveBeenCalled();
    expect(squares.eventsRead).not.toHaveBeenCalled();
  });

  it('is none for a final contest, with no lock read', async () => {
    const { editable, locksRead } = await setup(ContestType.PICK_EM, PICK_EM, ContestStatus.COMPLETED);

    expect(await editable(-1)).toEqual([]);
    expect(locksRead).not.toHaveBeenCalled();
  });
});
