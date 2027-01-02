/**
 * The week each of the viewer's own entries is asked for picks on (#4148), against the in-memory
 * world. Every case also asks the entry's own page (`entrySlotRefusals`): a week named here is
 * one the entry can change there, which is the rule the pick saves refuse by.
 */
import { ContestEntryStatus, ContestStatus, ContestType, PickWindow, entrySlotOfCoveredSlot, MatchStatus, PickEmMode, Sport, SportEventStatus, SurvivorWeekCause, SurvivorWeekOutcome, type ContestEntry, type ContestRules, type ContestTypeDefinition, type ContestWithDraw, type SportEventRoundMatchResults } from '@poolmaster/shared/domain';
import { entrySlotRefusals } from '../../../packages/core-api/src/modules/contests/entry-slot-edits';
import { openPickSlots } from '../../../packages/core-api/src/modules/contests/open-pick-slots';
import { ContestService } from '../../../packages/core-api/src/modules/contests/service';
import { entrySlotOfEventInFixture } from '../../support/contest-rows';
import { expectDefined } from '../../support/expect-defined';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { InMemoryGamePicks } from '../../support/in-memory-game-picks';
import { MatchSide, withHomeAway } from '../../support/match-sides';

const HOUR = 60 * 60 * 1000;
const FIRST_LOCK = new Date('2026-09-10T20:00:00.000Z');
const at = (hours: number) => new Date(FIRST_LOCK.getTime() + hours * HOUR);
/** The hours from the first lock to each week's first game; its second is a day after. */
const WEEK_STARTS = [0, 168, 336];

const PICK_EM: ContestRules = { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null };
const RANKED: ContestRules = { ...PICK_EM, rankedTopN: 25 };
const survivor = (lives: number): ContestRules => ({ contestType: ContestType.SURVIVOR, lives, reuseTeamsOnceAllUsed: false });

/** The contest as a type with other facts of its own would have it, such as a weekly pool no type is yet. */
const withFacts = (contest: ContestWithDraw, facts: Partial<ContestTypeDefinition>): ContestWithDraw => ({ ...contest, typeDefinition: { ...contest.typeDefinition, ...facts } });

interface EntryPlan {
  name: string;
  /** The week numbers it is submitted for; the rest are in draft. */
  submitted: readonly number[];
  /** Its pick in a week: the week, and which of that week's two games. */
  picks?: readonly { week: number; game: 0 | 1 }[];
}

/** Three weeks a week apart, each with a game at its first lock and one a day after, for as many contests as a case names. */
function setup() {
  const world = new InMemoryContestWorld();
  const games = new InMemoryGamePicks(world);
  const league = world.addLeague();
  const weeks = WEEK_STARTS.map((starts, index) => {
    const event = world.addSportEvent({ name: `Week ${String(index + 1)}`, startDate: at(starts), sport: Sport.FOOTBALL });
    return { event, games: [games.addGame(event.id, index * 2 + 1, at(starts)), games.addGame(event.id, index * 2 + 2, at(starts + 24))] };
  });
  const readers = games.gameReaders();
  // Each polled week's poll ranks the home team of its first game alone.
  const polled = new Set<number>();
  const findForEvents = jest.fn(async () => [...polled].map((week) => {
    const game = gameOf(week, 0);
    return { seasonSlotId: game.slot.seasonSlotId, setAt: at(-48), ranks: new Map([[expectDefined(game.sides[0]?.sportEventParticipantId ?? undefined), 1]]) };
  }));
  const gameOf = (week: number, game: 0 | 1): SportEventRoundMatchResults => expectDefined(weeks[week - 1]?.games[game]);
  const configurations = world.configurationRepo();
  const gamePicks = games.gamePicks();
  const slotStandings = world.slotStandingRepo();
  const reads = {
    matchups: jest.spyOn(readers.eventGames, 'slotsWithMatchupsKnown'),
    toLock: jest.spyOn(readers.eventGames, 'slotsStillToLock'),
    schedules: jest.spyOn(readers.eventGames, 'slotSchedules'),
    entryPicks: jest.spyOn(gamePicks, 'findByEntriesAndEvents'),
    savedWeeks: jest.spyOn(slotStandings, 'findSettledSurvivorWeeks'),
    rules: jest.spyOn(configurations, 'findRulesByContests'),
    tiebreakers: jest.spyOn(configurations, 'findTiebreakersByContests'),
    polls: findForEvents,
  };
  const deps = { ...world.contestServiceDeps({ gamePicks, ...readers }), configurations, slotStandings, sportEvents: world.sportEventRepo(), eventGames: readers.eventGames, polls: { findForEvents } };
  const asked: { contest: ContestWithDraw; entries: ContestEntry[]; weekSlots: string[] }[] = [];

  const add = async (rules: ContestRules, plans: readonly EntryPlan[], status: ContestStatus = ContestStatus.ACTIVE) => {
    const made = world.addContest(league.id, { name: 'Pool', status, contestType: rules.contestType, sportEventIds: weeks.map(({ event }) => event.id) });
    world.addConfiguration(made.id, { rules });
    const weekSlots = weeks.map(({ event }) => expectDefined(entrySlotOfEventInFixture(made, event.id) ?? undefined));
    const entries = plans.map(({ name, submitted, picks = [] }, index): ContestEntry => {
      for (const { week, game } of picks) {
        const match = gameOf(week, game);
        games.predictions.set(`${name}:${match.id}`, {
          id: `pick-${name}-${match.id}`, contestEntryId: name, sportEventRoundMatchId: match.id, sportEventParticipantId: expectDefined(match.sides[0]?.sportEventParticipantId ?? undefined),
          fedSeasonSeatId: null, confidence: null, pickedAt: at(-99), void: null, settled: null, createdAt: at(-99), updatedAt: at(-99),
        });
      }
      const entry: ContestEntry = {
        id: name, contestId: made.id, squadId: 'squad', entryNumber: index + 1, name, createdAt: at(-99), updatedAt: at(-99),
        slots: weekSlots.map((contestSeasonSlotId, week) => ({ contestSeasonSlotId, status: submitted.includes(week + 1) ? ContestEntryStatus.SUBMITTED : ContestEntryStatus.DRAFT })),
      };
      world.entries.set(entry.id, entry);
      return entry;
    });
    asked.push({ contest: expectDefined(await world.contestRepo().findWithDrawById(made.id)), entries, weekSlots });
  };

  /** The week number each entry is asked for at that hour, null for none, having checked each named week against the entry's own page. */
  const openWeeks = async (hours: number, facts: Partial<ContestTypeDefinition> = {}): Promise<Record<string, number | null>> => {
    const now = at(hours);
    const contests = await Promise.all(asked.map(async (each) => ({ ...each, contest: withFacts(expectDefined(await world.contestRepo().findWithDrawById(each.contest.id)), facts) })));
    const eventsById = await new ContestService(deps).findEventsForContests(contests.map(({ contest }) => contest));
    Object.values(reads).forEach((read) => read.mockClear());
    const open = await openPickSlots(deps, contests, eventsById, now);
    const calls = Object.fromEntries(Object.entries(reads).flatMap(([name, read]) => (read.mock.calls.length === 0 ? [] : [[name, read.mock.calls.length]])));
    const named: Record<string, number | null> = {};
    for (const { contest, entries, weekSlots } of contests) {
      for (const entry of entries) {
        const slot = open.get(entry.id);
        const entrySlot = slot === undefined ? undefined : entrySlotOfCoveredSlot(contest, slot.contestSeasonSlotId) ?? undefined;
        named[entry.id] = entrySlot === undefined ? null : weekSlots.indexOf(entrySlot) + 1;
        if (entrySlot !== undefined) expect((await entrySlotRefusals(deps, contest, [...eventsById.values()], entry, true, now)).get(entrySlot)).toBeNull();
      }
    }
    lastCalls = calls;
    return named;
  };
  let lastCalls: Record<string, number> = {};
  return {
    add, openWeeks, polled, world, weeks,
    /** How often each read ran in the last `openWeeks`. */
    calls: () => lastCalls,
    /** Leaves a week's second game waiting for its second team, or gives it one. */
    setOpponentKnown: (week: number, known: boolean) => {
      const match = gameOf(week, 1);
      games.putMatches([known ? match : { ...match, sides: match.sides.map((side, index) => (index === 1 ? { ...side, sportEventParticipantId: null } : side)) }]);
    },
    /** Ends a game against the team every pick here is on, its first side. */
    lose: (week: number, game: 0 | 1) => games.putMatches([withHomeAway(expectDefined(games.matches.get(gameOf(week, game).id)), { status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 20, awayScore: 10 })]),
    /** Settles a contest's week 1 as each entry's saved outcome, its games kept as they are, and ends its event. */
    settleFirstWeek: async (outcomes: Record<string, typeof SurvivorWeekOutcome.SURVIVED | typeof SurvivorWeekOutcome.ELIMINATED>) => {
      const { contest, weekSlots: [first] } = expectDefined(asked[0]);
      const contestSeasonSlotId = expectDefined(first);
      await world.slotStandingRepo().upsertMany(contest.id, [contestSeasonSlotId], Object.entries(outcomes).map(([contestEntryId, outcome], index) => ({
        contestId: contest.id, contestEntryId, contestSeasonSlotId, position: index + 1, displayPosition: String(index + 1), scoredPickCount: 1, correctPickCount: null,
        totalScore: 0, asOf: at(30), settledAt: at(30), rosterPicks: null,
        survivor: { outcome, cause: SurvivorWeekCause.PICK, livesLost: outcome === SurvivorWeekOutcome.SURVIVED ? 0 : 1 },
      })), []);
      await world.slotStandingRepo().saveSettledSlots(contest.id, [{ contestSeasonSlotId, tiebreakerActual: null, countedGameCount: 2 }]);
      world.setEventStatus(expectDefined(weeks[0]).event.id, SportEventStatus.COMPLETED);
    },
    setGame: (week: number, game: 0 | 1, status: MatchStatus) => games.putMatches([{ ...expectDefined(games.matches.get(gameOf(week, game).id)), status }]),
  };
}

describe('openPickSlots', () => {
  it('asks for a week until its last game locks, and only until its first one locks in a weekly pool whose picks all close together', async () => {
    const { add, openWeeks } = setup();
    await add(PICK_EM, [{ name: 'a', submitted: [1, 2, 3] }]);

    expect(await openWeeks(5)).toEqual({ a: 1 });
    expect(await openWeeks(5, { pickWindow: PickWindow.UNTIL_EVENT_START })).toEqual({ a: 2 });
  });

  it('names a pick\'em week for an entry submitted for it until its last game locks, and for one left in draft only until its first', async () => {
    const { add, openWeeks } = setup();
    await add(PICK_EM, [{ name: 'in', submitted: [1] }, { name: 'draft', submitted: [] }]);

    expect(await openWeeks(-1)).toEqual({ in: 1, draft: 1 });
    expect(await openWeeks(1)).toEqual({ in: 1, draft: 2 });
    expect(await openWeeks(24)).toEqual({ in: 2, draft: 2 });
  });

  it('names no week once every week\'s last game has locked', async () => {
    const { add, openWeeks } = setup();
    await add(PICK_EM, [{ name: 'in', submitted: [1, 2, 3] }]);

    expect(await openWeeks(336 + 23)).toEqual({ in: 3 });
    expect(await openWeeks(336 + 24)).toEqual({ in: null });
  });

  it('names the next week when a week\'s remaining game is postponed, and never a week postponed whole before its first lock', async () => {
    const { add, openWeeks, setGame } = setup();
    await add(PICK_EM, [{ name: 'in', submitted: [1] }]);

    setGame(1, 1, MatchStatus.POSTPONED);
    expect(await openWeeks(1)).toEqual({ in: 2 });
    setGame(2, 0, MatchStatus.POSTPONED);
    setGame(2, 1, MatchStatus.POSTPONED);
    expect(await openWeeks(1)).toEqual({ in: 3 });
  });

  it('names a week still to start only once every team of its games is known', async () => {
    const { add, openWeeks, setOpponentKnown } = setup();
    await add(PICK_EM, [{ name: 'in', submitted: [1] }]);

    setOpponentKnown(2, false);
    expect(await openWeeks(24)).toEqual({ in: 3 });
    setOpponentKnown(2, true);
    expect(await openWeeks(24)).toEqual({ in: 2 });
  });

  it('passes over a week whose event is finished', async () => {
    const { add, openWeeks, world, weeks } = setup();
    await add(PICK_EM, [{ name: 'in', submitted: [1] }]);
    world.setEventStatus(expectDefined(weeks[0]).event.id, SportEventStatus.COMPLETED);

    expect(await openWeeks(1)).toEqual({ in: 2 });
  });

  it('names a ranked week only while a game of its slate is still to lock, and while its poll is awaited', async () => {
    const { add, openWeeks, polled } = setup();
    await add(RANKED, [{ name: 'in', submitted: [1] }]);

    expect(await openWeeks(1)).toEqual({ in: 1 });
    polled.add(1);
    expect(await openWeeks(-1)).toEqual({ in: 1 });
    expect(await openWeeks(1)).toEqual({ in: 2 });
  });

  it('answers each contest by its own slate when a ranked and an unranked pick\'em share a week', async () => {
    const { add, openWeeks, polled } = setup();
    polled.add(1);
    await add(RANKED, [{ name: 'ranked', submitted: [1] }]);
    await add(PICK_EM, [{ name: 'whole', submitted: [1] }]);

    expect(await openWeeks(1)).toEqual({ ranked: 2, whole: 1 });
  });

  it('names a survivor week whose pick is on its later game, and the next once that pick\'s game has locked', async () => {
    const { add, openWeeks } = setup();
    await add(survivor(1), [
      { name: 'later', submitted: [1], picks: [{ week: 1, game: 1 }] },
      { name: 'locked', submitted: [1], picks: [{ week: 1, game: 0 }] },
    ]);

    expect(await openWeeks(-1)).toEqual({ later: 1, locked: 1 });
    expect(await openWeeks(1)).toEqual({ later: 1, locked: 2 });
  });

  it('names a survivor week again when the locked game its one pick is on is called off', async () => {
    const { add, openWeeks, setGame } = setup();
    await add(survivor(1), [{ name: 'in', submitted: [1], picks: [{ week: 1, game: 0 }] }]);

    setGame(1, 0, MatchStatus.CANCELLED);
    expect(await openWeeks(1)).toEqual({ in: 1 });
  });

  it('names no week for a survivor entry whose losing game has just ended, before its week settles, and leaves the team\'s winning entry the next one (#4166)', async () => {
    const { add, openWeeks, lose } = setup();
    await add(survivor(1), [
      { name: 'lost', submitted: [1], picks: [{ week: 1, game: 0 }] },
      { name: 'still', submitted: [1], picks: [{ week: 1, game: 1 }] },
    ]);

    expect(await openWeeks(3)).toEqual({ lost: 2, still: 1 });
    lose(1, 0);
    expect(await openWeeks(3)).toEqual({ lost: null, still: 1 });
    expect(await openWeeks(24)).toEqual({ lost: null, still: 2 });
  });

  it('names no week for a survivor entry its settled week saved as eliminated, and the next for one saved as survived, from what the week saved and not its games (#4166)', async () => {
    const { add, openWeeks, settleFirstWeek, calls } = setup();
    await add(survivor(1), [
      { name: 'eliminated', submitted: [1], picks: [{ week: 1, game: 0 }] },
      { name: 'survived', submitted: [1], picks: [{ week: 1, game: 1 }] },
    ]);

    await settleFirstWeek({ eliminated: SurvivorWeekOutcome.ELIMINATED, survived: SurvivorWeekOutcome.SURVIVED });

    expect(await openWeeks(48)).toEqual({ eliminated: null, survived: 2 });
    expect(calls()).toMatchObject({ savedWeeks: 1 });
    expect(calls()).not.toHaveProperty('schedules');
  });

  it('keeps a survivor entry that lost with a life left asked for its next week', async () => {
    const { add, openWeeks, lose } = setup();
    await add(survivor(2), [{ name: 'lost', submitted: [1], picks: [{ week: 1, game: 0 }] }]);

    lose(1, 0);
    expect(await openWeeks(3)).toEqual({ lost: 2 });
  });

  it('counts the weeks missed by a survivor entry that never submitted one: out at once with one life, still in with two', async () => {
    const one = setup();
    await one.add(survivor(1), [{ name: 'never', submitted: [] }]);
    const two = setup();
    await two.add(survivor(2), [{ name: 'never', submitted: [] }]);

    expect(await one.openWeeks(-1)).toEqual({ never: 1 });
    expect(one.calls()).not.toHaveProperty('rules');
    expect(await one.openWeeks(1)).toEqual({ never: null });
    expect(await two.openWeeks(1)).toEqual({ never: 2 });
    expect(await two.openWeeks(169)).toEqual({ never: null });
  });

  it('names no week, and reads nothing, for a contest that is not live or is not picked slot by slot', async () => {
    const { add, openWeeks, calls } = setup();
    await add(PICK_EM, [{ name: 'open', submitted: [] }], ContestStatus.OPEN);
    await add({ contestType: ContestType.BRACKET }, [{ name: 'bracket', submitted: [1] }]);

    expect(await openWeeks(-1)).toEqual({ open: null, bracket: null });
    expect(calls()).toEqual({});
  });

  it('asks for every contest together: each read once however many contests, and no survivor pick read while no week is under way', async () => {
    const { add, openWeeks, calls, polled } = setup();
    polled.add(1);
    for (const each of ['a', 'b', 'c']) {
      await add(PICK_EM, [{ name: `pick-em-${each}`, submitted: [1] }]);
      await add(RANKED, [{ name: `ranked-${each}`, submitted: [1] }]);
      await add(survivor(1), [{ name: `survivor-${each}`, submitted: [1], picks: [{ week: 1, game: 1 }] }]);
    }

    await openWeeks(-1);
    expect(calls()).toEqual({ matchups: 1, toLock: 1, rules: 1, tiebreakers: 1, polls: 1, schedules: 1 });
    await openWeeks(1);
    expect(calls()).toEqual({ matchups: 1, toLock: 1, rules: 2, tiebreakers: 1, polls: 1, schedules: 2, entryPicks: 1 });
  });
});
