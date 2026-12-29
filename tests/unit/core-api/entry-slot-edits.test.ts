/**
 * Which slots of an entry its team may still change the picks of (#4110), for a contest picked
 * once (a roster, a bracket), one picked game by game (pick'em) and one that holds no picks
 * (squares), against the in-memory world. A survivor entry's are in survivor.test.ts.
 */
import { ContestEntryStatus, ContestStatus, ContestType, PickEmMode, entrySlotOfCoveredSlot, type ContestEntry, type ContestRules, type SportEventRoundMatchResults } from '@poolmaster/shared/domain';
import { editableEntrySlots, entryPageSlot } from '../../../packages/core-api/src/modules/contests/entry-slot-edits';
import { ContestService } from '../../../packages/core-api/src/modules/contests/service';
import { entrySlotOfEventInFixture } from '../../support/contest-rows';
import { expectDefined } from '../../support/expect-defined';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { InMemoryGamePicks } from '../../support/in-memory-game-picks';

const HOUR = 60 * 60 * 1000;
const FIRST_LOCK = new Date('2026-09-10T20:00:00.000Z');
const at = (hours: number) => new Date(FIRST_LOCK.getTime() + hours * HOUR);

/** A contest on two weeks a week apart, each with a game at its start and one a day after, and one entry submitted for the first week alone. */
async function setup(contestType: ContestType, rules: ContestRules | undefined, status: ContestStatus = ContestStatus.ACTIVE, polledWeeks: readonly number[] = []) {
  const world = new InMemoryContestWorld();
  const games = new InMemoryGamePicks(world);
  const firstGames: SportEventRoundMatchResults[] = [];
  const weeks = [0, 168].map((starts, index) => {
    const week = world.addSportEvent({ name: `Week ${String(index + 1)}`, startDate: at(starts) });
    firstGames.push(games.addGame(week.id, index * 2 + 1, at(starts)));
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
  // Each polled week's poll ranks the home team of its first game alone.
  const findForEvents = jest.fn().mockResolvedValue(polledWeeks.map((week) => {
    const game = expectDefined(firstGames[week - 1]);
    return { seasonSlotId: game.slot.seasonSlotId, setAt: at(-48), ranks: new Map([[expectDefined(game.sides[0]?.sportEventParticipantId ?? undefined), 1]]) };
  }));
  const schedulesRead = jest.spyOn(readers.eventGames, 'slotSchedules');
  const deps = { ...world.contestServiceDeps({ predictions: games.predictionRepo(), gamePicks: games.gamePicks(), ...readers }), sportEvents, eventGames: readers.eventGames, polls: { findForEvents } };
  const editable = async (hours: number, own = true) => {
    const slots = await editableEntrySlots(deps, read, entry, own, at(hours));
    return slotIds.flatMap((id, index) => (slots.has(id) ? [index + 1] : []));
  };
  /** The week `MyContestEntrySummaryDto.openPickSlot` names at that hour (#3980), as a week number, or null. */
  const openPickWeek = async (hours: number) => {
    const service = new ContestService({ ...deps, now: () => at(hours) });
    const open = (await service.findOpenPickSlots([read], await service.findEventsForContests([read]))).get(read.id);
    if (open === undefined) return null;
    return slotIds.indexOf(entrySlotOfCoveredSlot(read, open) ?? open) + 1;
  };
  /** The week its page opens on, by number. */
  const opensOn = async (hours: number, own = true) => {
    const slot = entryPageSlot(read, await editableEntrySlots(deps, read, entry, own, at(hours)), at(hours));
    return read.coveredSlots.findIndex((covered) => covered.contestSeasonSlotId === slot?.contestSeasonSlotId) + 1;
  };
  return { editable, openPickWeek, opensOn, locksRead, eventsRead, findForEvents, schedulesRead, weekIds: weeks.map((week) => week.id) };
}

const PICK_EM = { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null };

describe('editableEntrySlots', () => {
  it('keeps a submitted pick\'em week until its last game locks, and a later week from the start', async () => {
    const { editable } = await setup(ContestType.PICK_EM, PICK_EM);

    expect(await editable(-1)).toEqual([1, 2]);
    expect(await editable(1)).toEqual([1, 2]);
    expect(await editable(24)).toEqual([2]);
  });

  it('names as a live pick\'em\'s open pick slot only a week the entry can still change: before each week\'s first lock that week, and never a week past its first lock (#3980, #4148)', async () => {
    const { editable, openPickWeek } = await setup(ContestType.PICK_EM, PICK_EM);

    for (const hours of [-1, 1, 23, 25, 167, 169, 191, 193]) {
      const open = await openPickWeek(hours);
      if (open !== null) expect(await editable(hours)).toContain(open);
    }
    expect([await openPickWeek(-1), await openPickWeek(1), await openPickWeek(169)]).toEqual([1, 2, null]);
  });

  it('stops naming a pick\'em week as the open pick slot at its first lock, while the entry\'s own read still takes changes to its later games until the last locks (#4148)', async () => {
    const { editable, openPickWeek } = await setup(ContestType.PICK_EM, PICK_EM);

    expect(await editable(1)).toContain(1);
    expect(await openPickWeek(1)).not.toBe(1);
    expect(await editable(24)).not.toContain(1);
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

  it('drops a ranked pick\'em week once its slate has locked, though a game off the slate has not, and keeps one whose poll has not arrived, reading the games of the polled week alone', async () => {
    const { editable, schedulesRead, weekIds } = await setup(ContestType.PICK_EM, { ...PICK_EM, rankedTopN: 25 }, ContestStatus.ACTIVE, [1]);

    expect(await editable(-1)).toEqual([1, 2]);
    expect(await editable(1)).toEqual([2]);
    expect(schedulesRead.mock.calls.map(([sportEventIds]) => sportEventIds)).toEqual([[weekIds[0]], [weekIds[0]]]);
  });

  it('reads no game of a ranked pick\'em with no poll yet, and no poll of an unranked one', async () => {
    const waiting = await setup(ContestType.PICK_EM, { ...PICK_EM, rankedTopN: 25 });
    const unranked = await setup(ContestType.PICK_EM, PICK_EM);

    expect(await waiting.editable(1)).toEqual([1, 2]);
    expect(waiting.schedulesRead).not.toHaveBeenCalled();
    expect(await unranked.editable(1)).toEqual([1, 2]);
    expect(unranked.findForEvents).not.toHaveBeenCalled();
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

describe('entryPageSlot — the week an entry\'s page opens on', () => {
  it('is the week being picked for the entry\'s own team, and the latest week that has locked for anyone else', async () => {
    const { opensOn } = await setup(ContestType.PICK_EM, PICK_EM);

    expect([await opensOn(1), await opensOn(1, false)]).toEqual([2, 1]);
    expect(await opensOn(169, false)).toBe(2);
  });

  it('is the first week before any has locked, whoever is looking', async () => {
    const { opensOn } = await setup(ContestType.PICK_EM, PICK_EM);

    expect([await opensOn(-1), await opensOn(-1, false)]).toEqual([1, 1]);
  });

  it('is the latest locked event of a lineup picked once, whose picks can no longer change, not the event still to come', async () => {
    const { opensOn } = await setup(ContestType.RANDOM_DRAW, undefined);

    expect(await opensOn(1, false)).toBe(1);
  });
});
