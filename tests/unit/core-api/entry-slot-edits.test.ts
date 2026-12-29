/**
 * Which slots of an entry its team may still change the picks of (#4110), why not the others, and
 * which its page has results for (#4153): for a contest picked once (a roster, a bracket), one
 * picked game by game (pick'em) and one that holds no picks (squares), against the in-memory world.
 * A survivor entry's reasons are in survivor.test.ts.
 */
import { ContestEntryStatus, ContestStatus, ContestType, LeagueStatus, PickEmMode, SlotPicksRefusal, type ContestEntry, type ContestRules, type ContestWithDraw, type SportEventRoundMatchResults } from '@poolmaster/shared/domain';
import { entryPageSlot, entryResultSlots, entrySlotRefusals } from '../../../packages/core-api/src/modules/contests/entry-slot-edits';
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
  const events = await sportEvents.findContestEvents(read.sportEventIds);
  const eventsRead = jest.spyOn(sportEvents, 'findContestEvents');
  // Each polled week's poll ranks the home team of its first game alone.
  const findForEvents = jest.fn().mockResolvedValue(polledWeeks.map((week) => {
    const game = expectDefined(firstGames[week - 1]);
    return { seasonSlotId: game.slot.seasonSlotId, setAt: at(-48), ranks: new Map([[expectDefined(game.sides[0]?.sportEventParticipantId ?? undefined), 1]]) };
  }));
  const schedulesRead = jest.spyOn(readers.eventGames, 'slotSchedules');
  const deps = { ...world.contestServiceDeps({ predictions: games.predictionRepo(), gamePicks: games.gamePicks(), ...readers }), sportEvents, eventGames: readers.eventGames, polls: { findForEvents } };
  /** Why each week's picks cannot change, null for one whose can. `changes` are to the contest as read, `undated` the weeks (by number) with no time yet. */
  const refusals = async (hours: number, { own = true, changes = {}, undated = [] }: Asked = {}) => {
    const asked = await entrySlotRefusals(deps, contestAs(changes, undated), events, entry, own, at(hours));
    return slotIds.map((id) => asked.get(id));
  };
  const editable = async (hours: number, own = true) => (await refusals(hours, { own })).flatMap((refusal, index) => (refusal === null ? [index + 1] : []));
  const contestAs = (changes: Partial<ContestWithDraw>, undated: readonly number[]): ContestWithDraw => ({
    ...read, coveredSlots: read.coveredSlots.map((slot, index) => (undated.includes(index + 1) ? { ...slot, startsAt: null, locksAt: null } : slot)), ...changes,
  });
  const weekOf = (contestSeasonSlotId: string | undefined) => read.coveredSlots.findIndex((covered) => covered.contestSeasonSlotId === contestSeasonSlotId) + 1;
  /** The week its page opens on, by number. */
  const opensOn = async (hours: number, own = true) => weekOf(entryPageSlot(read, await entrySlotRefusals(deps, read, events, entry, own, at(hours)), at(hours))?.contestSeasonSlotId);
  /** The weeks its page has results for, by number. */
  const results = (hours: number, { own = true, changes = {}, undated = [] }: Asked = {}) => entryResultSlots(contestAs(changes, undated), events, own, at(hours)).map(weekOf);
  return { refusals, editable, opensOn, results, locksRead, eventsRead, findForEvents, schedulesRead, weekIds: weeks.map((week) => week.id) };
}

interface Asked {
  own?: boolean;
  changes?: Partial<ContestWithDraw>;
  undated?: readonly number[];
}

const PICK_EM = { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null };

describe('entrySlotRefusals — which weeks a team may still change, and why not the others', () => {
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

describe('entrySlotRefusals — the reason each week gives (#4153)', () => {
  const { NOT_OWN_ENTRY, LEAGUE_READ_ONLY, CONTEST_NOT_PICKING, DRAWN, NO_LOCK_YET, NOT_SUBMITTED_IN_TIME, LOCKED } = SlotPicksRefusal;

  it.each([ContestType.PICK_EM, ContestType.SURVIVOR, ContestType.BRACKET, ContestType.TIERED, ContestType.SQUARES])(
    'says another team\'s %s entry is not the viewer\'s, on every slot', async (contestType) => {
      const { refusals } = await setup(contestType, undefined);

      expect(new Set(await refusals(-1, { own: false }))).toEqual(new Set([NOT_OWN_ENTRY]));
    },
  );

  it('says of each pick\'em week whether it has locked, was never submitted, or has no time yet', async () => {
    const { refusals } = await setup(ContestType.PICK_EM, PICK_EM);

    expect(await refusals(24)).toEqual([LOCKED, null]);
    expect(await refusals(200)).toEqual([LOCKED, NOT_SUBMITTED_IN_TIME]);
  });

  it('says a week with no time and no game to lock has no lock yet, rather than that it has locked', async () => {
    const { refusals, locksRead } = await setup(ContestType.PICK_EM, PICK_EM);
    locksRead.mockResolvedValue(new Set());

    expect(await refusals(24, { undated: [2] })).toEqual([LOCKED, NO_LOCK_YET]);
  });

  it('says a lineup has no lock yet while one of its events has none, though another has locked, and that it is locked once each has', async () => {
    const { refusals } = await setup(ContestType.TIERED, undefined);

    expect((await refusals(1, { undated: [2] }))[0]).toBe(NO_LOCK_YET);
    expect((await refusals(169))[0]).toBe(LOCKED);
  });

  it('says a drawn lineup is drawn, a contest in Set up or final takes no picks, and an inactive league is read-only', async () => {
    const { refusals } = await setup(ContestType.RANDOM_DRAW, undefined);

    expect((await refusals(-1, { changes: { drawnAt: at(-2) } }))[0]).toBe(DRAWN);
    expect((await refusals(-1, { changes: { status: ContestStatus.DRAFT } }))[0]).toBe(CONTEST_NOT_PICKING);
    expect((await refusals(-1, { changes: { status: ContestStatus.COMPLETED } }))[0]).toBe(CONTEST_NOT_PICKING);
    expect((await refusals(-1, { changes: { leagueStatus: LeagueStatus.INACTIVE } }))[0]).toBe(LEAGUE_READ_ONLY);
  });

  it('says the viewer\'s own squares entry takes no picks', async () => {
    const { refusals } = await setup(ContestType.SQUARES, undefined);

    expect(new Set(await refusals(-1))).toEqual(new Set([CONTEST_NOT_PICKING]));
  });
});

describe('entryResultSlots — the weeks an entry\'s page has results for (#4153)', () => {
  const { OPEN, ACTIVE, COMPLETED } = ContestStatus;

  it.each<[string, ContestType, ContestStatus, number, boolean, number[]]>([
    ['another team\'s pick\'em weeks, each once it has locked', ContestType.PICK_EM, ACTIVE, 1, false, [1]],
    ['the viewer\'s own pick\'em weeks, every one of a live contest', ContestType.PICK_EM, ACTIVE, 1, true, [1, 2]],
    ['the viewer\'s own survivor weeks, every one of a live contest', ContestType.SURVIVOR, ACTIVE, 1, true, [1, 2]],
    ['no week of an open contest, the viewer\'s own or not', ContestType.PICK_EM, OPEN, -1, true, []],
    ['every week of a final contest', ContestType.PICK_EM, COMPLETED, 1, false, [1, 2]],
    ['a lineup\'s events, each once it has locked, the viewer\'s own too', ContestType.TIERED, ACTIVE, 1, true, [1]],
    ['nothing of a bracket before its first lock, the viewer\'s own too', ContestType.BRACKET, ACTIVE, -1, true, []],
    ['nothing of a squares entry, whose board is its contest\'s', ContestType.SQUARES, COMPLETED, 200, true, []],
  ])('offers %s', async (_state, contestType, status, hours, own, weeks) => {
    const { results } = await setup(contestType, undefined, status);

    expect(results(hours, { own })).toEqual(weeks);
  });

  it('offers a drawn lineup\'s events before any has locked, the draw having revealed them', async () => {
    const { results } = await setup(ContestType.RANDOM_DRAW, undefined, OPEN);

    expect(results(-1, { own: false })).toEqual([]);
    expect(results(-1, { own: false, changes: { drawnAt: at(-2) } })).toEqual([1, 2]);
  });

  it('leaves out the viewer\'s own week with no time while the contest is live, and offers it once the contest is final, as a week cancelled before it was dated', async () => {
    const { results } = await setup(ContestType.PICK_EM, PICK_EM);

    expect(results(1, { undated: [2] })).toEqual([1]);
    expect(results(1, { undated: [2], changes: { status: COMPLETED } })).toEqual([1, 2]);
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
