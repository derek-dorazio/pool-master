/**
 * The event play's contract: the rounds, head-to-head matches, Games, FIELD results and the Season
 * slot reads and writes of the in-memory sport events store, the same cases against their Prisma
 * adapters (rules/testing-rules.md §2 *In-memory fakes*). A bracket is played in a football league
 * (head to head), a FIELD round in a golf league. The store's copy of the in-play rule
 * (`recordEventNotification`) is held to `gameInPlayWhere` here.
 */
import { randomUUID } from 'node:crypto';
import type { SlotResultsBatchRepository, SportEventRoundMatchWrite } from '@poolmaster/shared/db';
import {
  EventGrouping,
  GameSideStatus,
  HomeAway,
  LockSource,
  MatchEnding,
  MatchSideOutcome,
  MatchStatus,
  ParticipantStandingStatus,
  PeriodKind,
  ProviderCode,
  SeasonSlotStatus,
  Sport,
  scoresDueSince,
  StartPrecision,
  vendorPlace,
  type EnterableFactsWrite,
} from '@poolmaster/shared/domain';
import { expectDefined } from '../../support/expect-defined';
import { FED_FACTS, FEED_SOURCE } from '../../support/fed-facts';
import { resultsOfEvents } from '../../support/match-rows';
import { inMemoryMatchReads } from '../../support/in-memory-match-reads';
import { InMemorySportEvents } from '../../support/in-memory-sport-events';
import { getAppPrisma, integrationAdapters, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { expectSameStatementCount } from '../query-scaling';
import { describeRepositoryContract } from '../repository-contract';
import { afterSportEventsWorlds, at, byText, DAY, ids, inMemorySportEvents, NOW, postgresSportEvents, type SeededLeague, type SportEventsWorld } from './sport-events-world';
import { feedWrite } from '../../support/feed-bracket-load';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await afterSportEventsWorlds();
  await teardownIntegrationTests();
});

const HOUR = 60 * 60 * 1000;

/** The sport events' world, with the leaderboard batcher's read of several slots' results. */
interface PlayWorld extends SportEventsWorld {
  slotResults: SlotResultsBatchRepository;
}

async function postgresPlay(): Promise<PlayWorld> {
  return { ...(await postgresSportEvents()), slotResults: integrationAdapters(getAppPrisma()).slotResultsBatch };
}

function inMemoryPlay(): PlayWorld {
  const store = new InMemorySportEvents();
  return { ...inMemorySportEvents(store), slotResults: inMemoryMatchReads(() => store.wholeMatches()) };
}

/** A side of a match being loaded: its team's field row or none, home on side 1. */
const side = (sideNumber: number, sportEventParticipantId: string | null) => ({ sideNumber, sportEventParticipantId, homeAway: sideNumber === 1 ? HomeAway.HOME : HomeAway.AWAY });

/** One match of a bracket being loaded, its id chosen here. */
function matchWrite(roundNumber: number, matchNumber: number, teams: readonly [string | null, string | null], extra: Partial<SportEventRoundMatchWrite> = {}): SportEventRoundMatchWrite {
  return {
    id: randomUUID(), roundNumber, matchNumber, sides: [side(1, teams[0]), side(2, teams[1])], isNeutralSite: false,
    scheduledDate: at(roundNumber * 7), scheduledDatePrecision: StartPrecision.DATE_TIME, advancesToMatchId: null, advancesToSideNumber: null, loserAdvancesToMatchId: null, loserAdvancesToSideNumber: null, seedGroupId: null, gameOneLock: null,
    ...extra,
  };
}

/** A football event of `rounds` rounds with a team for each name. Answers its id and each team's field row by name. */
async function h2hEvent(w: SportEventsWorld, league: SeededLeague, teams: readonly string[], { rounds = 2, startsInDays = 7 } = {}) {
  const event = await w.event(league, { startsAt: at(startsInDays) });
  await w.roundsOn(event, rounds);
  const rows = new Map<string, string>();
  for (const name of teams) rows.set(name, await w.enter(event, await w.participant(league.id, `${name} ${randomUUID().slice(0, 4)}`)));
  return { event, rowOf: (name: string) => rows.get(name) ?? '' };
}

/** A four-team bracket: two semifinals feeding a final, loaded. Answers its matches' ids. */
async function fourTeamBracket(w: SportEventsWorld, event: string, rowOf: (name: string) => string) {
  const final = matchWrite(2, 1, [null, null]);
  const semiOne = matchWrite(1, 1, [rowOf('A'), rowOf('B')], { advancesToMatchId: final.id, advancesToSideNumber: 1 });
  const semiTwo = matchWrite(1, 2, [rowOf('C'), rowOf('D')], { advancesToMatchId: final.id, advancesToSideNumber: 2 });
  await w.matches.replaceBracket(event, feedWrite([final, semiTwo, semiOne]));
  return { final: final.id, semiOne: semiOne.id, semiTwo: semiTwo.id };
}

/** The match with this id as the event's match read gives it. */
async function matchOf(w: SportEventsWorld, event: string, id: string) {
  const match = (await w.matches.findResultsBySportEvent(event)).find((each) => each.id === id);
  if (!match) throw new Error(`No match ${id}`);
  return match;
}

/** The feed's id for a Game, saved on it as its placement sync does. */
function mapGame(w: SportEventsWorld, sportEventId: string, gameId: string, externalId: string): Promise<void> {
  return w.games.applySync({ enterableFacts: FED_FACTS, sportEventId, providerCode: ProviderCode.BALLDONTLIE, created: [], mapped: [{ sportEventRoundMatchGameId: gameId, externalId }], moved: [], rescheduled: [], scores: [], periods: [] });
}

/** A golf event of `rounds` rounds with a golfer for each name. */
async function fieldEvent(w: SportEventsWorld, league: SeededLeague, golfers: readonly string[], rounds = 2) {
  const event = await w.event(league, { startsAt: at(7) });
  await w.roundsOn(event, rounds);
  const rows = new Map<string, string>();
  for (const name of golfers) rows.set(name, await w.enter(event, await w.participant(league.id, name)));
  return { event, rowOf: (name: string) => rows.get(name) ?? '' };
}

const fieldSide = (sportEventParticipantId: string, score: number, position: number) => ({
  sportEventParticipantId, score, scoreToPar: score - 72, periodsCompleted: 18, position, startPosition: null, status: GameSideStatus.FINISHED,
});

const standing = (sportEventParticipantId: string, position: number) => ({
  sportEventParticipantId, position, displayPosition: String(position), status: ParticipantStandingStatus.ACTIVE, asOf: NOW, total: 70 + position, scoreToPar: position - 2,
});

describeRepositoryContract<PlayWorld>(
  'Sport event play',
  { postgres: postgresPlay, inMemory: inMemoryPlay },
  (world) => {
    describe('SportEventRoundRepository.findBySportEvent', () => {
      it('answers the event\'s rounds by number with their dates, not another event\'s', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(7) });
        const other = await w.event(league, { startsAt: at(14) });
        await w.roundsOn(event, 3);
        await w.roundsOn(other, 1);
        expect((await w.rounds.findBySportEvent(event)).map((round) => [round.roundNumber, round.scheduledDate])).toEqual([[1, at(7)], [2, at(8)], [3, at(9)]]);
      });
    });

    describe('SportEventRoundRepository.findByNumber', () => {
      it('answers the event\'s round of the number, and null for a number only another event has', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(7) });
        const other = await w.event(league, { startsAt: at(14) });
        await w.roundsOn(event, 2);
        await w.roundsOn(other, 3);
        expect(await w.rounds.findByNumber(event, 2)).toEqual((await w.rounds.findBySportEvent(event)).find((round) => round.roundNumber === 2));
        expect(await w.rounds.findByNumber(event, 2)).toMatchObject({ sportEventId: event, roundNumber: 2, scheduledDate: at(8) });
        expect(await w.rounds.findByNumber(event, 3)).toBeNull();
      });
    });

    describe('SportEventRoundRepository.findIdByNumber', () => {
      it('answers the id of the event\'s round of the number, and null for a number only another event has', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(7) });
        const other = await w.event(league, { startsAt: at(14) });
        await w.roundsOn(event, 2);
        await w.roundsOn(other, 3);
        expect(await w.rounds.findIdByNumber(event, 2)).toBe((await w.rounds.findBySportEvent(event)).find((round) => round.roundNumber === 2)?.id);
        expect(await w.rounds.findIdByNumber(event, 3)).toBeNull();
      });
    });

    describe('SportEventRoundRepository.createMany', () => {
      it('creates rounds in the event\'s own slot, and refuses a round in a slot the event does not play', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(7) });
        const other = await w.event(league, { startsAt: at(14) });
        const [slot] = (await w.events.findSlots([event])).get(event) ?? [];
        const [otherSlot] = (await w.events.findSlots([other])).get(other) ?? [];
        await w.rounds.createMany([{ sportEventId: event, seasonSlotId: slot.id, roundNumber: 1, scheduledDate: at(7) }]);
        await expect(w.rounds.createMany([{ sportEventId: event, seasonSlotId: otherSlot.id, roundNumber: 2, scheduledDate: at(8) }])).rejects.toThrow();
        expect((await w.rounds.findBySportEvent(event)).map((round) => [round.roundNumber, round.slot.seasonSlotId])).toEqual([[1, slot.id]]);
      });
    });

    describe('SportEventRoundRepository.findBySportEvents', () => {
      it('reads every round of the events asked about, by event and then round number, and none of another event', async () => {
        const w = world();
        const league = await w.sportLeague();
        const [first, second, other] = [await w.event(league, { startsAt: at(7) }), await w.event(league, { startsAt: at(14) }), await w.event(league, { startsAt: at(21) })];
        await w.roundsOn(first, 2);
        await w.roundsOn(second, 3);
        await w.roundsOn(other, 1);

        const rounds = await w.rounds.findBySportEvents([second, first, second]);

        expect(rounds.map((round) => [round.sportEventId, round.roundNumber])).toEqual(
          [[first, 1], [first, 2], [second, 1], [second, 2], [second, 3]].sort(([left], [right]) => String(left).localeCompare(String(right))),
        );
        expect(await w.rounds.findBySportEvents([])).toEqual([]);
      });
    });

    describe('SportEventRoundRepository.reschedule', () => {
      it('moves the rounds named, leaves another, and moves none when a round named does not exist', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(7) });
        await w.roundsOn(event, 3);
        await w.rounds.reschedule(event, [{ roundNumber: 2, scheduledDate: at(10) }]);
        await expect(w.rounds.reschedule(event, [{ roundNumber: 1, scheduledDate: at(1) }, { roundNumber: 9, scheduledDate: at(2) }])).rejects.toThrow();
        expect((await w.rounds.findBySportEvent(event)).map((round) => round.scheduledDate)).toEqual([at(7), at(10), at(9)]);
      });
    });

    describe('SportEventRoundRepository.countCalledOffRounds', () => {
      it('counts each event\'s rounds whose FIELD Game is cancelled, not a round played or still to play, nor another event with none', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldEvent(w, league, ['Amy'], 3);
        const { event: other } = await fieldEvent(w, league, ['Bob']);
        await w.fieldGames.applyResults(event, { standingsBefore: await w.fieldGames.findStandings(event), writtenAt: new Date(), standings: [], games: [
          { roundNumber: 1, status: MatchStatus.COMPLETED, completedAt: at(7.5), sides: [fieldSide(rowOf('Amy'), 70, 1)] },
          { roundNumber: 3, status: MatchStatus.CANCELLED, completedAt: null, sides: [] },
        ] });

        expect(await w.rounds.countCalledOffRounds([event, other])).toEqual(new Map([[event, 1]]));
      });
    });

    describe('SportEventRoundMatchRepository.replaceBracket', () => {
      it('loads each match with its sides and its Game 1, replacing the event\'s matches, and refuses a round the event lacks', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL });
        const { event, rowOf } = await h2hEvent(w, league, ['A', 'B', 'C', 'D']);
        await w.matches.replaceBracket(event, feedWrite([matchWrite(1, 1, [rowOf('A'), rowOf('D')])]));
        const { final, semiOne } = await fourTeamBracket(w, event, rowOf);
        const matches = await w.matches.findResultsBySportEvent(event);
        expect(matches.map((match) => [match.roundNumber, match.matchNumber, match.sides.map((each) => each.sportEventParticipantId)])).toEqual([
          [1, 1, [rowOf('A'), rowOf('B')]], [1, 2, [rowOf('C'), rowOf('D')]], [2, 1, [null, null]],
        ]);
        const semi = await matchOf(w, event, semiOne);
        expect({ advancesTo: semi.advancesToMatchId, status: semi.status, games: semi.games.map((game) => ({ number: game.gameNumber, at: game.scheduledDate, homeAway: game.sides.map((each) => each.homeAway) })) })
          .toEqual({ advancesTo: final, status: MatchStatus.SCHEDULED, games: [{ number: 1, at: at(7), homeAway: [HomeAway.HOME, HomeAway.AWAY] }] });
        await expect(w.matches.replaceBracket(event, feedWrite([matchWrite(5, 1, [null, null])]))).rejects.toThrow();
        expect((await w.matches.findResultsBySportEvent(event)).length).toBe(3);
      });
    });

    describe('SportEventRoundMatchRepository.findStructuresBySportEvents', () => {
      it('answers the events\' matches as the full read has them less their Games, and each slot\'s seated teams once in match and side order, no empty side among them', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL });
        const mine = await h2hEvent(w, league, ['A', 'B', 'C', 'D']);
        const theirs = await h2hEvent(w, league, ['E', 'F'], { startsInDays: 30 });
        await fourTeamBracket(w, mine.event, mine.rowOf);
        await w.matches.replaceBracket(theirs.event, feedWrite([matchWrite(1, 1, [theirs.rowOf('E'), theirs.rowOf('F')])]));
        const whole = await resultsOfEvents(w.matches, [mine.event, theirs.event]);

        const { matches, slotTeams } = await w.matches.findStructuresBySportEvents([mine.event, theirs.event]);

        expect(matches).toEqual(whole.map(({ games: _games, ...match }) => match));
        // The event's rounds are played in its one slot: the final, its sides still empty, adds no team.
        const slotOf = (event: string) => whole.find((match) => match.sportEventId === event)?.slot.seasonSlotId ?? '';
        expect([mine.event, theirs.event].map((event) => slotTeams.get(slotOf(event))?.map((team) => team.name.split(' ')[0]))).toEqual([['A', 'B', 'C', 'D'], ['E', 'F']]);
      });

      it('seats a golf round\'s competitors as its slot\'s teams, each once, and answers its FIELD match as no match', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldEvent(w, league, ['Amy', 'Bob'], 2);
        await w.fieldGames.applyResults(event, { standingsBefore: await w.fieldGames.findStandings(event), writtenAt: new Date(), standings: [], games: [
          { roundNumber: 1, status: MatchStatus.COMPLETED, completedAt: at(7.5), sides: [fieldSide(rowOf('Amy'), 70, 1), fieldSide(rowOf('Bob'), 71, 2)] },
          { roundNumber: 2, status: MatchStatus.COMPLETED, completedAt: at(8.5), sides: [fieldSide(rowOf('Amy'), 69, 1), fieldSide(rowOf('Bob'), 72, 2)] },
        ] });
        const slots = [...new Set((await w.rounds.findBySportEvent(event)).map((round) => round.slot.seasonSlotId))];

        const { matches, slotTeams } = await w.matches.findStructuresBySportEvents([event]);

        expect(matches).toEqual([]);
        expect(slots.map((slot) => slotTeams.get(slot)?.map((team) => team.name))).toEqual(slots.map(() => ['Amy', 'Bob']));
      });
    });

    describe('SportEventRoundMatchRepository.countBySportEvents', () => {
      it('counts each event\'s matches, one row per event that has any in event id order, and nothing for an event with none or for no events', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL });
        const mine = await h2hEvent(w, league, ['A', 'B', 'C', 'D']);
        const theirs = await h2hEvent(w, league, ['E', 'F'], { startsInDays: 30 });
        const empty = await h2hEvent(w, league, ['G', 'H'], { startsInDays: 40 });
        await fourTeamBracket(w, mine.event, mine.rowOf);
        await w.matches.replaceBracket(theirs.event, feedWrite([matchWrite(1, 1, [theirs.rowOf('E'), theirs.rowOf('F')])]));

        const counts = await w.matches.countBySportEvents([theirs.event, mine.event, mine.event, empty.event]);

        expect(counts).toEqual([{ sportEventId: mine.event, matches: 3 }, { sportEventId: theirs.event, matches: 1 }].sort((left, right) => left.sportEventId.localeCompare(right.sportEventId)));
        expect(await w.matches.countBySportEvents([])).toEqual([]);
      });
    });

    describe('SportEventRoundMatchRepository.findSlotsWithMatchupsKnown', () => {
      it('answers the named slots of the asked events whose every match not cancelled has both teams, and leaves out a slot with a side still to be decided, one with every match cancelled, one with no match, another event\'s, and everything for no events or no slots', async () => {
        const { w, mine, theirs, mySlot, theirSlot } = await playedWorld();
        const empty = await h2hEvent(w, await w.sportLeague({ sport: Sport.FOOTBALL }), ['I', 'J'], { startsInDays: 60 });
        const known = (events: readonly string[], slots: readonly string[]) => w.matches.findSlotsWithMatchupsKnown(events, slots);

        // The final of this event waits on the second semifinal.
        expect(await known([theirs.event, mine.event, empty.event], [theirSlot, mySlot])).toEqual([theirSlot]);
        expect(await known([mine.event], [theirSlot])).toEqual([]);
        expect(await known([], [theirSlot])).toEqual([]);
        expect(await known([theirs.event], [])).toEqual([]);

        const cancel = (id: string) => w.matches.applyResults({ results: [{ id, status: MatchStatus.CANCELLED, ending: MatchEnding.PLAYED, completedAt: null, outcomes: [], gameOne: null }], sideFills: [], standings: [] });
        for (const { id, sides } of await w.matches.findResultsBySportEvent(mine.event)) if (sides.some((side) => side.sportEventParticipantId === null)) await cancel(id);
        expect(await known([mine.event], [mySlot])).toEqual([mySlot]);

        await cancel((await w.matches.findResultsBySportEvent(theirs.event))[0].id);
        expect(await known([theirs.event], [theirSlot])).toEqual([]);
      });
    });

    describe('SportEventRoundMatchRepository.findPostponedOrMoved', () => {
      it('answers the event\'s match with a Game now played elsewhere, with its slot and where each of its Games moved, and no match still played in its slot nor another event\'s', async () => {
        const { w, mine, theirs, semiTwo, final, mySlot } = await playedWorld();
        const [moved, to] = [(await matchOf(w, mine.event, semiTwo)).games[0].id, (await matchOf(w, mine.event, final)).games[0].id];
        await w.games.applySync({ enterableFacts: FED_FACTS, sportEventId: mine.event, providerCode: ProviderCode.BALLDONTLIE, created: [], mapped: [], moved: [{ id: moved, movedToGameId: to }], rescheduled: [], scores: [], periods: [] });

        expect(await w.matches.findPostponedOrMoved(mine.event)).toEqual([{ id: semiTwo, seasonSlotId: mySlot, status: MatchStatus.SCHEDULED, games: [{ movedToGameId: to }] }]);
        expect(await w.matches.findPostponedOrMoved(theirs.event)).toEqual([]);
      });
    });

    describe('SportEventRoundMatchRepository.findGamesLockingAt', () => {
      it('answers the Games of the named slots on the event whose lock is the one given, with each one\'s status and where it moved, and no Game locking earlier or later, with no lock, or of another event or slot', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL });
        const mine = await h2hEvent(w, league, ['A', 'B', 'C', 'D', 'E', 'F', 'I', 'J']);
        const theirs = await h2hEvent(w, league, ['G', 'H'], { startsInDays: 30 });
        const lock = (day: number) => ({ scheduledDate: at(day), gameOneLock: { locksAt: at(day), lockSource: LockSource.START_TIME } });
        const [opener, beside, later, noLock] = [
          matchWrite(1, 1, [mine.rowOf('A'), mine.rowOf('B')], lock(7)),
          matchWrite(1, 2, [mine.rowOf('C'), mine.rowOf('D')], lock(7)),
          matchWrite(1, 3, [mine.rowOf('E'), mine.rowOf('F')], lock(8)),
          matchWrite(1, 4, [mine.rowOf('I'), mine.rowOf('J')], { scheduledDate: null, scheduledDatePrecision: null }),
        ];
        await w.matches.replaceBracket(mine.event, feedWrite([opener, beside, later, noLock]));
        await w.matches.replaceBracket(theirs.event, feedWrite([matchWrite(1, 1, [theirs.rowOf('G'), theirs.rowOf('H')], lock(6))]));
        const [first, second, third] = await Promise.all([opener, beside, later].map((match) => matchOf(w, mine.event, match.id)));
        const [mySlot, theirSlot] = [first.slot.seasonSlotId, (await w.matches.findResultsBySportEvent(theirs.event))[0].slot.seasonSlotId];
        await w.games.applySync({ enterableFacts: FED_FACTS, sportEventId: mine.event, providerCode: ProviderCode.BALLDONTLIE, created: [], mapped: [], moved: [{ id: first.games[0].id, movedToGameId: third.games[0].id }], rescheduled: [], scores: [], periods: [] });

        expect(await w.matches.findGamesLockingAt(mine.event, [mySlot, theirSlot], at(7))).toEqual([
          { id: first.games[0].id, status: MatchStatus.SCHEDULED, movedToGameId: third.games[0].id },
          { id: second.games[0].id, status: MatchStatus.SCHEDULED, movedToGameId: null },
        ].sort((left, right) => (left.id < right.id ? -1 : 1)));
        // The slot closing at the later Game: the one that moved out keeps its earlier lock and is not answered.
        expect(await w.matches.findGamesLockingAt(mine.event, [mySlot], at(8))).toEqual([{ id: third.games[0].id, status: MatchStatus.SCHEDULED, movedToGameId: null }]);
        expect(await w.matches.findGamesLockingAt(mine.event, [mySlot], at(7.5))).toEqual([]);
        expect(await w.matches.findGamesLockingAt(mine.event, [theirSlot], at(7))).toEqual([]);
        expect(await w.matches.findGamesLockingAt(mine.event, [], at(7))).toEqual([]);
      });
    });

    describe('SportEventRoundMatchRepository.findGamesInSlot', () => {
      it('answers each named Game once in id order with its status and where it moved, and nothing for an id with no Game or for no ids', async () => {
        const { w, mine, semiTwo, final } = await playedWorld();
        const [moved, to] = [(await matchOf(w, mine.event, semiTwo)).games[0].id, (await matchOf(w, mine.event, final)).games[0].id];
        await w.games.applySync({ enterableFacts: FED_FACTS, sportEventId: mine.event, providerCode: ProviderCode.BALLDONTLIE, created: [], mapped: [], moved: [{ id: moved, movedToGameId: to }], rescheduled: [], scores: [], periods: [] });

        expect(await w.matches.findGamesInSlot([to, moved, moved, randomUUID()])).toEqual([
          { id: moved, status: MatchStatus.SCHEDULED, movedToGameId: to }, { id: to, status: MatchStatus.SCHEDULED, movedToGameId: null },
        ].sort((left, right) => (left.id < right.id ? -1 : 1)));
        expect(await w.matches.findGamesInSlot([])).toEqual([]);
      });
    });

    /** An event with its first semifinal played, its second and its final still to lock, at their kickoffs, and one of another event's. */
    async function squaresWorld() {
      const w = world();
      const league = await w.sportLeague({ sport: Sport.FOOTBALL });
      const mine = await h2hEvent(w, league, ['A', 'B', 'C', 'D', 'E', 'F']);
      const theirs = await h2hEvent(w, league, ['G', 'H'], { startsInDays: 30 });
      const lock = (day: number) => ({ scheduledDate: at(day), gameOneLock: { locksAt: at(day), lockSource: LockSource.START_TIME } });
      const [played, scored, open, final] = [
        matchWrite(1, 1, [mine.rowOf('A'), mine.rowOf('B')], lock(7)),
        matchWrite(1, 2, [mine.rowOf('C'), mine.rowOf('D')], lock(8)),
        matchWrite(1, 3, [mine.rowOf('E'), mine.rowOf('F')], lock(9)),
        matchWrite(2, 1, [null, null], lock(14)),
      ];
      await w.matches.replaceBracket(mine.event, feedWrite([played, scored, open, final]));
      await w.matches.replaceBracket(theirs.event, feedWrite([matchWrite(1, 1, [theirs.rowOf('G'), theirs.rowOf('H')], lock(30))]));
      const gameOf = async (id: string) => (await matchOf(w, mine.event, id)).games[0].id;
      await w.matches.applyResults({
        results: [{
          id: played.id, status: MatchStatus.COMPLETED, ending: MatchEnding.PLAYED, completedAt: at(7.2),
          outcomes: [{ sideNumber: 1, outcome: MatchSideOutcome.WON }, { sideNumber: 2, outcome: MatchSideOutcome.LOST }],
          gameOne: { gameId: await gameOf(played.id), scores: [{ sideNumber: 1, score: 24, shootoutScore: null }, { sideNumber: 2, score: 17, shootoutScore: null }], enterableFacts: FED_FACTS },
        }],
        sideFills: [], standings: [],
      });
      // A quarter already scored in a Game not yet marked under way.
      await w.games.applySync({
        enterableFacts: FED_FACTS, sportEventId: mine.event, providerCode: ProviderCode.BALLDONTLIE, created: [], mapped: [], moved: [], rescheduled: [], scores: [],
        periods: [{ sportEventRoundMatchId: scored.id, gameId: await gameOf(scored.id), sides: [{ sideNumber: 1, periodScores: [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 7 }] }, { sideNumber: 2, periodScores: [] }] }],
      });
      return { w, mine, theirs, played: played.id, scored: scored.id, open: open.id, final: final.id };
    }

    describe('SportEventRoundMatchRepository.findSquaresGames', () => {
      it('answers the event\'s Games still to be played with their match\'s shape and no result, in id order, leaving out one played, one with a quarter scored, one whose lock has passed and another event\'s', async () => {
        const { w, mine, open, final } = await squaresWorld();
        const choiceOf = async (id: string) => {
          const { games, ...match } = scheduleOf(await matchOf(w, mine.event, id));
          return { game: expectDefined(games[0]), match };
        };
        const [openChoice, finalChoice] = [await choiceOf(open), await choiceOf(final)];

        expect(await w.matches.findSquaresGames(mine.event, at(8.5))).toEqual([openChoice, finalChoice].sort((left, right) => byText(left.game.id, right.game.id)));
        expect(await w.matches.findSquaresGames(mine.event, at(9))).toEqual([finalChoice]);
        expect(await w.matches.findSquaresGames(randomUUID(), at(1))).toEqual([]);
      });
    });

    describe('SportEventRoundMatchRepository.findSquaresGameSlot', () => {
      it('answers the Season slot of a named Game a squares contest can be played on, whichever of the events holds it, and null once it has locked, for a Game already played, for one with a quarter scored, for another event\'s Game and for no events', async () => {
        const { w, mine, theirs, played, scored, open, final } = await squaresWorld();
        const [openMatch, finalMatch] = [await matchOf(w, mine.event, open), await matchOf(w, mine.event, final)];
        const gameOf = async (id: string) => (await matchOf(w, mine.event, id)).games[0].id;
        const [openGame, finalGame] = [openMatch.games[0].id, finalMatch.games[0].id];

        expect(await w.matches.findSquaresGameSlot([theirs.event, mine.event], openGame, at(8.5))).toBe(openMatch.slot.seasonSlotId);
        expect(await w.matches.findSquaresGameSlot([mine.event], finalGame, at(9))).toBe(finalMatch.slot.seasonSlotId);
        expect(await w.matches.findSquaresGameSlot([mine.event], openGame, at(9))).toBeNull();
        expect(await w.matches.findSquaresGameSlot([mine.event], await gameOf(played), at(1))).toBeNull();
        expect(await w.matches.findSquaresGameSlot([mine.event], await gameOf(scored), at(1))).toBeNull();
        expect(await w.matches.findSquaresGameSlot([theirs.event], openGame, at(1))).toBeNull();
        expect(await w.matches.findSquaresGameSlot([], openGame, at(1))).toBeNull();
      });
    });

    describe('SportEventRoundMatchRepository.findNextSquaresLocks', () => {
      it('answers each event\'s soonest lock among the Games a squares contest can still be played on, by event id, and nothing for an event with none left or for no events', async () => {
        const { w, mine, theirs } = await squaresWorld();

        expect(await w.matches.findNextSquaresLocks([theirs.event, mine.event, randomUUID()], at(1))).toEqual(
          [{ sportEventId: mine.event, locksAt: at(9) }, { sportEventId: theirs.event, locksAt: at(30) }].sort((left, right) => byText(left.sportEventId, right.sportEventId)),
        );
        expect(await w.matches.findNextSquaresLocks([mine.event, theirs.event], at(20))).toEqual([{ sportEventId: theirs.event, locksAt: at(30) }]);
        expect(await w.matches.findNextSquaresLocks([], at(1))).toEqual([]);
      });
    });

    describe('SportEventRoundMatchRepository.findRoundCompletedAt', () => {
      it('answers when the round\'s last result went in, and null for a round with no result, a round the event lacks and another event\'s', async () => {
        const { w, mine, theirs, semiTwo } = await playedWorld();
        expect(await w.matches.findRoundCompletedAt(mine.event, 1)).toEqual(at(7.2));
        await w.matches.applyResults({
          results: [{
            id: semiTwo, status: MatchStatus.COMPLETED, ending: MatchEnding.PLAYED, completedAt: at(7.6),
            outcomes: [{ sideNumber: 1, outcome: MatchSideOutcome.WON }, { sideNumber: 2, outcome: MatchSideOutcome.LOST }],
            gameOne: { gameId: (await matchOf(w, mine.event, semiTwo)).games[0].id, scores: [{ sideNumber: 1, score: 3, shootoutScore: null }, { sideNumber: 2, score: 0, shootoutScore: null }], enterableFacts: FED_FACTS },
          }],
          sideFills: [], standings: [],
        });

        expect(await w.matches.findRoundCompletedAt(mine.event, 1)).toEqual(at(7.6));
        expect([await w.matches.findRoundCompletedAt(mine.event, 2), await w.matches.findRoundCompletedAt(mine.event, 9), await w.matches.findRoundCompletedAt(theirs.event, 1)]).toEqual([null, null, null]);
      });
    });

    describe('SportEventRoundMatchRepository.findSeatedFieldRowIds', () => {
      it('answers which of the field rows asked about are on a side of the event\'s matches, each once in id order, and leaves out an unseated row, another event\'s and a row not asked about', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL });
        const mine = await h2hEvent(w, league, ['A', 'B', 'C', 'D', 'Spare']);
        const theirs = await h2hEvent(w, league, ['E', 'F'], { startsInDays: 30 });
        await fourTeamBracket(w, mine.event, mine.rowOf);
        await w.matches.replaceBracket(theirs.event, feedWrite([matchWrite(1, 1, [theirs.rowOf('E'), theirs.rowOf('F')])]));

        const seated = await w.matches.findSeatedFieldRowIds(mine.event, [mine.rowOf('C'), mine.rowOf('A'), mine.rowOf('A'), mine.rowOf('Spare'), theirs.rowOf('E')]);

        expect(seated).toEqual([mine.rowOf('A'), mine.rowOf('C')].sort());
        expect(await w.matches.findSeatedFieldRowIds(mine.event, [])).toEqual([]);
      });
    });

    describe('SportEventRoundMatchRepository.findShapesInSeasonSlots', () => {
      it('answers the asked events\' matches played in the named Season slots as the full read has them, less their Games, and nothing for another event\'s slot, for no events or for no slots', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL });
        const mine = await h2hEvent(w, league, ['A', 'B', 'C', 'D']);
        const theirs = await h2hEvent(w, league, ['E', 'F'], { startsInDays: 30 });
        await fourTeamBracket(w, mine.event, mine.rowOf);
        await w.matches.replaceBracket(theirs.event, feedWrite([matchWrite(1, 1, [theirs.rowOf('E'), theirs.rowOf('F')])]));
        const whole = await w.matches.findResultsBySportEvent(mine.event);
        const mySlot = whole[0].slot.seasonSlotId;
        const theirSlot = (await w.matches.findResultsBySportEvent(theirs.event))[0].slot.seasonSlotId;
        const shapeOf = ({ games: _games, ...shape }: (typeof whole)[number]) => shape;

        const named = await w.matches.findShapesInSeasonSlots([mine.event, mine.event], [theirSlot, mySlot, mySlot]);
        const both = await w.matches.findShapesInSeasonSlots([mine.event, theirs.event], [mySlot, theirSlot]);
        const theirWhole = await w.matches.findResultsBySportEvent(theirs.event);

        expect(mySlot).not.toBe(theirSlot);
        expect(named).toEqual(whole.filter((match) => match.slot.seasonSlotId === mySlot).map(shapeOf));
        expect(named.length).toBeGreaterThan(0);
        expect(named.every((match) => !('games' in match))).toBe(true);
        // Several events in one ask: each event's own matches, in its own round and match-number order.
        expect(both.filter((match) => match.sportEventId === mine.event)).toEqual(whole.map(shapeOf));
        expect(both.filter((match) => match.sportEventId === theirs.event)).toEqual(theirWhole.map(shapeOf));
        expect(both).toHaveLength(whole.length + theirWhole.length);
        expect(await w.matches.findShapesInSeasonSlots([mine.event], [theirSlot])).toEqual([]);
        expect(await w.matches.findShapesInSeasonSlots([], [mySlot])).toEqual([]);
        expect(await w.matches.findShapesInSeasonSlots([mine.event], [])).toEqual([]);
      });
    });

    /** Two football events, a four-team bracket with its first semifinal played 24-17 and a one-game one, with their whole matches. */
    async function playedWorld() {
      const w = world();
      const league = await w.sportLeague({ sport: Sport.FOOTBALL });
      const mine = await h2hEvent(w, league, ['A', 'B', 'C', 'D']);
      const theirs = await h2hEvent(w, league, ['E', 'F'], { startsInDays: 30 });
      const { semiOne, semiTwo, final } = await fourTeamBracket(w, mine.event, mine.rowOf);
      await w.matches.replaceBracket(theirs.event, feedWrite([matchWrite(1, 1, [theirs.rowOf('E'), theirs.rowOf('F')])]));
      await w.matches.applyResults({
        results: [{
          id: semiOne, status: MatchStatus.COMPLETED, ending: MatchEnding.PLAYED, completedAt: at(7.2),
          outcomes: [{ sideNumber: 1, outcome: MatchSideOutcome.WON }, { sideNumber: 2, outcome: MatchSideOutcome.LOST }],
          gameOne: { gameId: (await matchOf(w, mine.event, semiOne)).games[0].id, scores: [{ sideNumber: 1, score: 24, shootoutScore: null }, { sideNumber: 2, score: 17, shootoutScore: null }], enterableFacts: FED_FACTS },
        }],
        sideFills: [], standings: [],
      });
      const whole = await w.matches.findResultsBySportEvent(mine.event);
      const theirWhole = await w.matches.findResultsBySportEvent(theirs.event);
      return { w, mine, theirs, semiOne, semiTwo, final, whole, theirWhole, mySlot: whole[0].slot.seasonSlotId, theirSlot: theirWhole[0].slot.seasonSlotId };
    }
    type WholeMatch = Awaited<ReturnType<typeof playedWorld>>['whole'][number];
    const scheduleOf = (match: WholeMatch) => ({ ...match, games: match.games.map(({ sideResults: _sideResults, ...game }) => game) });

    describe('SportEventRoundMatchRepository.findShapesBySportEvents', () => {
      it('answers every asked event\'s matches as the full read has them less their Games, each event\'s in round then match number order, and nothing for another event, a golf event\'s FIELD match or no events', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL });
        const mine = await h2hEvent(w, league, ['A', 'B', 'C', 'D']);
        const theirs = await h2hEvent(w, league, ['E', 'F'], { startsInDays: 30 });
        const other = await h2hEvent(w, league, ['G', 'H'], { startsInDays: 60 });
        await fourTeamBracket(w, mine.event, mine.rowOf);
        await w.matches.replaceBracket(theirs.event, feedWrite([matchWrite(1, 1, [theirs.rowOf('E'), theirs.rowOf('F')])]));
        await w.matches.replaceBracket(other.event, feedWrite([matchWrite(1, 1, [other.rowOf('G'), other.rowOf('H')])]));
        const golf = await fieldEvent(w, await w.sportLeague(), ['Amy', 'Bob'], 1);
        await w.fieldGames.applyResults(golf.event, { standingsBefore: await w.fieldGames.findStandings(golf.event), writtenAt: new Date(), standings: [], games: [
          { roundNumber: 1, status: MatchStatus.COMPLETED, completedAt: at(7.5), sides: [fieldSide(golf.rowOf('Amy'), 70, 1), fieldSide(golf.rowOf('Bob'), 71, 2)] },
        ] });
        const shapeOf = ({ games: _games, ...shape }: Awaited<ReturnType<typeof w.matches.findResultsBySportEvent>>[number]) => shape;

        const shapes = await w.matches.findShapesBySportEvents([theirs.event, mine.event, mine.event, golf.event]);

        expect(shapes.filter((match) => match.sportEventId === mine.event)).toEqual((await w.matches.findResultsBySportEvent(mine.event)).map(shapeOf));
        expect(shapes.filter((match) => match.sportEventId === theirs.event)).toEqual((await w.matches.findResultsBySportEvent(theirs.event)).map(shapeOf));
        expect(shapes).toHaveLength(4);
        expect(shapes.some((match) => 'games' in match)).toBe(false);
        expect(await w.matches.findShapesBySportEvents([])).toEqual([]);
      });
    });

    describe('SportEventRoundMatchRepository.findSchedulesInSeasonSlots', () => {
      it('answers the asked events\' matches played in the named Season slots with each Game\'s schedule and no result, and nothing for another event\'s slot, for no events or for no slots', async () => {
        const { w, mine, theirs, whole, theirWhole, mySlot, theirSlot } = await playedWorld();

        const named = await w.matches.findSchedulesInSeasonSlots([mine.event], [theirSlot, mySlot, mySlot]);
        const both = await w.matches.findSchedulesInSeasonSlots([mine.event, theirs.event], [mySlot, theirSlot]);

        expect(named).toEqual(whole.filter((match) => match.slot.seasonSlotId === mySlot).map(scheduleOf));
        expect(named.length).toBeGreaterThan(0);
        expect(both).toHaveLength(named.length + theirWhole.length);
        expect(both.flatMap((match) => match.games).some((game) => 'sideResults' in game)).toBe(false);
        expect(await w.matches.findSchedulesInSeasonSlots([mine.event], [theirSlot])).toEqual([]);
        expect(await w.matches.findSchedulesInSeasonSlots([], [mySlot])).toEqual([]);
        expect(await w.matches.findSchedulesInSeasonSlots([mine.event], [])).toEqual([]);
      });
    });

    describe('SportEventRoundMatchRepository.findSchedulesByMatchIds', () => {
      it('answers each named match once, in id order, with its Games\' schedule and no result, and leaves out an id with no match', async () => {
        const { w, whole, semiOne, final } = await playedWorld();

        const named = await w.matches.findSchedulesByMatchIds([final, semiOne, semiOne, randomUUID()]);

        expect(named).toEqual([final, semiOne].sort().map((id) => scheduleOf(expectDefined(whole.find((match) => match.id === id)))));
        expect(await w.matches.findSchedulesByMatchIds([])).toEqual([]);
      });
    });

    describe('SportEventRoundMatchRepository.findScheduledGames', () => {
      it('answers each named Game once, in id order, with its match\'s shape and its own schedule, no result on it, and leaves out an id with no Game', async () => {
        const { w, whole, theirWhole } = await playedWorld();
        const games = [...whole, ...theirWhole].flatMap(({ games: played, ...match }) => played.map(({ sideResults: _sideResults, ...game }) => ({ match, game })));
        const asked = [games[1], games[0], games[3]].map(({ game }) => game.id);

        const named = await w.matches.findScheduledGames([...asked, asked[0], randomUUID()]);

        expect(named).toEqual([...asked].sort().map((id) => games.find(({ game }) => game.id === id)));
        expect(await w.matches.findScheduledGames([])).toEqual([]);
      });
    });

    describe('SportEventRoundMatchRepository.findShapeAtPlace', () => {
      it('answers the event\'s match at the round and number named, without its Games, and null for a place it has no match at', async () => {
        const { w, mine, theirs, whole, final } = await playedWorld();
        const [shape] = whole.filter((match) => match.id === final).map(({ games: _wholeGames, ...rest }) => rest);

        expect(await w.matches.findShapeAtPlace(mine.event, { roundNumber: 2, matchNumber: 1 })).toEqual(shape);
        expect(await w.matches.findShapeAtPlace(mine.event, { roundNumber: 2, matchNumber: 2 })).toBeNull();
        expect(await w.matches.findShapeAtPlace(theirs.event, { roundNumber: 2, matchNumber: 1 })).toBeNull();
      });
    });

    describe('SportEventRoundMatchRepository.findMatchResults', () => {
      it('answers the one match with its Games\' scores, and null for an id with no match', async () => {
        const { w, whole, semiOne } = await playedWorld();

        const match = await w.matches.findMatchResults(semiOne);

        expect(match).toEqual(whole.find((each) => each.id === semiOne));
        expect(match?.games[0].sideResults.map((side) => side.score)).toEqual([24, 17]);
        expect(await w.matches.findMatchResults(randomUUID())).toBeNull();
      });
    });

    describe('SportEventRoundMatchRepository.findResultsInRound', () => {
      it('answers the one round\'s matches of the event with their scores, in match-number order, and nothing for a round it does not have', async () => {
        const { w, mine, theirs, semiOne, semiTwo, whole } = await playedWorld();

        expect(await w.matches.findResultsInRound(mine.event, 1)).toEqual([semiOne, semiTwo].map((id) => whole.find((match) => match.id === id)));
        expect(await w.matches.findResultsInRound(theirs.event, 2)).toEqual([]);
      });
    });

    describe('SportEventRoundMatchRepository.roundHoldsPeriodScore', () => {
      it('says yes only for the round a Game of which has a period of play scored: not for another round or event, for a final score alone, or for a shoot-out', async () => {
        const { w, mine, theirs, semiTwo, final } = await playedWorld();
        const score = async (sportEventId: string, matchId: string, kind: PeriodKind) => {
          const match = expectDefined(await w.matches.findMatchResults(matchId));
          await w.matches.saveGamePeriodScores({ sportEventRoundMatchId: matchId, gameId: match.games[0].id, sides: [{ sideNumber: 1, periodScores: [{ kind, periodNumber: 1, score: 7 }] }], source: FED_FACTS.source }, []);
          return Promise.all([w.matches.roundHoldsPeriodScore(sportEventId, 1), w.matches.roundHoldsPeriodScore(sportEventId, 2), w.matches.roundHoldsPeriodScore(theirs.event, 1)]);
        };

        expect(await w.matches.roundHoldsPeriodScore(mine.event, 1)).toBe(false);
        expect(await score(mine.event, final, PeriodKind.SHOOTOUT)).toEqual([false, false, false]);
        expect(await score(mine.event, semiTwo, PeriodKind.REGULAR)).toEqual([true, false, false]);
      });
    });

    describe('SportEventRoundMatchRepository.findResultsInSeasonSlot', () => {
      it('answers the event\'s matches in the one Season slot with their scores, in round and match-number order, and nothing for a slot the event does not play', async () => {
        const { w, mine, whole, mySlot, theirSlot, semiOne } = await playedWorld();

        const results = await w.matches.findResultsInSeasonSlot(mine.event, mySlot);

        expect(results).toEqual(whole.filter((match) => match.slot.seasonSlotId === mySlot));
        expect(results.find((match) => match.id === semiOne)?.games[0].sideResults.map((side) => side.score)).toEqual([24, 17]);
        expect(await w.matches.findResultsInSeasonSlot(mine.event, theirSlot)).toEqual([]);
      });
    });

    describe('SlotResultsBatchRepository.findResultsOfSlots', () => {
      it('answers each named slot of each named event with its scores, never one event\'s matches for another event\'s slot, and nothing for no slots', async () => {
        const { w, mine, theirs, whole, theirWhole, mySlot, theirSlot } = await playedWorld();

        const both = await w.slotResults.findResultsOfSlots([{ sportEventId: theirs.event, seasonSlotId: theirSlot }, { sportEventId: mine.event, seasonSlotId: mySlot }]);

        expect(both.filter((match) => match.sportEventId === mine.event)).toEqual(whole.filter((match) => match.slot.seasonSlotId === mySlot));
        expect(both.filter((match) => match.sportEventId === theirs.event)).toEqual(theirWhole);
        expect(await w.slotResults.findResultsOfSlots([{ sportEventId: mine.event, seasonSlotId: theirSlot }, { sportEventId: theirs.event, seasonSlotId: mySlot }])).toEqual([]);
        expect(await w.slotResults.findResultsOfSlots([])).toEqual([]);
      });
    });

    describe('SlotResultsBatchRepository.findResultsOfMatches', () => {
      it('answers the named matches with their scores, in id order, leaving out an id with no match, and nothing for no ids', async () => {
        const { w, whole, theirWhole, semiOne } = await playedWorld();
        const theirs = expectDefined(theirWhole[0]);

        const both = await w.slotResults.findResultsOfMatches([theirs.id, semiOne, randomUUID()]);

        expect(both).toEqual([...whole, ...theirWhole].filter((match) => match.id === semiOne || match.id === theirs.id).sort((left, right) => left.id.localeCompare(right.id)));
        expect(await w.slotResults.findResultsOfMatches([])).toEqual([]);
      });
    });

    describe('SportEventRoundMatchRepository.findGameLocks', () => {
      it('answers when each named Game locks, in id order, and leaves out an id with no Game', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL });
        const mine = await h2hEvent(w, league, ['A', 'B', 'C', 'D']);
        await fourTeamBracket(w, mine.event, mine.rowOf);
        const games = (await w.matches.findResultsBySportEvent(mine.event)).flatMap((match) => match.games).sort((left, right) => left.id.localeCompare(right.id));

        const locks = await w.matches.findGameLocks([games[1].id, games[0].id, games[0].id, randomUUID()]);

        expect(locks).toEqual(games.slice(0, 2).map((game) => ({ id: game.id, sportEventId: mine.event, locksAt: game.locksAt })));
        expect(await w.matches.findGameLocks([])).toEqual([]);
      });
    });

    describe('SportEventRoundMatchRepository.findSlotsStillToLock', () => {
      it('names each named slot of each named event with a Game 1 still to lock, one moved to another slot not counted, and none for a slot the event does not play, for no events or for no slots', async () => {
        const { w, mine, theirs, open, final } = await squaresWorld();
        const [mySlot, theirSlot] = [(await matchOf(w, mine.event, final)).slot.seasonSlotId, (await w.matches.findResultsBySportEvent(theirs.event))[0].slot.seasonSlotId];

        expect(await w.matches.findSlotsStillToLock([theirs.event, mine.event, mine.event], [mySlot, theirSlot], at(13))).toEqual([mySlot, theirSlot].sort(byText));
        expect(await w.matches.findSlotsStillToLock([theirs.event, mine.event], [mySlot, theirSlot], at(14))).toEqual([theirSlot]);
        expect(await w.matches.findSlotsStillToLock([mine.event], [theirSlot], at(13))).toEqual([]);
        expect(await w.matches.findSlotsStillToLock([], [mySlot], at(13))).toEqual([]);
        expect(await w.matches.findSlotsStillToLock([mine.event], [], at(13))).toEqual([]);

        const gameOf = async (id: string) => (await matchOf(w, mine.event, id)).games[0].id;
        await w.games.applySync({ enterableFacts: FED_FACTS, sportEventId: mine.event, providerCode: ProviderCode.BALLDONTLIE, created: [], mapped: [], moved: [{ id: await gameOf(final), movedToGameId: await gameOf(open) }], rescheduled: [], scores: [], periods: [] });

        expect(await w.matches.findSlotsStillToLock([mine.event], [mySlot], at(8))).toEqual([mySlot]);
        expect(await w.matches.findSlotsStillToLock([mine.event], [mySlot], at(13))).toEqual([]);
      });
    });

    describe('SportEventRoundMatchRepository.findGameInEvent', () => {
      it('answers a Game of the event as the full read has it, its scores and shoot-out included, and null for another event\'s Game or an id with no Game', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL });
        const mine = await h2hEvent(w, league, ['A', 'B', 'C', 'D']);
        const theirs = await h2hEvent(w, league, ['E', 'F'], { startsInDays: 30 });
        const { semiOne } = await fourTeamBracket(w, mine.event, mine.rowOf);
        const gameId = (await matchOf(w, mine.event, semiOne)).games[0].id;
        await w.matches.applyResults({
          results: [{
            id: semiOne, status: MatchStatus.COMPLETED, ending: MatchEnding.PLAYED, completedAt: at(7.2),
            outcomes: [{ sideNumber: 1, outcome: MatchSideOutcome.WON }, { sideNumber: 2, outcome: MatchSideOutcome.LOST }],
            gameOne: { gameId, scores: [{ sideNumber: 1, score: 1, shootoutScore: 4 }, { sideNumber: 2, score: 1, shootoutScore: 3 }], enterableFacts: FED_FACTS },
          }],
          sideFills: [], standings: [],
        });

        const found = await w.matches.findGameInEvent(mine.event, gameId);

        expect(found).toEqual((await matchOf(w, mine.event, semiOne)).games[0]);
        expect(found?.sideResults.map(({ sideNumber, score, periodScores }) => [sideNumber, score, periodScores.map((period) => period.score)])).toEqual([[1, 1, [4]], [2, 1, [3]]]);
        expect(await w.matches.findGameInEvent(theirs.event, gameId)).toBeNull();
        expect(await w.matches.findGameInEvent(mine.event, randomUUID())).toBeNull();
      });
    });

    describe('SportEventRoundMatchRepository.findGameTimes', () => {
      it('answers when each named Game locks and kicks off, each Game 1 at its match\'s kickoff, in id order, and leaves out an id with no Game', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL });
        const mine = await h2hEvent(w, league, ['A', 'B', 'C', 'D']);
        await fourTeamBracket(w, mine.event, mine.rowOf);
        const matches = await w.matches.findResultsBySportEvent(mine.event);
        const games = matches.flatMap((match) => match.games.map((game) => ({ id: game.id, sportEventId: mine.event, locksAt: game.locksAt, startsAt: match.scheduledDate })))
          .sort((left, right) => byText(left.id, right.id));

        const times = await w.matches.findGameTimes([games[1].id, games[0].id, games[0].id, randomUUID()]);

        expect(times).toEqual(games.slice(0, 2));
        expect(await w.matches.findGameTimes([])).toEqual([]);
      });
    });

    describe('SportEventRoundMatchRepository.findSchedulesBySportEvents', () => {
      it('answers the events\' matches as the full read has them, each Game with its kickoff, lock, status and where each side plays, and no result on any Game', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL });
        const mine = await h2hEvent(w, league, ['A', 'B', 'C', 'D']);
        const theirs = await h2hEvent(w, league, ['E', 'F'], { startsInDays: 30 });
        const { semiOne } = await fourTeamBracket(w, mine.event, mine.rowOf);
        await w.matches.replaceBracket(theirs.event, feedWrite([matchWrite(1, 1, [theirs.rowOf('E'), theirs.rowOf('F')])]));
        const gameId = (await matchOf(w, mine.event, semiOne)).games[0].id;
        // One game played, so a score exists to leave out.
        await w.matches.applyResults({
          results: [{
            id: semiOne, status: MatchStatus.COMPLETED, ending: MatchEnding.PLAYED, completedAt: at(7.2),
            outcomes: [{ sideNumber: 1, outcome: MatchSideOutcome.WON }, { sideNumber: 2, outcome: MatchSideOutcome.LOST }],
            gameOne: { gameId, scores: [{ sideNumber: 1, score: 24, shootoutScore: null }, { sideNumber: 2, score: 17, shootoutScore: null }], enterableFacts: FED_FACTS },
          }],
          sideFills: [], standings: [],
        });
        const whole = await resultsOfEvents(w.matches, [mine.event, theirs.event]);

        const schedules = await w.matches.findSchedulesBySportEvents([theirs.event, mine.event, mine.event]);

        expect(schedules).toEqual(whole.map((match) => ({ ...match, games: match.games.map(({ sideResults: _sideResults, ...game }) => game) })));
        expect(schedules).toHaveLength(4);
        expect(schedules.flatMap((match) => match.games).every((game) => !('sideResults' in game))).toBe(true);
        const played = schedules.find((match) => match.id === semiOne);
        expect(played?.games.map((game) => [game.status, game.completedAt, game.sides])).toEqual([
          [MatchStatus.COMPLETED, at(7.2), [{ sideNumber: 1, homeAway: HomeAway.HOME }, { sideNumber: 2, homeAway: HomeAway.AWAY }]],
        ]);
      });

      it('says where each side plays a freshly loaded match\'s Game 1, before any score is written, and nothing for no events', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL });
        const { event, rowOf } = await h2hEvent(w, league, ['A', 'B']);
        await w.matches.replaceBracket(event, feedWrite([matchWrite(1, 1, [rowOf('A'), rowOf('B')])]));

        const [match] = await w.matches.findSchedulesBySportEvents([event]);

        expect(match.games.map((game) => [game.gameNumber, game.status, game.scheduledDate, game.sides])).toEqual([
          [1, MatchStatus.SCHEDULED, at(7), [{ sideNumber: 1, homeAway: HomeAway.HOME }, { sideNumber: 2, homeAway: HomeAway.AWAY }]],
        ]);
        expect(await w.matches.findSchedulesBySportEvents([])).toEqual([]);
      });
    });

    describe('SportEventRoundMatchRepository.findResultsBySportEvent', () => {
      it('answers the one event\'s matches by round then match number with every Game\'s scores, shoot-out and period scores, not another event\'s', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL });
        const mine = await h2hEvent(w, league, ['A', 'B', 'C', 'D']);
        const theirs = await h2hEvent(w, league, ['E', 'F'], { startsInDays: 30 });
        const { semiOne } = await fourTeamBracket(w, mine.event, mine.rowOf);
        await w.matches.replaceBracket(theirs.event, feedWrite([matchWrite(1, 1, [theirs.rowOf('E'), theirs.rowOf('F')])]));
        const gameId = (await matchOf(w, mine.event, semiOne)).games[0].id;
        await w.matches.applyResults({
          results: [{ id: semiOne, status: MatchStatus.COMPLETED, ending: MatchEnding.PLAYED, completedAt: at(7.2), outcomes: [], gameOne: { gameId, scores: [{ sideNumber: 1, score: 1, shootoutScore: 5 }, { sideNumber: 2, score: 1, shootoutScore: 4 }], enterableFacts: FED_FACTS } }],
          sideFills: [], standings: [],
        });
        await w.matches.saveGamePeriodScores({ source: FEED_SOURCE, sportEventRoundMatchId: semiOne, gameId, sides: [{ sideNumber: 1, periodScores: [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 1 }] }, { sideNumber: 2, periodScores: [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 1 }] }] });

        const results = await w.matches.findResultsBySportEvent(mine.event);

        expect(results.map((match) => `${String(match.roundNumber)}.${String(match.matchNumber)}`)).toEqual(['1.1', '1.2', '2.1']);
        expect(results[0].games[0].sideResults.map((each) => [each.sideNumber, each.score, each.periodScores.map((period) => `${period.kind}${String(period.periodNumber)}=${String(period.score)}`)])).toEqual([
          [1, 1, ['REGULAR1=1', 'SHOOTOUT1=5']], [2, 1, ['REGULAR1=1', 'SHOOTOUT1=4']],
        ]);
      });
    });

    describe('SportEventRoundMatchRepository.findResultsByGameIds', () => {
      it('answers each named Game once with its result and its match\'s shape, in id order, leaving out an unknown id and every Game not named', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL });
        const { event, rowOf } = await h2hEvent(w, league, ['A', 'B', 'C', 'D']);
        const { semiOne, semiTwo, final } = await fourTeamBracket(w, event, rowOf);
        const whole = await w.matches.findResultsBySportEvent(event);
        const gameOf = (matchId: string) => whole.flatMap((match) => match.games).find((game) => game.sportEventRoundMatchId === matchId)?.id ?? '';
        await w.matches.applyResults({
          results: [{ id: semiOne, status: MatchStatus.COMPLETED, ending: MatchEnding.PLAYED, completedAt: at(7.2), outcomes: [], gameOne: { gameId: gameOf(semiOne), scores: [{ sideNumber: 1, score: 24, shootoutScore: null }, { sideNumber: 2, score: 17, shootoutScore: null }], enterableFacts: FED_FACTS } }],
          sideFills: [], standings: [],
        });
        const named = [gameOf(semiOne), gameOf(final)];

        const results = await w.matches.findResultsByGameIds([...named, randomUUID(), gameOf(semiOne)]);

        const expected = (await w.matches.findResultsBySportEvent(event))
          .flatMap(({ games, ...match }) => games.map((game) => ({ match, game })))
          .filter(({ game }) => named.includes(game.id))
          .sort((left, right) => byText(left.game.id, right.game.id));
        expect(results).toEqual(expected);
        expect(results.map(({ match }) => match.id).sort()).toEqual([semiOne, final].sort());
        expect(results.some(({ match }) => match.id === semiTwo || 'games' in match)).toBe(false);
        expect(results.find(({ match }) => match.id === semiOne)?.game.sideResults.map((each) => each.score)).toEqual([24, 17]);
        expect(await w.matches.findResultsByGameIds([])).toEqual([]);
      });
    });

    describe('SportEventRoundMatchRepository.countWeekGamesBySportEvents', () => {
      it('counts each asked event\'s games by slot definition and its opening round\'s undecided games, not another event\'s, and a golf event\'s as none', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL });
        const mine = await h2hEvent(w, league, ['A', 'B', 'C', 'D']);
        const theirs = await h2hEvent(w, league, ['E', 'F'], { startsInDays: 30 });
        const other = await h2hEvent(w, league, ['G', 'H'], { startsInDays: 60 });
        await fourTeamBracket(w, mine.event, mine.rowOf);
        await w.matches.replaceBracket(theirs.event, feedWrite([matchWrite(1, 1, [theirs.rowOf('E'), null])]));
        await w.matches.replaceBracket(other.event, feedWrite([matchWrite(1, 1, [other.rowOf('G'), other.rowOf('H')])]));
        const golf = await fieldEvent(w, await w.sportLeague(), ['Amy', 'Bob'], 1);
        const definitionOf = async (event: string) => (await w.matches.findResultsBySportEvent(event))[0]?.slot.slotDefinitionId ?? '';

        const counts = await w.matches.countWeekGamesBySportEvents([mine.event, theirs.event, golf.event]);

        expect([...counts.keys()].sort()).toEqual([mine.event, theirs.event, golf.event].sort());
        // The final's empty sides are no undecided game: only the opening round's are counted.
        expect(counts.get(mine.event)).toEqual({ bySlotDefinition: new Map([[await definitionOf(mine.event), { games: 3, withoutSpread: 3 }]]), undecidedOpeningRound: 0 });
        expect(counts.get(theirs.event)).toEqual({ bySlotDefinition: new Map([[await definitionOf(theirs.event), { games: 1, withoutSpread: 1 }]]), undecidedOpeningRound: 1 });
        expect(counts.get(golf.event)).toEqual({ bySlotDefinition: new Map(), undecidedOpeningRound: 0 });
      });
    });

    describe('SportEventRoundMatchRepository.addMatches', () => {
      it('adds matches beside the stored ones, leaving them as they are', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL });
        const { event, rowOf } = await h2hEvent(w, league, ['A', 'B', 'C', 'D']);
        await w.matches.replaceBracket(event, feedWrite([matchWrite(1, 1, [rowOf('A'), rowOf('B')])]));
        await w.matches.addMatches(event, feedWrite([matchWrite(1, 2, [rowOf('C'), rowOf('D')])]));
        expect((await w.matches.findResultsBySportEvent(event)).map((match) => match.sides.map((each) => each.sportEventParticipantId))).toEqual([[rowOf('A'), rowOf('B')], [rowOf('C'), rowOf('D')]]);
      });
    });

    describe('SportEventRoundMatchRepository.placeSides', () => {
      it('places each match\'s teams, a side keeping its team keeping its time', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL });
        const { event, rowOf } = await h2hEvent(w, league, ['A', 'B', 'C', 'D']);
        const { final, semiOne } = await fourTeamBracket(w, event, rowOf);
        const before = (await matchOf(w, event, semiOne)).sides[0].teamSetAt;
        await w.matches.placeSides([{ id: final, sides: [{ sideNumber: 1, sportEventParticipantId: rowOf('A') }, { sideNumber: 2, sportEventParticipantId: rowOf('C') }] }, { id: semiOne, sides: [{ sideNumber: 1, sportEventParticipantId: rowOf('A') }, { sideNumber: 2, sportEventParticipantId: rowOf('D') }] }], new Date());
        const placedFinal = await matchOf(w, event, final);
        const placedSemi = await matchOf(w, event, semiOne);
        expect(placedFinal.sides.map((each) => [each.sportEventParticipantId, each.teamSetAt !== null])).toEqual([[rowOf('A'), true], [rowOf('C'), true]]);
        expect(placedSemi.sides.map((each) => each.sportEventParticipantId)).toEqual([rowOf('A'), rowOf('D')]);
        expect(placedSemi.sides[0].teamSetAt).toEqual(before);
      });
    });

    describe('SportEventRoundMatchRepository.edit', () => {
      it('[leaves-others] writes the match\'s kickoff, spread and Game 1 sides\' places, leaving its teams and another match', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL });
        const { event, rowOf } = await h2hEvent(w, league, ['A', 'B', 'C', 'D']);
        const { semiOne, semiTwo } = await fourTeamBracket(w, event, rowOf);
        await w.matches.edit(semiOne, {
          kickoff: { scheduled: { scheduledDate: at(8), scheduledDatePrecision: StartPrecision.DATE_TIME }, source: FEED_SOURCE }, spread: -3.5,
          gameOneHomeAway: [{ sideNumber: 1, homeAway: HomeAway.AWAY }, { sideNumber: 2, homeAway: HomeAway.HOME }],
        });
        const updated = await matchOf(w, event, semiOne);
        expect({
          at: updated.scheduledDate, teams: updated.sides.map((each) => each.sportEventParticipantId), spread: updated.sides.map((each) => each.spread),
          neutral: updated.games.map((game) => game.isNeutralSite), homeAway: updated.games[0].sides.map((each) => each.homeAway),
        }).toEqual({ at: at(8), teams: [rowOf('A'), rowOf('B')], spread: [-3.5, null], neutral: [false], homeAway: [HomeAway.AWAY, HomeAway.HOME] });
        const untouched = await matchOf(w, event, semiTwo);
        expect({ at: untouched.scheduledDate, neutral: untouched.games[0].isNeutralSite }).toEqual({ at: at(7), neutral: false });
      });
    });

    describe('SportEventRoundMatchRepository.applyResults', () => {
      it('writes the result, its Game 1\'s scores, the winner into the next match and every standing', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL });
        const { event, rowOf } = await h2hEvent(w, league, ['A', 'B', 'C', 'D']);
        const { final, semiOne } = await fourTeamBracket(w, event, rowOf);
        const gameId = (await matchOf(w, event, semiOne)).games[0].id;
        const completedAt = at(7.2);
        await w.matches.applyResults({
          results: [{
            id: semiOne, status: MatchStatus.COMPLETED, ending: MatchEnding.PLAYED, completedAt,
            outcomes: [{ sideNumber: 1, outcome: MatchSideOutcome.WON }, { sideNumber: 2, outcome: MatchSideOutcome.LOST }],
            gameOne: { gameId, scores: [{ sideNumber: 1, score: 24, shootoutScore: null }, { sideNumber: 2, score: 17, shootoutScore: null }], enterableFacts: FED_FACTS },
          }],
          sideFills: [{ id: final, sideNumber: 1, sportEventParticipantId: rowOf('A'), teamSetAt: completedAt }],
          standings: [{ sportEventParticipantId: rowOf('B'), position: 3, displayPosition: 'T3', status: ParticipantStandingStatus.ELIMINATED, asOf: completedAt }],
        });
        const played = await matchOf(w, event, semiOne);
        expect({
          status: played.status, outcomes: played.sides.map((each) => each.outcome),
          game: { status: played.games[0].status, completedAt: played.games[0].completedAt, scores: played.games[0].sideResults.map((each) => each.score) },
        }).toEqual({ status: MatchStatus.COMPLETED, outcomes: [MatchSideOutcome.WON, MatchSideOutcome.LOST], game: { status: MatchStatus.COMPLETED, completedAt, scores: [24, 17] } });
        expect((await matchOf(w, event, final)).sides.map((each) => [each.sportEventParticipantId, each.teamSetAt])).toEqual([[rowOf('A'), completedAt], [null, null]]);
        expect((await w.fieldGames.findStandings(event)).map((row) => [row.sportEventParticipantId, row.position, row.status])).toEqual([[rowOf('B'), 3, ParticipantStandingStatus.ELIMINATED]]);
      });
    });

    describe('SportEventRoundMatchRepository.saveGamePeriodScores', () => {
      it('replaces the Game\'s periods of play side by side, keeping its shoot-out', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL });
        const { event, rowOf } = await h2hEvent(w, league, ['A', 'B', 'C', 'D']);
        const { semiOne, semiTwo } = await fourTeamBracket(w, event, rowOf);
        const gameId = (await matchOf(w, event, semiOne)).games[0].id;
        await w.matches.applyResults({
          results: [{ id: semiOne, status: MatchStatus.COMPLETED, ending: MatchEnding.PLAYED, completedAt: at(7.2), outcomes: [], gameOne: { gameId, scores: [{ sideNumber: 1, score: 1, shootoutScore: 5 }, { sideNumber: 2, score: 1, shootoutScore: 4 }], enterableFacts: FED_FACTS } }],
          sideFills: [], standings: [],
        });
        const period = (periodNumber: number, score: number) => ({ kind: PeriodKind.REGULAR, periodNumber, score });
        await w.matches.saveGamePeriodScores({ source: FEED_SOURCE, sportEventRoundMatchId: semiOne, gameId, sides: [{ sideNumber: 1, periodScores: [period(1, 0), period(2, 1)] }, { sideNumber: 2, periodScores: [period(1, 1)] }] });
        await w.matches.saveGamePeriodScores({ source: FEED_SOURCE, sportEventRoundMatchId: semiOne, gameId, sides: [{ sideNumber: 1, periodScores: [period(1, 0), period(2, 1)] }, { sideNumber: 2, periodScores: [period(1, 1), period(2, 0)] }] });
        const periodsOf = (match: Awaited<ReturnType<typeof matchOf>>) => match.games[0].sideResults.map((each) => [...each.periodScores]
          .sort((left, right) => byText(left.kind, right.kind) || left.periodNumber - right.periodNumber)
          .map((each2) => `${each2.kind}${String(each2.periodNumber)}=${String(each2.score)}`));
        expect(periodsOf(await matchOf(w, event, semiOne))).toEqual([['REGULAR1=0', 'REGULAR2=1', 'SHOOTOUT1=5'], ['REGULAR1=1', 'REGULAR2=0', 'SHOOTOUT1=4']]);
        expect(periodsOf(await matchOf(w, event, semiTwo))).toEqual([[], []]);
      });
    });

    describe('SportEventRoundMatchGameRepository.findBySportEvent', () => {
      it('answers every Game of the event\'s matches with the provider\'s id for it, not another event\'s', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL, autoReleaseDays: 7 });
        const { event, rowOf } = await h2hEvent(w, league, ['A', 'B', 'C', 'D']);
        const other = await h2hEvent(w, league, ['A', 'B'], { startsInDays: 30 });
        const { semiOne, semiTwo } = await fourTeamBracket(w, event, rowOf);
        await w.matches.replaceBracket(other.event, feedWrite([matchWrite(1, 1, [other.rowOf('A'), other.rowOf('B')])]));
        const gameOf = async (matchId: string) => (await matchOf(w, event, matchId)).games[0].id;
        await w.games.applySync({ enterableFacts: FED_FACTS, sportEventId: event, providerCode: ProviderCode.BALLDONTLIE, created: [], mapped: [{ sportEventRoundMatchGameId: await gameOf(semiTwo), externalId: 'G-2' }], moved: [], rescheduled: [], scores: [], periods: [] });
        const games = await w.games.findBySportEvent(event, ProviderCode.BALLDONTLIE);
        const matchIds = [semiOne, semiTwo, (await w.matches.findResultsBySportEvent(event)).find((match) => match.roundNumber === 2)?.id ?? ''];
        expect(games.map((each) => each.game.sportEventRoundMatchId)).toEqual([...matchIds].sort(byText));
        expect(games.find((each) => each.game.sportEventRoundMatchId === semiTwo)?.externalId).toBe('G-2');
        expect(games.filter((each) => each.externalId === null).length).toBe(2);
      });
    });

    describe('SportEventRoundMatchGameRepository.findProviderIdsBySportEvent', () => {
      it('answers the provider\'s id of each of the event\'s Games that holds one, by Game, leaving out a Game with none, another event\'s and another provider\'s', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL, autoReleaseDays: 7 });
        const mine = await h2hEvent(w, league, ['A', 'B', 'C', 'D']);
        const theirs = await h2hEvent(w, league, ['A', 'B'], { startsInDays: 30 });
        const { semiOne, semiTwo } = await fourTeamBracket(w, mine.event, mine.rowOf);
        await w.matches.replaceBracket(theirs.event, feedWrite([matchWrite(1, 1, [theirs.rowOf('A'), theirs.rowOf('B')])]));
        const one = (await matchOf(w, mine.event, semiOne)).games[0].id;
        const two = (await matchOf(w, mine.event, semiTwo)).games[0].id;
        await mapGame(w, mine.event, one, 'P-1');
        await mapGame(w, mine.event, two, 'P-2');
        await mapGame(w, theirs.event, (await w.matches.findResultsBySportEvent(theirs.event))[0].games[0].id, 'P-3');

        expect(await w.games.findProviderIdsBySportEvent(mine.event, ProviderCode.BALLDONTLIE))
          .toEqual([{ gameId: one, externalId: 'P-1' }, { gameId: two, externalId: 'P-2' }].sort((left, right) => byText(left.gameId, right.gameId)));
        expect(await w.games.findProviderIdsBySportEvent(mine.event, ProviderCode.POOLMASTER)).toEqual([]);
      });
    });

    describe('SportEventRoundMatchGameRepository.findGameIdsByProviderExternalIds', () => {
      it('answers the event\'s Games that hold an asked id, leaving out its Games with other ids, another event\'s, another provider\'s and an id nobody holds', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL, autoReleaseDays: 7 });
        const mine = await h2hEvent(w, league, ['A', 'B', 'C', 'D']);
        const theirs = await h2hEvent(w, league, ['A', 'B'], { startsInDays: 30 });
        const { semiOne, semiTwo } = await fourTeamBracket(w, mine.event, mine.rowOf);
        await w.matches.replaceBracket(theirs.event, feedWrite([matchWrite(1, 1, [theirs.rowOf('A'), theirs.rowOf('B')])]));
        const one = (await matchOf(w, mine.event, semiOne)).games[0].id;
        await mapGame(w, mine.event, one, 'N-1');
        await mapGame(w, mine.event, (await matchOf(w, mine.event, semiTwo)).games[0].id, 'N-2');
        await mapGame(w, theirs.event, (await w.matches.findResultsBySportEvent(theirs.event))[0].games[0].id, 'N-3');

        expect(await w.games.findGameIdsByProviderExternalIds(mine.event, ProviderCode.BALLDONTLIE, ['N-1', 'N-3', 'N-nobody'])).toEqual([{ gameId: one, externalId: 'N-1' }]);
        expect(await w.games.findGameIdsByProviderExternalIds(mine.event, ProviderCode.POOLMASTER, ['N-1'])).toEqual([]);
        expect(await w.games.findGameIdsByProviderExternalIds(mine.event, ProviderCode.BALLDONTLIE, [])).toEqual([]);
      });
    });

    /** An event of one game, whose Game holds the provider's id. */
    async function oneGameEvent(w: PlayWorld, sportLeague: Parameters<typeof h2hEvent>[1], externalId: string, startsInDays: number) {
      const { event, rowOf } = await h2hEvent(w, sportLeague, ['A', 'B'], { startsInDays });
      await w.matches.replaceBracket(event, feedWrite([matchWrite(1, 1, [rowOf('A'), rowOf('B')])]));
      const gameId = (await w.matches.findResultsBySportEvent(event))[0].games[0].id;
      await mapGame(w, event, gameId, externalId);
      return { event, gameId };
    }

    describe('SportEventRoundMatchGameRepository.findProviderIdsHeldElsewhere', () => {
      it('answers the asked ids another event of the league holds, not the event\'s own, another league\'s or one nobody holds', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL, autoReleaseDays: 7 });
        const otherLeague = await w.sportLeague({ sport: Sport.FOOTBALL, autoReleaseDays: 7 });
        const { event: mine } = await oneGameEvent(w, league, 'H-mine', 7);
        await oneGameEvent(w, league, 'H-sibling', 30);
        await oneGameEvent(w, otherLeague, 'H-other-league', 30);

        expect(await w.games.findProviderIdsHeldElsewhere(mine, ProviderCode.BALLDONTLIE, ['H-mine', 'H-sibling', 'H-other-league', 'H-nobody'])).toEqual(['H-sibling']);
        expect(await w.games.findProviderIdsHeldElsewhere(mine, ProviderCode.BALLDONTLIE, [])).toEqual([]);
      });
    });

    describe('SportEventRoundMatchGameRepository.findGamesHeldElsewhere', () => {
      it('answers the Game and event of each asked id another event of the league holds, not the event\'s own, another league\'s or one nobody holds', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL, autoReleaseDays: 7 });
        const otherLeague = await w.sportLeague({ sport: Sport.FOOTBALL, autoReleaseDays: 7 });
        const mine = await oneGameEvent(w, league, 'E-mine', 7);
        const sibling = await oneGameEvent(w, league, 'E-sibling', 30);
        await oneGameEvent(w, otherLeague, 'E-sibling', 30);

        expect(await w.games.findGamesHeldElsewhere(mine.event, ProviderCode.BALLDONTLIE, ['E-mine', 'E-sibling', 'E-nobody']))
          .toEqual([{ providerGameId: 'E-sibling', sportEventRoundMatchGameId: sibling.gameId, sportEventId: sibling.event }]);
        expect(await w.games.findGamesHeldElsewhere(mine.event, ProviderCode.BALLDONTLIE, [])).toEqual([]);
      });
    });

    describe('SportEventRoundMatchGameRepository.applySync', () => {
      it('creates a series Game, moves a provider id to the Game now named, and writes scores, kickoffs, moves and periods', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL, autoReleaseDays: 7 });
        const { event, rowOf } = await h2hEvent(w, league, ['A', 'B', 'C', 'D']);
        const { semiOne, semiTwo } = await fourTeamBracket(w, event, rowOf);
        const one = (await matchOf(w, event, semiOne)).games[0];
        const two = (await matchOf(w, event, semiTwo)).games[0];
        const sync = (overrides: Partial<Extract<Parameters<SportEventsWorld['games']['applySync']>[0], { enterableFacts: EnterableFactsWrite }>>) => w.games.applySync({ enterableFacts: FED_FACTS, sportEventId: event, providerCode: ProviderCode.BALLDONTLIE, created: [], mapped: [], moved: [], rescheduled: [], scores: [], periods: [], ...overrides });
        await sync({ mapped: [{ sportEventRoundMatchGameId: one.id, externalId: 'S-1' }] });
        const gameTwoId = randomUUID();
        await sync({
          created: [{ id: gameTwoId, sportEventId: event, sportEventRoundMatchId: semiOne, sportEventSlotId: one.sportEventSlotId, gameNumber: 2, isNeutralSite: false, scheduledDate: null, scheduledDatePrecision: null}],
          mapped: [{ sportEventRoundMatchGameId: two.id, externalId: 'S-1' }],
          moved: [{ id: one.id, movedToGameId: two.id }],
          rescheduled: [{ id: gameTwoId, scheduledDate: at(9), scheduledDatePrecision: StartPrecision.DATE_TIME}],
          scores: [{ id: two.id, sportEventRoundMatchId: semiTwo, status: MatchStatus.IN_PROGRESS, completedAt: null, sides: [{ sideNumber: 1, score: 7, shootoutScore: null, homeAway: HomeAway.HOME }, { sideNumber: 2, score: 3, shootoutScore: null, homeAway: HomeAway.AWAY }] }],
          periods: [{ sportEventRoundMatchId: semiTwo, gameId: two.id, sides: [{ sideNumber: 1, periodScores: [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 7 }] }, { sideNumber: 2, periodScores: [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 3 }] }] }],
        });
        const games = await w.games.findBySportEvent(event, ProviderCode.BALLDONTLIE);
        const byId = new Map(games.map((each) => [each.game.id, each]));
        expect({ oldId: byId.get(one.id)?.externalId, newId: byId.get(two.id)?.externalId, movedTo: byId.get(one.id)?.game.movedToGameId }).toEqual({ oldId: null, newId: 'S-1', movedTo: two.id });
        expect({ number: byId.get(gameTwoId)?.game.gameNumber, at: byId.get(gameTwoId)?.game.scheduledDate }).toEqual({ number: 2, at: at(9) });
        const scored = byId.get(two.id)?.game;
        expect({ status: scored?.status, scores: scored?.sideResults.map((each) => each.score), periods: scored?.sideResults.map((each) => each.periodScores.map((period) => period.score)) })
          .toEqual({ status: MatchStatus.IN_PROGRESS, scores: [7, 3], periods: [[7], [3]] });
      });
    });

    describe('SportEventRoundMatchGameRepository.recordEventNotification', () => {
      it('[leaves-others] stamps the events\' Games in play, as gameInPlayWhere picks them: under way, or scheduled with a kickoff passed within the scores-due wait', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL });
        const { event, rowOf } = await h2hEvent(w, league, ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'], { rounds: 1 });
        const other = await h2hEvent(w, league, ['A', 'B'], { rounds: 1, startsInDays: 30 });
        const receivedAt = NOW;
        const tooLong = new Date(scoresDueSince(receivedAt).getTime() - HOUR);
        const matches = {
          live: matchWrite(1, 1, [rowOf('A'), rowOf('B')], { scheduledDate: new Date(receivedAt.getTime() - 5 * DAY) }),
          kickedOff: matchWrite(1, 2, [rowOf('C'), rowOf('D')], { scheduledDate: new Date(receivedAt.getTime() - HOUR) }),
          ahead: matchWrite(1, 3, [rowOf('E'), rowOf('F')], { scheduledDate: new Date(receivedAt.getTime() + HOUR) }),
          overdue: matchWrite(1, 4, [rowOf('G'), rowOf('H')], { scheduledDate: tooLong }),
          final: matchWrite(1, 5, [rowOf('I'), rowOf('J')], { scheduledDate: new Date(receivedAt.getTime() - HOUR) }),
        };
        await w.matches.replaceBracket(event, feedWrite(Object.values(matches)));
        await w.matches.replaceBracket(other.event, feedWrite([matchWrite(1, 1, [other.rowOf('A'), other.rowOf('B')], { scheduledDate: new Date(receivedAt.getTime() - HOUR) })]));
        const gameOf = async (id: string) => (await matchOf(w, event, id)).games[0].id;
        const status = async (id: string, gameStatus: MatchStatus) => w.games.applySync({ enterableFacts: FED_FACTS,
          sportEventId: event, providerCode: null, created: [], mapped: [], moved: [], rescheduled: [], periods: [],
          scores: [{ id: await gameOf(id), sportEventRoundMatchId: id, status: gameStatus, completedAt: gameStatus === MatchStatus.COMPLETED ? receivedAt : null, sides: [] }],
        });
        await status(matches.live.id, MatchStatus.IN_PROGRESS);
        await status(matches.final.id, MatchStatus.COMPLETED);
        await w.games.recordEventNotification([event], receivedAt);
        const stamped = (await w.matches.findResultsBySportEvent(event)).map((match) => match.games[0].lastProviderNotificationAt !== null);
        expect(stamped).toEqual([true, true, false, false, false]);
        expect((await w.matches.findResultsBySportEvent(other.event))[0].games[0].lastProviderNotificationAt).toBeNull();
      });
    });

    describe('FieldGameRepository.applyResults', () => {
      it('writes each round\'s side results and status and every standing, and refuses a round the event lacks', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldEvent(w, league, ['Amy', 'Bob']);
        await w.fieldGames.applyResults(event, { standingsBefore: await w.fieldGames.findStandings(event),
          writtenAt: new Date(),
          games: [{ roundNumber: 1, status: MatchStatus.COMPLETED, completedAt: at(7.5), sides: [fieldSide(rowOf('Amy'), 68, 1), fieldSide(rowOf('Bob'), 71, 2)] }],
          standings: [standing(rowOf('Amy'), 1), standing(rowOf('Bob'), 2)],
        });
        await w.fieldGames.applyResults(event, { standingsBefore: await w.fieldGames.findStandings(event), writtenAt: new Date(), games: [{ roundNumber: 1, status: MatchStatus.COMPLETED, completedAt: at(7.5), sides: [fieldSide(rowOf('Bob'), 69, 1)] }], standings: [standing(rowOf('Bob'), 1)] });
        await expect(w.fieldGames.applyResults(event, { standingsBefore: await w.fieldGames.findStandings(event), writtenAt: new Date(), games: [{ roundNumber: 9, status: MatchStatus.IN_PROGRESS, completedAt: null, sides: [] }], standings: [] })).rejects.toThrow();
        const results = await w.fieldGames.findResults(event);
        expect(results.map((row) => [row.sportEventParticipantId, row.score, row.gameStatus]).sort((left, right) => byText(String(left[0]), String(right[0]))))
          .toEqual([[rowOf('Amy'), 68, MatchStatus.COMPLETED], [rowOf('Bob'), 69, MatchStatus.COMPLETED]].sort((left, right) => byText(String(left[0]), String(right[0]))));
        expect((await w.fieldGames.findStandings(event)).find((row) => row.sportEventParticipantId === rowOf('Bob'))?.position).toBe(1);
      });

      it('answers each named competitor\'s side result as written, the id the event\'s results then read, for a new round and one written again (#3731)', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldEvent(w, league, ['Amy', 'Bob']);
        const idsOf = async () => new Map((await w.fieldGames.findResults(event)).map((each) => [each.sportEventParticipantId, each.sideResultId]));
        const answered = (written: Awaited<ReturnType<typeof w.fieldGames.applyResults>>) => new Map(written.sideResults.map((each) => [each.sportEventParticipantId, [each.roundNumber, each.sideResultId]]));

        const first = await w.fieldGames.applyResults(event, { standingsBefore: [], writtenAt: new Date(), games: [{ roundNumber: 1, status: MatchStatus.IN_PROGRESS, completedAt: null, sides: [fieldSide(rowOf('Amy'), 35, 1), fieldSide(rowOf('Bob'), 36, 2)] }], standings: [] });
        const afterFirst = await idsOf();
        expect(answered(first)).toEqual(new Map([[rowOf('Amy'), [1, afterFirst.get(rowOf('Amy'))]], [rowOf('Bob'), [1, afterFirst.get(rowOf('Bob'))]]]));

        const again = await w.fieldGames.applyResults(event, { standingsBefore: [], writtenAt: new Date(), games: [{ roundNumber: 1, status: MatchStatus.IN_PROGRESS, completedAt: null, sides: [fieldSide(rowOf('Bob'), 34, 1)] }], standings: [] });
        expect(answered(again)).toEqual(new Map([[rowOf('Bob'), [1, (await idsOf()).get(rowOf('Bob'))]]]));
      });

      it('cancels every round not yet decided when the feed calls play off', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldEvent(w, league, ['Amy'], 3);
        await w.fieldGames.applyResults(event, { standingsBefore: await w.fieldGames.findStandings(event), writtenAt: new Date(), games: [{ roundNumber: 1, status: MatchStatus.COMPLETED, completedAt: at(7.5), sides: [fieldSide(rowOf('Amy'), 70, 1)] }], standings: [] });
        await w.fieldGames.applyResults(event, { standingsBefore: await w.fieldGames.findStandings(event), writtenAt: new Date(), games: [{ roundNumber: 2, status: MatchStatus.IN_PROGRESS, completedAt: null, sides: [fieldSide(rowOf('Amy'), 35, 1)] }], standings: [], cancelUnfinished: true });
        expect((await w.fieldGames.findResults(event)).map((row) => [row.roundNumber, row.gameStatus])).toEqual([[1, MatchStatus.COMPLETED], [2, MatchStatus.CANCELLED]]);
        expect(await w.fieldGames.hasUndecidedRounds(event)).toBe(false);
      });
    });

    describe('FieldGameRepository.findResults', () => {
      it('answers the event\'s side results by round then field row, not another event\'s', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldEvent(w, league, ['Amy', 'Bob']);
        const other = await fieldEvent(w, league, ['Cat']);
        await w.fieldGames.applyResults(event, { standingsBefore: await w.fieldGames.findStandings(event),
          writtenAt: new Date(),
          games: [
            { roundNumber: 2, status: MatchStatus.IN_PROGRESS, completedAt: null, sides: [fieldSide(rowOf('Bob'), 36, 1), fieldSide(rowOf('Amy'), 37, 2)] },
            { roundNumber: 1, status: MatchStatus.COMPLETED, completedAt: at(7.5), sides: [fieldSide(rowOf('Amy'), 70, 1), fieldSide(rowOf('Bob'), 72, 2)] },
          ],
          standings: [],
        });
        await w.fieldGames.applyResults(other.event, { standingsBefore: await w.fieldGames.findStandings(other.event), writtenAt: new Date(), games: [{ roundNumber: 1, status: MatchStatus.COMPLETED, completedAt: at(7.5), sides: [fieldSide(other.rowOf('Cat'), 70, 1)] }], standings: [] });
        const [first, second] = [rowOf('Amy'), rowOf('Bob')].sort(byText);
        expect((await w.fieldGames.findResults(event)).map((row) => [row.roundNumber, row.sportEventParticipantId])).toEqual([[1, first], [1, second], [2, first], [2, second]]);
      });
    });

    describe('FieldGameRepository.findSideResults', () => {
      it('answers the results of the sides named, across events, leaving out the Games\' other sides, another round\'s and a side the Game does not have, and none for no sides', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldEvent(w, league, ['Amy', 'Bob'], 2);
        const other = await fieldEvent(w, league, ['Cat', 'Dan']);
        await w.fieldGames.applyResults(event, { standingsBefore: await w.fieldGames.findStandings(event),
          writtenAt: new Date(),
          games: [
            { roundNumber: 1, status: MatchStatus.COMPLETED, completedAt: at(7.5), sides: [fieldSide(rowOf('Amy'), 70, 1), fieldSide(rowOf('Bob'), 72, 2)] },
            { roundNumber: 2, status: MatchStatus.IN_PROGRESS, completedAt: null, sides: [fieldSide(rowOf('Amy'), 36, 1)] },
          ],
          standings: [],
        });
        await w.fieldGames.applyResults(other.event, { standingsBefore: await w.fieldGames.findStandings(other.event), writtenAt: new Date(), games: [{ roundNumber: 1, status: MatchStatus.COMPLETED, completedAt: at(7.5), sides: [fieldSide(other.rowOf('Cat'), 68, 1), fieldSide(other.rowOf('Dan'), 74, 2)] }], standings: [] });
        const resultOf = async (sportEventId: string, rowId: string) => {
          const result = (await w.fieldGames.findResults(sportEventId)).find((row) => row.roundNumber === 1 && row.sportEventParticipantId === rowId);
          if (!result) throw new Error('round 1 was not written');
          return result;
        };
        const [amy, cat] = [await resultOf(event, rowOf('Amy')), await resultOf(other.event, other.rowOf('Cat'))];

        const found = await w.fieldGames.findSideResults([amy, cat, { gameId: amy.gameId, sideNumber: 99 }].map(({ gameId, sideNumber }) => ({ gameId, sideNumber })));

        const byRow = (left: { sportEventParticipantId: string }, right: { sportEventParticipantId: string }) => byText(left.sportEventParticipantId, right.sportEventParticipantId);
        expect([...found].sort(byRow)).toEqual([amy, cat].sort(byRow));
        expect(await w.fieldGames.findSideResults([])).toEqual([]);
      });
    });

    describe('FieldGameRepository.findRoundGame and FieldGameRepository.findRoundGameById', () => {
      it('answers one round\'s FIELD Game by its number or its id, and null for a round never played, another event\'s Game and an id no Game has', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldEvent(w, league, ['Amy'], 3);
        const other = await fieldEvent(w, league, ['Cat'], 3);
        await w.fieldGames.applyResults(event, { standingsBefore: await w.fieldGames.findStandings(event), writtenAt: new Date(), standings: [], games: [
          { roundNumber: 1, status: MatchStatus.COMPLETED, completedAt: at(7.5), sides: [fieldSide(rowOf('Amy'), 70, 1)] },
          { roundNumber: 2, status: MatchStatus.IN_PROGRESS, completedAt: null, sides: [fieldSide(rowOf('Amy'), 36, 1)] },
        ] });
        await w.fieldGames.applyResults(other.event, { standingsBefore: await w.fieldGames.findStandings(other.event), writtenAt: new Date(), standings: [], games: [{ roundNumber: 3, status: MatchStatus.COMPLETED, completedAt: at(9.5), sides: [fieldSide(other.rowOf('Cat'), 70, 1)] }] });
        const second = await w.fieldGames.findRoundGame(event, 2);
        const elsewhere = await w.fieldGames.findRoundGame(other.event, 3);
        if (second === null || elsewhere === null) throw new Error('a round\'s Game was not written');

        expect(second).toEqual({ sportEventId: event, roundNumber: 2, gameId: second.gameId, status: MatchStatus.IN_PROGRESS });
        expect(await w.fieldGames.findRoundGameById(event, second.gameId)).toEqual(second);
        expect(await w.fieldGames.findRoundGame(event, 3)).toBeNull();
        expect(await w.fieldGames.findRoundGameById(event, elsewhere.gameId)).toBeNull();
        expect(await w.fieldGames.findRoundGameById(event, randomUUID())).toBeNull();
      });

      it('answers null for a round that holds only head-to-head matches, by its number and by its match\'s Game id', async () => {
        const w = world();
        const league = await w.sportLeague({ sport: Sport.FOOTBALL });
        const { event, rowOf } = await h2hEvent(w, league, ['A', 'B', 'C', 'D']);
        await fourTeamBracket(w, event, rowOf);
        const gameIds = (await w.matches.findResultsBySportEvent(event)).filter((match) => match.roundNumber === 1).flatMap((match) => match.games.map((game) => game.id));

        expect(gameIds).toHaveLength(2);
        expect(await w.fieldGames.findRoundGame(event, 1)).toBeNull();
        expect(await w.fieldGames.findRoundGameById(event, gameIds[0] ?? '')).toBeNull();
        expect(await w.fieldGames.findRoundGamesByIds(gameIds)).toEqual([]);
        expect(await w.fieldGames.findRoundGamesInSlots(gameIds)).toEqual([]);
      });
    });

    describe('FieldGameRepository.findStandings', () => {
      it('answers the event\'s standings by field row, not another event\'s', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldEvent(w, league, ['Amy', 'Bob', 'Cat']);
        const other = await fieldEvent(w, league, ['Dan']);
        await w.fieldGames.applyResults(event, { standingsBefore: await w.fieldGames.findStandings(event), writtenAt: new Date(), games: [], standings: [standing(rowOf('Cat'), 1), standing(rowOf('Amy'), 2), standing(rowOf('Bob'), 3)] });
        await w.fieldGames.applyResults(other.event, { standingsBefore: await w.fieldGames.findStandings(other.event), writtenAt: new Date(), games: [], standings: [standing(other.rowOf('Dan'), 1)] });
        expect((await w.fieldGames.findStandings(event)).map((row) => row.sportEventParticipantId)).toEqual([rowOf('Amy'), rowOf('Bob'), rowOf('Cat')].sort(byText));
      });
    });

    describe('FieldGameRepository.findStandingsOfRows', () => {
      it('answers the standings of the asked field rows only, by field row, leaving out another row\'s and another event\'s, a row with no standing, and nothing for no rows (#3284)', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldEvent(w, league, ['Amy', 'Bob', 'Cat', 'Eve']);
        const other = await fieldEvent(w, league, ['Dan']);
        await w.fieldGames.applyResults(event, { writtenAt: new Date(), games: [], standingsBefore: [], standings: [standing(rowOf('Cat'), 1), standing(rowOf('Amy'), 2), standing(rowOf('Bob'), 3)] });
        await w.fieldGames.applyResults(other.event, { writtenAt: new Date(), games: [], standingsBefore: [], standings: [standing(other.rowOf('Dan'), 1)] });

        const asked = await w.fieldGames.findStandingsOfRows([rowOf('Cat'), rowOf('Amy'), rowOf('Eve')]);

        expect(asked.map((row) => [row.sportEventParticipantId, row.position])).toEqual([[rowOf('Amy'), 2], [rowOf('Cat'), 1]].sort((left, right) => byText(String(left[0]), String(right[0]))));
        expect(await w.fieldGames.findStandingsOfRows([])).toEqual([]);
      });
    });

    describe('FieldGameRepository.findFieldRounds', () => {
      it('answers the asked events\' rounds by event then round, each called off once the feed calls it off and a round played not, leaving out an event not asked for (#3359, #3523)', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldEvent(w, league, ['Amy'], 3);
        const other = await fieldEvent(w, league, ['Cat'], 2);
        const third = await fieldEvent(w, league, ['Dee'], 1);
        const shown = async (sportEventIds: string[]) => (await w.fieldGames.findFieldRounds(sportEventIds))
          .map((round) => `${round.sportEventId}:${String(round.roundNumber)}:${round.calledOff ? 'off' : 'on'}`);
        expect(await shown([event])).toEqual([`${event}:1:on`, `${event}:2:on`, `${event}:3:on`]);
        await w.fieldGames.applyResults(event, { standingsBefore: await w.fieldGames.findStandings(event), writtenAt: new Date(), games: [{ roundNumber: 1, status: MatchStatus.COMPLETED, completedAt: at(7.5), sides: [fieldSide(rowOf('Amy'), 70, 1)] }], standings: [] });
        await w.fieldGames.applyResults(event, { standingsBefore: await w.fieldGames.findStandings(event), writtenAt: new Date(), games: [{ roundNumber: 2, status: MatchStatus.IN_PROGRESS, completedAt: null, sides: [fieldSide(rowOf('Amy'), 35, 1)] }], standings: [], cancelUnfinished: true });
        await w.fieldGames.applyResults(other.event, { standingsBefore: await w.fieldGames.findStandings(other.event), writtenAt: new Date(), games: [{ roundNumber: 1, status: MatchStatus.IN_PROGRESS, completedAt: null, sides: [fieldSide(other.rowOf('Cat'), 35, 1)] }], standings: [], cancelUnfinished: true });
        await w.fieldGames.applyResults(third.event, { standingsBefore: await w.fieldGames.findStandings(third.event), writtenAt: new Date(), games: [], standings: [], cancelUnfinished: true });
        // The round played stands; the one in play when the feed called it off, and the one not yet started, are called off.
        expect(await shown([event])).toEqual([`${event}:1:on`, `${event}:2:off`, `${event}:3:off`]);
        // Two events at once, each event's rounds together and in round order; the third, not asked for, left out.
        expect(await shown([other.event, event])).toEqual([`${event}:1:on`, `${event}:2:off`, `${event}:3:off`, `${other.event}:1:off`, `${other.event}:2:off`].sort(byText));
      });
    });

    describe('FieldGameRepository.findRoundGamesByIds and FieldGameRepository.findRoundGamesInSlots', () => {
      it('answers the rounds the asked FIELD Games are of, of several events, by round number, the second with the slot each is played in: not a Game no one asked for, an id no Game has, or any for no ids', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldEvent(w, league, ['Amy'], 3);
        const other = await fieldEvent(w, league, ['Cat'], 3);
        await w.fieldGames.applyResults(event, { standingsBefore: await w.fieldGames.findStandings(event), writtenAt: new Date(), standings: [], games: [
          { roundNumber: 1, status: MatchStatus.COMPLETED, completedAt: at(7.5), sides: [fieldSide(rowOf('Amy'), 70, 1)] },
          { roundNumber: 3, status: MatchStatus.CANCELLED, completedAt: null, sides: [] },
        ] });
        await w.fieldGames.applyResults(other.event, { standingsBefore: await w.fieldGames.findStandings(other.event), writtenAt: new Date(), standings: [], games: [{ roundNumber: 2, status: MatchStatus.IN_PROGRESS, completedAt: null, sides: [fieldSide(other.rowOf('Cat'), 35, 1)] }] });
        const gameOf = async (sportEventId: string, roundNumber: number) => (await w.fieldGames.findRoundGame(sportEventId, roundNumber))?.gameId ?? '';
        const slotOf = async (sportEventId: string, roundNumber: number) => (await w.rounds.findByNumber(sportEventId, roundNumber))?.slot.seasonSlotId;
        const third = { sportEventId: event, roundNumber: 3, gameId: await gameOf(event, 3), status: MatchStatus.CANCELLED };
        const elsewhere = { sportEventId: other.event, roundNumber: 2, gameId: await gameOf(other.event, 2), status: MatchStatus.IN_PROGRESS };
        const asked = [third.gameId, elsewhere.gameId, randomUUID()];

        expect(await w.fieldGames.findRoundGamesByIds(asked)).toEqual([elsewhere, third]);
        expect(await w.fieldGames.findRoundGamesInSlots(asked)).toEqual([
          { ...elsewhere, seasonSlotId: await slotOf(other.event, 2) },
          { ...third, seasonSlotId: await slotOf(event, 3) },
        ]);
        expect(await w.fieldGames.findRoundGamesByIds([])).toEqual([]);
        expect(await w.fieldGames.findRoundGamesInSlots([])).toEqual([]);
      });
    });

    describe('FieldGameRepository.hasUndecidedRounds', () => {
      it('answers true while a round has no result or one not decided, false once every round is', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldEvent(w, league, ['Amy'], 2);
        const done = async (roundNumber: number, status: MatchStatus) => w.fieldGames.applyResults(event, { standingsBefore: await w.fieldGames.findStandings(event), writtenAt: new Date(), games: [{ roundNumber, status, completedAt: status === MatchStatus.COMPLETED ? at(7.5) : null, sides: [fieldSide(rowOf('Amy'), 70, 1)] }], standings: [] });
        expect(await w.fieldGames.hasUndecidedRounds(event)).toBe(true);
        await done(1, MatchStatus.COMPLETED);
        await done(2, MatchStatus.IN_PROGRESS);
        expect(await w.fieldGames.hasUndecidedRounds(event)).toBe(true);
        await done(2, MatchStatus.COMPLETED);
        expect(await w.fieldGames.hasUndecidedRounds(event)).toBe(false);
      });
    });

    describe('SyncSlotsReader.findSyncSlots', () => {
      it('answers the Season\'s slots the sync keeps by id, each with its event, dates and status, not a test slot nor another Season\'s', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(7), slotStatus: SeasonSlotStatus.IN_PROGRESS });
        const free = await w.slot(league, at(14));
        await w.slot(league, at(21), { testSlot: true });
        const nextSeason = await w.season(league.id, 2032);
        await w.event(league, { startsAt: at(380), seasonId: nextSeason });
        const [eventSlot] = (await w.events.findSlots([event])).get(event) ?? [];
        const slots = await w.syncSlots.findSyncSlots(league.seasonId, randomUUID());
        expect(slots.map((slot) => ({ id: slot.seasonSlotId, event: slot.sportEventId, startsAt: slot.startsAt, status: slot.status }))).toEqual([
          { id: eventSlot.id, event, startsAt: at(7), status: SeasonSlotStatus.IN_PROGRESS },
          { id: free, event: null, startsAt: at(14), status: SeasonSlotStatus.SCHEDULED },
        ].sort((left, right) => byText(left.id, right.id)));
      });
    });

    describe('SyncSlotsReader.findTestSyncSlots', () => {
      it('answers the Season\'s test slots by id, each placed by its own id alone and an event of its own, for a provider naming our keys, and none for a provider naming its own (#3290)', async () => {
        const w = world();
        const league = await w.sportLeague();
        await w.slot(league, at(14));
        const first = await w.slot(league, at(21), { testSlot: true });
        const second = await w.slot(league, at(28), { testSlot: true });
        const ours = await w.providerMapping(league, { namesOurKeys: true });
        const theirs = await w.providerMapping(league, { namesOurKeys: false });

        const slots = await w.syncSlots.findTestSyncSlots(league.seasonId, ours);

        expect(slots.map((slot) => ({ id: slot.seasonSlotId, place: slot.providerPlace, grouping: slot.eventGrouping, window: slot.window, week: slot.calendarWeek, linked: slot.linkedCode, event: slot.sportEventId }))).toEqual([first, second].sort((left, right) => byText(left, right)).map((id) => (
          { id, place: vendorPlace(id), grouping: EventGrouping.EVENT_PER_SLOT, window: null, week: null, linked: null, event: null }
        )));
        expect(await w.syncSlots.findTestSyncSlots(league.seasonId, theirs)).toEqual([]);
      });
    });

    describe('SyncSlotsReader.findTimedStartSlots and findWeekPollSlots', () => {
      it('answers the Season\'s scheduled slots with a start for a timed start, not a test slot nor one under way, and no slot for a poll where none is a week (#2165, #2781)', async () => {
        const w = world();
        const league = await w.sportLeague();
        await w.event(league, { startsAt: at(7), slotStatus: SeasonSlotStatus.IN_PROGRESS });
        await w.slot(league, at(14));
        await w.slot(league, at(21), { testSlot: true });
        const ours = await w.providerMapping(league, { namesOurKeys: true });

        const timed = await w.syncSlots.findTimedStartSlots(league.seasonId, ours);

        expect(timed.map(({ startsAt, status, linkedCode, providerPlace }) => ({ startsAt, status, linkedCode, providerPlace }))).toEqual([{ startsAt: at(14), status: SeasonSlotStatus.SCHEDULED, linkedCode: null, providerPlace: null }]);
        expect(await w.syncSlots.findWeekPollSlots(league.seasonId, ours)).toEqual([]);
      });
    });

    describe('SportEventRepository.findSlots', () => {
      it('answers an event\'s slots in play order, the earlier start first whatever order the event was made with, asked alone or with others (#2971)', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(21), laterSlotsAt: [at(7), at(14)] });
        const other = await w.event(league, { startsAt: at(28), laterSlotsAt: [at(3)] });
        const startsOf = (slots: Map<string, readonly { startsAt: Date | null }[]>, id: string) => slots.get(id)?.map((slot) => slot.startsAt);

        expect(startsOf(await w.events.findSlots([event]), event)).toEqual([at(7), at(14), at(21)]);
        const both = await w.events.findSlots([other, event]);
        expect([startsOf(both, event), startsOf(both, other)]).toEqual([[at(7), at(14), at(21)], [at(3), at(28)]]);
      });

      it('answers a regular-season slot before a postseason one though the postseason slot starts first, asked alone or with others (#2971)', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(14), postseasonSlotAt: at(7) });
        const other = await w.event(league, { startsAt: at(21) });
        const startsOf = (slots: Map<string, readonly { startsAt: Date | null }[]>) => slots.get(event)?.map((slot) => slot.startsAt);

        expect(startsOf(await w.events.findSlots([event]))).toEqual([at(14), at(7)]);
        expect(startsOf(await w.events.findSlots([other, event]))).toEqual([at(14), at(7)]);
      });
    });

    describe('SportEventRepository.findSlotStartTiming', () => {
      it('answers the event\'s league time zone and each slot\'s status and posted start, and null for an unknown event', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(7) });
        const [eventSlot] = (await w.events.findSlots([event])).get(event) ?? [];
        expect(await w.events.findSlotStartTiming(event)).toEqual({
          timeZone: 'UTC',
          kindSyncProviders: [],
          slots: [{ status: eventSlot.status, startsAt: at(7), startsAtPrecision: eventSlot.startsAtPrecision, isTestData: false }],
        });
        expect(await w.events.findSlotStartTiming(randomUUID())).toBeNull();
      });
    });

    describe('SlotPlayWriter.takeSlots and SportLeagueSeasonRepository.recordSyncedSlots', () => {
      it('[leaves-others] gives an event the slots it now plays, leaving a slot another event holds, and writes slots\' new dates', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(7) });
        const holder = await w.event(league, { startsAt: at(28) });
        const free = await w.slot(league, at(14));
        const [held] = (await w.events.findSlots([holder])).get(holder) ?? [];
        await w.seasonSlots.takeSlots([{ sportEventId: event, sportLeagueSeasonId: league.seasonId, seasonSlotId: free }, { sportEventId: event, sportLeagueSeasonId: league.seasonId, seasonSlotId: held.id }]);
        await w.seasonSlots.recordSyncedSlots({
          slotDates: [{ seasonSlotId: free, startsAt: at(15), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at(16), endsAtPrecision: StartPrecision.DATE_TIME, read: { startsAt: at(14), startsAtPrecision: StartPrecision.DATE_TIME } }],
          confirmedWindows: [],
          startFills: { at: new Date(), effects: [] },
          jobs: [],
        });
        const slots = await w.events.findSlots([event, holder]);
        expect(ids(slots.get(event) ?? []).includes(free)).toBe(true);
        expect(ids(slots.get(event) ?? []).includes(held.id)).toBe(false);
        expect(ids(slots.get(holder) ?? [])).toEqual([held.id]);
        expect((slots.get(event) ?? []).find((slot) => slot.id === free)?.startsAt).toEqual(at(15));
      });

      it('writes a start the feed sent as a day only with its precision, and reads it back as a day only (#3097)', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(7) });
        const free = await w.slot(league, at(14));
        const day = new Date(Date.UTC(at(15).getUTCFullYear(), at(15).getUTCMonth(), at(15).getUTCDate()));
        await w.seasonSlots.takeSlots([{ sportEventId: event, sportLeagueSeasonId: league.seasonId, seasonSlotId: free }]);
        await w.seasonSlots.recordSyncedSlots({
          slotDates: [{ seasonSlotId: free, startsAt: day, startsAtPrecision: StartPrecision.DATE, endsAt: at(16), endsAtPrecision: StartPrecision.DATE, read: { startsAt: at(14), startsAtPrecision: StartPrecision.DATE_TIME } }],
          confirmedWindows: [],
          startFills: { at: new Date(), effects: [] },
          jobs: [],
        });
        const written = ((await w.events.findSlots([event])).get(event) ?? []).find((slot) => slot.id === free);
        expect({ startsAt: written?.startsAt, startsAtPrecision: written?.startsAtPrecision }).toEqual({ startsAt: day, startsAtPrecision: StartPrecision.DATE });
      });

      it('[leaves-others] leaves a slot whose start is no longer the one the writer read and answers it skipped, writing the other slot\'s dates (#3909)', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(7) });
        const moved = await w.slot(league, at(14));
        const kept = await w.slot(league, at(21));
        const read = (startsAt: Date) => ({ startsAt, startsAtPrecision: StartPrecision.DATE_TIME });
        await w.seasonSlots.takeSlots([{ sportEventId: event, sportLeagueSeasonId: league.seasonId, seasonSlotId: moved }, { sportEventId: event, sportLeagueSeasonId: league.seasonId, seasonSlotId: kept }]);
        const written = await w.seasonSlots.recordSyncedSlots({
          slotDates: [
            // Read before a root admin's start moved it from at(13).
            { seasonSlotId: moved, startsAt: at(15), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at(16), endsAtPrecision: StartPrecision.DATE_TIME, read: read(at(13)) },
            { seasonSlotId: kept, startsAt: at(22), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at(23), endsAtPrecision: StartPrecision.DATE_TIME, read: read(at(21)) },
          ],
          confirmedWindows: [],
          startFills: { at: new Date(), effects: [] },
          jobs: [],
        });
        const slots = (await w.events.findSlots([event])).get(event) ?? [];
        expect(written).toEqual({ skippedSeasonSlotIds: [moved] });
        expect(slots.find((slot) => slot.id === moved)?.startsAt).toEqual(at(14));
        expect(slots.find((slot) => slot.id === kept)?.startsAt).toEqual(at(22));
      });
    });
  },
);

describe('FieldGameRepository.findRoundGamesByIds and FieldGameRepository.findRoundGamesInSlots, however many Games are named', () => {
  const eachRoundPlayed = async (rounds: number) => {
    const w = await postgresSportEvents();
    const { event, rowOf } = await fieldEvent(w, await w.sportLeague(), ['Amy'], rounds);
    const numbers = Array.from({ length: rounds }, (_, index) => index + 1);
    await w.fieldGames.applyResults(event, { standingsBefore: [], writtenAt: new Date(), standings: [], games: numbers.map((roundNumber) => ({ roundNumber, status: MatchStatus.COMPLETED, completedAt: at(7.5), sides: [fieldSide(rowOf('Amy'), 70, 1)] })) });
    return { w, gameIds: [...new Set((await w.fieldGames.findResults(event)).map(({ gameId }) => gameId))] };
  };

  it('FieldGameRepository.findRoundGamesByIds sends the same statements for 2 Games as for 20', async () => {
    await expectSameStatementCount({ seed: eachRoundPlayed, call: ({ w, gameIds }) => w.fieldGames.findRoundGamesByIds(gameIds), rowsShown: (found) => found.length });
  });

  it('FieldGameRepository.findRoundGamesInSlots sends the same statements for 2 Games as for 20', async () => {
    await expectSameStatementCount({ seed: eachRoundPlayed, call: ({ w, gameIds }) => w.fieldGames.findRoundGamesInSlots(gameIds), rowsShown: (found) => found.length });
  });
});

describe('FieldGameRepository.findSideResults, however many sides are named', () => {
  it('sends the same statements for 2 sides as for 20', async () => {
    await expectSameStatementCount({
      seed: async (golfers) => {
        const w = await postgresSportEvents();
        const names = Array.from({ length: golfers }, (_, index) => `Golfer ${String(index + 1)}`);
        const { event, rowOf } = await fieldEvent(w, await w.sportLeague(), names);
        await w.fieldGames.applyResults(event, { standingsBefore: [], writtenAt: new Date(), games: [{ roundNumber: 1, status: MatchStatus.COMPLETED, completedAt: at(7.5), sides: names.map((name, index) => fieldSide(rowOf(name), 70, index + 1)) }], standings: [] });
        return { w, sides: (await w.fieldGames.findResults(event)).map(({ gameId, sideNumber }) => ({ gameId, sideNumber })) };
      },
      call: ({ w, sides }) => w.fieldGames.findSideResults(sides),
      rowsShown: (found) => found.length,
    });
  });
});
