import { legacyMatch, MatchSide, withHomeAway } from '../../support/match-sides';
import { buildCoveredSlot } from '../../factories';
import { expectDefined } from '../../support/expect-defined';
import {
  ContestEntryStatus,
  MatchStatus,
  ContestType,
  PredictionVoidReason,
  SeasonSlotStatus,
  SportEventStatus,
  SurvivorWeekCause,
  SurvivorWeekOutcome,
  type SportEvent,
  type SportEventRoundMatchResults,
} from '@poolmaster/shared/domain';
import type { ContestEntrySeasonPrediction, ContestEntryWithSquad, EntrySettledSurvivorWeek } from '@poolmaster/shared/db';
import {
  loadSurvivorSeason,
  loadSurvivorRecords,
  openWeekShapes,
  survivorWeeksOf,
  type SurvivorSeasonPick,
  type SurvivorStandingsReadDeps,
} from '../../../packages/core-api/src/modules/contests/survivor-standings';

// The survivor season read straight from its ports (#785): how events become weeks, and how
// entries are ranked when the season holds an event with no games yet, or picks no week has.

const NOW = new Date('2026-09-20T00:00:00.000Z');

/** The contest's row for a week's one Season slot (#2016): where an entry's status for the week sits. */
const slotOfWeek = (sportEventId: string) => `contest-slot-season-slot-${sportEventId}`;

/** A survivor contest covering each week's one Season slot. */
function survivorContest(sportEventIds: string[]) {
  return {
    id: 'survivor',
    contestType: ContestType.SURVIVOR,
    sportEventIds,
    coveredSlots: sportEventIds.map((sportEventId) => buildCoveredSlot({ seasonSlotId: `season-slot-${sportEventId}`, sportEventId })),
  };
}

function week(id: string, startDate: Date, overrides: Partial<SportEvent> = {}): SportEvent {
  return { id, name: id, startDate, status: SportEventStatus.SCHEDULED, roundCount: 0, sport: 'FOOTBALL', ...overrides } as SportEvent;
}

/** A game of the week's one Season slot. */
function game(id: string, sportEventId: string, roundNumber = 1): SportEventRoundMatchResults {
  const slot = legacyMatch({ id, sportEventId }).slot;
  return legacyMatch({ id, sportEventId, roundNumber, slot: { ...slot, seasonSlotId: `season-slot-${sportEventId}` }, status: MatchStatus.SCHEDULED, scheduledDate: null, homeSportEventParticipantId: `${id}-home`, awaySportEventParticipantId: `${id}-away`, winnerSide: null });
}

function entry(id: string, entryNumber: number, submittedFor: string[]): ContestEntryWithSquad {
  return {
    id, contestId: 'survivor', squadId: `squad-${id}`, squadName: `Squad ${id}`, entryNumber, name: `Entry ${id}`,
    slots: submittedFor.map((sportEventId) => ({ contestSeasonSlotId: slotOfWeek(sportEventId), status: ContestEntryStatus.SUBMITTED })),
    createdAt: NOW, updatedAt: NOW,
  };
}

/** What a settled week of the contest saved, with the entries' outcomes in it. */
interface SettledWeek { sportEventId: string; entries: Array<Omit<EntrySettledSurvivorWeek, 'contestSeasonSlotId'>> }

function deps(events: SportEvent[], matches: SportEventRoundMatchResults[], entries: ContestEntryWithSquad[] = [], predictions: ContestEntrySeasonPrediction[] = [], settledWeeks: SettledWeek[] = []) {
  const shapeReads: string[][] = [];
  const reads: SurvivorStandingsReadDeps = {
    sportEvents: { findContestEvents: async (ids) => events.filter((event) => ids.includes(event.id)) },
    entries: { findByContestWithSquad: async () => entries },
    predictions: { findByEntriesAndEvents: async () => predictions },
    slotStandings: {
      findSettledGameSlots: async () => settledWeeks.map(({ sportEventId }) => ({ contestId: 'survivor', contestSeasonSlotId: slotOfWeek(sportEventId), tiebreakerActual: null, countedGameCount: 1 })),
      findSettledSurvivorWeeks: async (entryIds) => settledWeeks.flatMap(({ sportEventId, entries: saved }) => saved
        .filter((row) => entryIds.includes(row.contestEntryId)).map((row) => ({ ...row, contestSeasonSlotId: slotOfWeek(sportEventId) }))),
    },
  };
  // The open weeks' games as every reader but the board reads them, recording the slots asked for.
  const readOpenGames = openWeekShapes({
    slotShapes: async (sportEventIds, seasonSlotIds) => {
      shapeReads.push([...seasonSlotIds]);
      return matches.filter((match) => sportEventIds.includes(match.sportEventId) && seasonSlotIds.includes(match.slot.seasonSlotId));
    },
  });
  return { reads, readOpenGames, shapeReads };
}

type World = ReturnType<typeof deps>;

/** The contest's weeks as the records read holds them. */
async function weeksOf(world: World, contest: ReturnType<typeof survivorContest>, known: Parameters<typeof loadSurvivorRecords>[5] = {}) {
  return (await loadSurvivorRecords(world.reads, contest, [], NOW, world.readOpenGames, known)).weeks;
}

describe('a survivor contest\'s weeks', () => {
  it('makes each covered slot a week in the contest\'s play order with its own slot\'s games, named by its event, and gives a slot with no games yet a week with none (#2016)', async () => {
    const kickoff = new Date('2026-09-13T17:00:00.000Z');
    const weeks = await weeksOf(
      deps([week('week-b', kickoff, { status: SportEventStatus.COMPLETED }), week('week-a', kickoff, { status: SportEventStatus.COMPLETED })], [game('g1', 'week-a')]),
      survivorContest(['week-b', 'week-a']),
    );

    expect(weeks.map((each) => [each.weekNumber, each.contestSeasonSlotId, each.seasonSlotId, each.name, each.roundOfEvent, each.games.length])).toEqual([
      [1, slotOfWeek('week-b'), 'season-slot-week-b', 'week-b', false, 0],
      [2, slotOfWeek('week-a'), 'season-slot-week-a', 'week-a', false, 1],
    ]);
  });

  it('leaves out a covered slot no event plays yet, which is no week so far', async () => {
    const contest = survivorContest(['week-a']);
    const weeks = await weeksOf(
      deps([week('week-a', NOW)], [game('g1', 'week-a')]),
      { ...contest, coveredSlots: [...contest.coveredSlots, buildCoveredSlot({ seasonSlotId: 'season-slot-wild-card', sportEventId: null })] },
    );

    expect(weeks.map((each) => each.contestSeasonSlotId)).toEqual([slotOfWeek('week-a')]);
  });
  it('starts each week at its own slot\'s stored lock, whatever its event\'s start or status (#3078)', async () => {
    const playIn = { ...game('play-in', 'playoffs', 1), slot: { ...game('play-in', 'playoffs', 1).slot, seasonSlotId: 'season-slot-play-in' } };
    const roundOf16 = game('r16', 'playoffs', 2);
    const underWay = week('playoffs', new Date(NOW.getTime() - 14 * 86_400_000), { status: SportEventStatus.IN_PROGRESS });
    const contest = {
      ...survivorContest(['playoffs']),
      coveredSlots: [
        buildCoveredSlot({ seasonSlotId: 'season-slot-play-in', sportEventId: 'playoffs', locksAt: new Date(NOW.getTime() - 60_000) }),
        buildCoveredSlot({ seasonSlotId: 'season-slot-playoffs', sportEventId: 'playoffs', locksAt: new Date(NOW.getTime() + 60_000) }),
      ],
    };

    const weeks = await weeksOf(deps([underWay], [playIn, roundOf16]), contest);

    expect(weeks.map((each) => [each.seasonSlotId, each.started])).toEqual([['season-slot-play-in', true], ['season-slot-playoffs', false]]);
  });

  it('marks the week of a cancelled covered slot cancelled, and leaves the others counting', async () => {
    const contest = survivorContest(['week-a', 'week-b']);
    const weeks = await weeksOf(
      deps([week('week-a', NOW), week('week-b', NOW)], [game('g1', 'week-a'), game('g2', 'week-b')]),
      { ...contest, coveredSlots: contest.coveredSlots.map((slot) => (slot.sportEventId === 'week-a' ? { ...slot, status: SeasonSlotStatus.CANCELLED } : slot)) },
    );

    expect(weeks.map((each) => [each.name, each.cancelled])).toEqual([['week-a', true], ['week-b', false]]);
  });

  it('reads no event again when the caller already holds the contest\'s only one', async () => {
    const world = deps([], [game('g1', 'week-a')]);
    const findContestEvents = jest.fn(async () => []);

    const weeks = await weeksOf(
      { ...world, reads: { ...world.reads, sportEvents: { findContestEvents } } },
      survivorContest(['week-a']),
      { sportEvent: week('week-a', NOW, { status: SportEventStatus.COMPLETED }) },
    );

    expect(weeks.map((each) => [each.name, each.games.length])).toEqual([['week-a', 1]]);
    expect(findContestEvents).not.toHaveBeenCalled();
  });

  it('reads the games of the weeks started and not settled alone, in one read, and none of a settled, cancelled or coming week (#4052)', async () => {
    const past = new Date(NOW.getTime() - 3_600_000);
    const all = ['settled', 'cancelled', 'open-1', 'open-2', 'ahead'];
    const contest = {
      ...survivorContest(all),
      coveredSlots: all.map((id) => buildCoveredSlot({
        seasonSlotId: `season-slot-${id}`, sportEventId: id,
        locksAt: id === 'ahead' ? new Date(NOW.getTime() + 3_600_000) : past,
        ...(id === 'cancelled' && { status: SeasonSlotStatus.CANCELLED }),
      })),
    };
    const world = deps(all.map((id) => week(id, past)), all.map((id) => game(`g-${id}`, id)), [], [], [{ sportEventId: 'settled', entries: [] }]);

    const weeks = await weeksOf(world, contest);

    expect(weeks.map((each) => [each.name, each.settled, each.games.map((match) => match.id)])).toEqual([
      ['settled', true, []], ['cancelled', false, []], ['open-1', false, ['g-open-1']], ['open-2', false, ['g-open-2']], ['ahead', false, []],
    ]);
    expect(world.shapeReads).toEqual([['season-slot-open-1', 'season-slot-open-2']]);
  });

  it('reads no games at all once every week has settled (#4052)', async () => {
    const world = deps([week('week-a', NOW, { status: SportEventStatus.COMPLETED })], [game('g1', 'week-a')], [], [], [{ sportEventId: 'week-a', entries: [] }]);

    await weeksOf(world, survivorContest(['week-a']));

    expect(world.shapeReads).toEqual([]);
  });

  it('does not start a week whose slot has no lock yet, and starts every week of a finished event', async () => {
    const noLock = { ...survivorContest(['playoffs']), coveredSlots: [buildCoveredSlot({ seasonSlotId: 'season-slot-playoffs', sportEventId: 'playoffs', locksAt: null })] };

    const [ahead] = await weeksOf(deps([week('playoffs', NOW, { status: SportEventStatus.IN_PROGRESS })], [game('r16', 'playoffs', 2)]), noLock);
    const [finished] = await weeksOf(deps([week('playoffs', NOW, { status: SportEventStatus.COMPLETED })], [game('r16', 'playoffs', 2)]), noLock);

    expect([ahead.started, finished.started]).toEqual([false, true]);
  });
});

/** A survivor entry's team pick of a week's game, standing unless voided, picked at NOW. */
function seasonPick(pick: Pick<ContestEntrySeasonPrediction, 'id' | 'contestEntryId' | 'sportEventRoundMatchId' | 'sportEventId' | 'sportEventParticipantId' | 'participantId'> & Partial<ContestEntrySeasonPrediction>): ContestEntrySeasonPrediction {
  return { seasonSlotId: `season-slot-${pick.sportEventId}`, fedSeasonSeatId: null, confidence: null, pickedAt: NOW, void: null, settled: null, createdAt: NOW, updatedAt: NOW, ...pick };
}

async function seasonOf(world: World, contest: ReturnType<typeof survivorContest>, lives = 1, savedSlotIds?: ReadonlySet<string>) {
  return loadSurvivorSeason(world.reads, contest, NOW, lives, world.readOpenGames, savedSlotIds);
}

describe('loadSurvivorSeason', () => {
  it('counts a settled week as it was saved, though its game was corrected since, and works out only the week still open (#4052)', async () => {
    const past = new Date('2026-09-13T17:00:00.000Z');
    const events = [week('week-1', past, { status: SportEventStatus.COMPLETED }), week('week-2', past, { status: SportEventStatus.COMPLETED })];
    // Week 1 settled with the home team winning; its game now says the away team won.
    const matches = [
      withHomeAway(game('g1', 'week-1'), { status: MatchStatus.COMPLETED, winnerSide: MatchSide.AWAY, homeScore: 3, awayScore: 30 }),
      withHomeAway(game('g2', 'week-2'), { status: MatchStatus.COMPLETED, winnerSide: MatchSide.AWAY, homeScore: 7, awayScore: 9 }),
    ];
    const picks = [
      seasonPick({ id: 'p1', contestEntryId: 'winner', sportEventRoundMatchId: 'g1', sportEventId: 'week-1', sportEventParticipantId: 'g1-home', participantId: 'home-1' }),
      seasonPick({ id: 'p2', contestEntryId: 'winner', sportEventRoundMatchId: 'g2', sportEventId: 'week-2', sportEventParticipantId: 'g2-home', participantId: 'home-2' }),
    ];
    const world = deps(events, matches, [entry('winner', 1, ['week-1', 'week-2'])], picks, [{
      sportEventId: 'week-1',
      entries: [{ contestEntryId: 'winner', outcome: SurvivorWeekOutcome.SURVIVED, cause: SurvivorWeekCause.PICK }],
    }]);

    const settled = await seasonOf(world, survivorContest(['week-1', 'week-2']), 2);

    expect(expectDefined(settled.entries[0]).run.weeks.map((each) => each.outcome)).toEqual([SurvivorWeekOutcome.SURVIVED, SurvivorWeekOutcome.LIFE_LOST]);
    expect(expectDefined(settled.entries[0]).run).toMatchObject({ livesLost: 1, livesLeft: 1, weeksSurvived: 1 });
    // A Re-settle of week 1 names no week as saved, so both are worked out again from their games.
    const again = await seasonOf(world, survivorContest(['week-1', 'week-2']), 2, new Set());
    expect(expectDefined(again.entries[0]).run).toMatchObject({ livesLost: 2, livesLeft: 0, eliminatedAt: 1 });
  });

  it('runs an entry with no picks through the season, and leaves out a pick on a game no week has', async () => {
    const started = week('week-1', new Date('2026-09-13T17:00:00.000Z'), { status: SportEventStatus.IN_PROGRESS });
    const stray = seasonPick({
      id: 'stray', contestEntryId: 'picker', sportEventRoundMatchId: 'not-a-week-game', sportEventId: 'week-1', seasonSlotId: 'season-slot-elsewhere',
      sportEventParticipantId: 'g1-home', participantId: 'p1',
    });

    const season = await seasonOf(
      deps([started], [game('g1', 'week-1')], [entry('idle', 1, ['week-1']), entry('picker', 2, ['week-1'])], [stray]),
      survivorContest(['week-1']),
    );

    expect(season.entries.map((standing) => [standing.entry.id, standing.picks.size, standing.displayPosition])).toEqual([
      ['idle', 0, 'T1'],
      ['picker', 0, 'T1'],
    ]);
  });

  it.each([
    ['before', ['voided', 'standing']],
    ['after', ['standing', 'voided']],
  ] as const)('keeps an entry\'s standing pick of a week, not its voided one, whether the voided pick is read %s it', async (_label, order) => {
    const started = week('week-1', new Date('2026-09-13T17:00:00.000Z'), { status: SportEventStatus.IN_PROGRESS });
    const picks: Record<'voided' | 'standing', ContestEntrySeasonPrediction> = {
      voided: seasonPick({
        id: 'voided', contestEntryId: 'picker', sportEventRoundMatchId: 'g1', sportEventId: 'week-1',
        sportEventParticipantId: 'g1-home', participantId: 'postponed-team',
        void: { at: NOW, reason: PredictionVoidReason.GAME_POSTPONED },
      }),
      standing: seasonPick({
        id: 'standing', contestEntryId: 'picker', sportEventRoundMatchId: 'g2', sportEventId: 'week-1',
        sportEventParticipantId: 'g2-home', participantId: 'played-team',
      }),
    };

    const season = await seasonOf(
      deps([started], [game('g1', 'week-1'), game('g2', 'week-1')], [entry('picker', 1, ['week-1'])], order.map((key) => picks[key])),
      survivorContest(['week-1']),
    );

    expect([...expectDefined(season.entries[0]).picks.values()].map((pick) => pick.participantId)).toEqual(['played-team']);
  });

  it('ranks an entry still standing ahead of one knocked out, whatever order they are read in, and leaves out an entry that submitted no week', async () => {
    const played = week('week-1', new Date('2026-09-13T17:00:00.000Z'), { status: SportEventStatus.COMPLETED });
    const final = withHomeAway(game('g1', 'week-1'), { status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 21, awayScore: 10 });
    const picks = [
      seasonPick({ id: 'p-loser', contestEntryId: 'loser', sportEventRoundMatchId: 'g1', sportEventId: 'week-1', sportEventParticipantId: 'g1-away', participantId: 'away-team' }),
      seasonPick({ id: 'p-winner', contestEntryId: 'winner', sportEventRoundMatchId: 'g1', sportEventId: 'week-1', sportEventParticipantId: 'g1-home', participantId: 'home-team' }),
    ];

    const season = await seasonOf(
      deps([played], [final], [entry('loser', 1, ['week-1']), entry('drafter', 1, []), entry('winner', 2, ['week-1'])], picks),
      survivorContest(['week-1']),
    );

    expect(season.entries.map((standing) => [standing.entry.id, standing.displayPosition])).toEqual([['winner', '1'], ['loser', '2']]);
  });
  it('lists entries that share a place by entry number, then by name, whatever order they are read in', async () => {
    const started = week('week-1', new Date('2026-09-13T17:00:00.000Z'), { status: SportEventStatus.IN_PROGRESS });

    const season = await seasonOf(
      deps([started], [game('g1', 'week-1')], [entry('zed', 1, ['week-1']), entry('amy', 2, ['week-1']), entry('abe', 1, ['week-1'])]),
      survivorContest(['week-1']),
    );

    expect(season.entries.map((standing) => [standing.entry.id, standing.displayPosition])).toEqual([['abe', 'T1'], ['zed', 'T1'], ['amy', 'T1']]);
  });
});

describe('an entry\'s survivor weeks', () => {
  it('leaves a voided pick\'s team unused, and a standing pick\'s team used', async () => {
    const weeks = await weeksOf(deps([week('week-1', NOW), week('week-2', NOW)], [game('g1', 'week-1'), game('g2', 'week-2')]), survivorContest(['week-1', 'week-2']));
    const pick = (id: string, weekId: string, voided: boolean): SurvivorSeasonPick => ({
      ...seasonPick({ id, contestEntryId: 'picker', sportEventRoundMatchId: `g-${weekId}`, sportEventId: weekId, sportEventParticipantId: `${weekId}-home`, participantId: `team-${weekId}` }),
      sportEventParticipantId: `${weekId}-home`,
      participantId: `team-${weekId}`,
      void: voided ? { at: NOW, reason: PredictionVoidReason.GAME_POSTPONED } : null,
    });
    const picks = new Map([[slotOfWeek('week-1'), pick('voided', 'week-1', true)], [slotOfWeek('week-2'), pick('standing', 'week-2', false)]]);

    expect(survivorWeeksOf(entry('picker', 1, ['week-1', 'week-2']), weeks, picks, new Map()).map((each) => [each.sportEventId, each.pickedParticipantId])).toEqual([
      ['week-1', null],
      ['week-2', 'team-week-2'],
    ]);
  });
});
