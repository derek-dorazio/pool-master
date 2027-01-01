import {
  loadContestScoringConfiguration,
  loadEventPicks,
  submittedLeaderboardEntries,
  loadLeaderboardField,
  loadScoringField,
  loadScoredMatches,
  pickedRowScores,
  scoreContestField,
  toParticipantScores,
} from '../../../packages/core-api/src/modules/contests/contest-leaderboard-reads';
import { RosterPickPool } from '@poolmaster/shared/db';
import type { ContestScoringSettings } from '@poolmaster/shared/domain';
import { ContestEntryStatus, GameSideStatus, ContestType, MatchFormat, PeriodUnit, ScoringFamily, SlotKind, Sport, SportEventParticipantStatus, SportEventStatus, TemplateCoverageMode, type ParticipantStandingStatus } from '@poolmaster/shared/domain';
import type { ContestEntryWithSquad, FieldRound, SportEventParticipantView } from '@poolmaster/shared/db';
import type { FieldScoringEvent, FieldScoringEventRead } from '../../../packages/core-api/src/modules/scoring-families/scoring-family-module';
import { buildCoveredSlot, buildSportEventParticipantView } from '../../factories';
import { golfRound, golfStanding } from '../../support/golf-rounds';
import { legacyMatch } from '../../support/match-sides';
import { sportPlay } from '../../support/sport-play';
import {
  fakeContestConfigurationRepo,
  fakeRosterPicks,
} from '../../support/repo-fakes';
import { typeDefinitionOf } from '../../support/contest-type-definitions';
import { ofKind } from '../../support/slot-kind-definitions';

/** A golf contest's scoring: the to-par total, 8 for an unplayed round. */
const GOLF_SCORING: ContestScoringSettings = { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } };

// What the live leaderboard and settlement both read: a missing configuration, a configuration
// with its optional counts unset, an entry with no picks, and a golfer with no standing yet.

/** A golf contest covering its tournament's one slot. */
const CONTEST = { id: 'contest-1', coveredSlotDefinitionIds: ['def-tournament'] };

describe('contest leaderboard reads', () => {
  it('reads no scoring configuration for a contest that has none', async () => {
    await expect(loadContestScoringConfiguration({
      configurations: fakeContestConfigurationRepo({ findForEditByContest: jest.fn().mockResolvedValue(null) }),
    }, CONTEST)).resolves.toBeNull();
  });

  it('reads the definitions of the contest\'s covered slots as the rounds it covers', async () => {
    const configuration = await loadContestScoringConfiguration({
      configurations: fakeContestConfigurationRepo({
        findForEditByContest: jest.fn().mockResolvedValue({ id: 'config-1', contestId: 'contest-1', tiebreaker: null, scoring: GOLF_SCORING }),
      }),
    }, { id: 'contest-1', coveredSlotDefinitionIds: ['def-round-of-64', 'def-final'] });

    expect(configuration?.coverage).toEqual({ slotDefinitionIds: ['def-round-of-64', 'def-final'] });
  });

  it('reads the configuration\'s own rules and scoring as the contest\'s', async () => {
    const rules = { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 } as const;
    const configuration = await loadContestScoringConfiguration({
      configurations: fakeContestConfigurationRepo({
        findForEditByContest: jest.fn().mockResolvedValue({ id: 'config-1', contestId: 'contest-1', rules, tiebreaker: null, scoring: GOLF_SCORING }),
      }),
    }, CONTEST);

    expect(configuration).toEqual({
      rules,
      coverage: { slotDefinitionIds: ['def-tournament'] },
      tiebreaker: null,
      scoring: GOLF_SCORING,
      rosterPickPool: RosterPickPool.EVENT_FIELD,
    });
  });

  it('says a whole-Season contest\'s roster picks are Season teams, which its settled pick results are saved beside (#3970)', async () => {
    const configuration = await loadContestScoringConfiguration({
      configurations: fakeContestConfigurationRepo({
        findForEditByContest: jest.fn().mockResolvedValue({ id: 'config-1', contestId: 'contest-1', coverageMode: TemplateCoverageMode.SEASON, tiebreaker: null, scoring: GOLF_SCORING }),
      }),
    }, CONTEST);

    expect(configuration?.rosterPickPool).toBe(RosterPickPool.SEASON_TEAMS);
  });

  it('lists only the entries that submitted the event\'s entry slot, each with its picks in that event, and gives an entry with no picks an empty list', async () => {
    const at = new Date('2026-05-29T12:00:00.000Z');
    const entry = (id: string, squadName: string, status: ContestEntryStatus): ContestEntryWithSquad => ({
      id, contestId: 'contest-1', squadId: `squad-${id}`, squadName, entryNumber: 1, name: id, createdAt: at, updatedAt: at,
      slots: [{ contestSeasonSlotId: 'contest-slot-1', status }],
    });
    const pickedAt = new Date('2026-05-30T12:00:00.000Z');
    const picks = await loadEventPicks({
      picks: fakeRosterPicks({
        findByEntriesAndEvents: jest.fn().mockResolvedValue([
          { id: 'pick-1', entryId: 'entry-1', sportEventId: 'event-1', sportEventParticipantId: 'sep-1', pickedAt },
          { id: 'pick-2', entryId: 'entry-1', sportEventId: 'event-2', sportEventParticipantId: 'sep-9', pickedAt },
        ]),
      }),
    }, ['entry-1', 'entry-2', 'entry-3'], ['event-1', 'event-2'], RosterPickPool.EVENT_FIELD);

    const rows = submittedLeaderboardEntries(
      [entry('entry-1', 'Squad One', ContestEntryStatus.SUBMITTED), entry('entry-2', 'Squad Two', ContestEntryStatus.SUBMITTED), entry('entry-3', 'Squad Three', ContestEntryStatus.DRAFT)],
      { sportEventId: 'event-1', entrySlotId: 'contest-slot-1' },
      picks.inField,
    );

    expect(rows.map((row) => [row.id, row.contestEntry.squadName, row.picks])).toEqual([
      ['entry-1', 'Squad One', [{ id: 'pick-1', sportEventParticipantId: 'sep-1', pickedAt }]],
      ['entry-2', 'Squad Two', []],
    ]);
  });

  it('keeps a Season team with no row in an event\'s field apart from the picks that score, by event and entry, and gives the entry no pick to score there', async () => {
    const pickedAt = new Date('2026-05-30T12:00:00.000Z');
    const outside = { id: 'pick-9', entryId: 'entry-1', sportEventId: 'event-2', sportEventParticipantId: null, pickedAt, seasonTeam: { sportLeagueSeasonTeamId: 'season-team-1', participantId: 'team-1', participantName: 'Erie' } };
    const picks = await loadEventPicks({
      picks: fakeRosterPicks({
        findByEntriesAndEvents: jest.fn().mockResolvedValue([{ id: 'pick-9', entryId: 'entry-1', sportEventId: 'event-1', sportEventParticipantId: 'sep-1', pickedAt }, outside]),
      }),
    }, ['entry-1'], ['event-1', 'event-2'], RosterPickPool.EVENT_FIELD);

    expect(picks.inField.get('event-1')?.get('entry-1')).toEqual([{ id: 'pick-9', sportEventParticipantId: 'sep-1', pickedAt }]);
    expect(picks.inField.get('event-2')?.get('entry-1')).toBeUndefined();
    expect(picks.outsideField.get('event-2')?.get('entry-1')).toEqual([outside]);
    expect(picks.outsideField.get('event-1')).toBeUndefined();
  });

  it('scores a golfer by their event to-par, and leaves a golfer with no standing unscored', () => {
    const asOf = new Date('2026-05-31T18:00:00.000Z');
    const scores = toParticipantScores([
      buildSportEventParticipantView({ entry: { id: 'sep-1' }, participant: { name: 'Ana Park' }, standing: golfStanding({ asOf, scoreToPar: 0 }) }),
      buildSportEventParticipantView({ entry: { id: 'sep-2' }, participant: { name: 'Ben Cole' } }),
    ], scoringEvent({ roundCount: 4 }), GOLF_SCORING, { slotDefinitionIds: ['def-tournament'] });

    expect(scores).toEqual([
      { sportEventParticipantId: 'sep-1', name: 'Ana Park', score: 0, asOf, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [] } },
      { sportEventParticipantId: 'sep-2', name: 'Ben Cole', score: null, asOf: null, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [] } },
    ]);
  });
});

// A Clutch Card (#2030) picks players and scores each one's stored Game scores summed: one read for
// the whole field, and a player no covered Game has scored yet stays unscored.
describe('composite total scoring', () => {
  const COMPOSITE: ContestScoringSettings = { scoringDefinition: 'COMPOSITE_TOTAL', settings: {} };
  const players = [
    buildSportEventParticipantView({ entry: { id: 'sep-qb', participantId: 'p-qb' }, participant: { name: 'Quinn Barr' } }),
    buildSportEventParticipantView({ entry: { id: 'sep-wr', participantId: 'p-wr' }, participant: { name: 'Wes Rowe' } }),
  ];

  it('scores each player their summed Game scores and stat line from one read, each stat with its unrounded points under its weight, and leaves a player with none unscored with an empty line', async () => {
    const asOf = new Date('2027-01-10T23:00:00.000Z');
    const findCompositeTotals = jest.fn().mockResolvedValue([{ participantId: 'p-qb', total: 31, gameCount: 1, asOf, stats: [{ weight: { stat: 'PASSING_TOUCHDOWNS', points: 6, perUnits: 1 }, value: 2 }, { weight: { stat: 'PASSING_YARDS', points: 1, perUnits: 10 }, value: 295 }] }]);

    const scores = await scoreContestField({ compositeTotals: { findCompositeTotals }, fieldGames: NO_CALLED_OFF_ROUNDS }, {
      contestId: 'contest-1', sportEventId: 'event-1', field: players, matches: [], event: scoringEvent({ roundCount: 1 }), scoring: COMPOSITE, coverage: { slotDefinitionIds: ['def-wild-card'] },
    });

    expect(findCompositeTotals).toHaveBeenCalledTimes(1);
    expect(findCompositeTotals).toHaveBeenCalledWith({ contestId: 'contest-1', sportEventId: 'event-1', participantIds: ['p-qb', 'p-wr'] });
    expect(scores).toEqual([
      { sportEventParticipantId: 'sep-qb', name: 'Quinn Barr', score: 31, asOf, detail: { scoringDefinition: 'COMPOSITE_TOTAL', gameCount: 1, stats: [{ stat: 'PASSING_TOUCHDOWNS', value: 2, points: 12 }, { stat: 'PASSING_YARDS', value: 295, points: 29.5 }] } },
      { sportEventParticipantId: 'sep-wr', name: 'Wes Rowe', score: null, asOf: null, detail: { scoringDefinition: 'COMPOSITE_TOTAL', gameCount: 0, stats: [] } },
    ]);
  });

  it('reads no stored player score for a contest scored by its sport\'s family', async () => {
    const findCompositeTotals = jest.fn();

    await scoreContestField({ compositeTotals: { findCompositeTotals }, fieldGames: NO_CALLED_OFF_ROUNDS }, {
      contestId: 'contest-1', sportEventId: 'event-1', field: field(), matches: [], event: scoringEvent({ roundCount: 4 }), scoring: GOLF_SCORING, coverage: { slotDefinitionIds: ['def-tournament'] },
    });

    expect(findCompositeTotals).not.toHaveBeenCalled();
  });

  it('reads a FIELD event\'s rounds and scores the ones the feed called off for nobody: a golfer who never teed off in round 3 scores rounds 1 and 2 alone (#3359)', async () => {
    const startedThird = golfer('sep-started', 'COMPLETE', [[1, 'COMPLETED', 70, -2], [2, 'COMPLETED', 71, -1], [3, 'IN_PROGRESS', 33, -1]]);
    const neverTeedOff = golfer('sep-waiting', 'COMPLETE', [[1, 'COMPLETED', 72, 0], [2, 'COMPLETED', 72, 0]]);
    const findFieldRounds = jest.fn().mockResolvedValue([1, 2, 3, 4].map((roundNumber) => ({ sportEventId: 'event-1', roundNumber, calledOff: roundNumber >= 3 })));
    const event = scoringEventRead({ status: SportEventStatus.COMPLETED });

    const [, waiting] = await scoreContestField({ compositeTotals: { findCompositeTotals: jest.fn() }, fieldGames: { findFieldRounds } }, {
      contestId: 'contest-1', sportEventId: 'event-1', field: field(startedThird, neverTeedOff), matches: [], event, scoring: GOLF_SCORING, coverage: { slotDefinitionIds: ['def-tournament'] },
    });

    expect(findFieldRounds).toHaveBeenCalledWith(['event-1']);
    expect(waiting).toMatchObject({ score: 0, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [] } });
  });

  it('reads no rounds for an event none of whose slots play FIELD (#3359, #3523)', async () => {
    const findFieldRounds = jest.fn();
    const golfEvent = scoringEventRead();
    const event = { ...golfEvent, slotDefinitions: golfEvent.slotDefinitions.map((definition) => ({ ...definition, matchFormat: MatchFormat.HEAD_TO_HEAD })) };

    await scoreContestField({ compositeTotals: { findCompositeTotals: jest.fn() }, fieldGames: { findFieldRounds } }, {
      contestId: 'contest-1', sportEventId: 'event-1', field: field(), matches: [], event, scoring: GOLF_SCORING, coverage: { slotDefinitionIds: ['def-tournament'] },
    });

    expect(findFieldRounds).not.toHaveBeenCalled();
  });

  const coveredSlots = [
    buildCoveredSlot({ sportEventId: 'event-1', seasonSlotId: 'wild-card-2027' }),
    buildCoveredSlot({ sportEventId: 'event-2', seasonSlotId: 'other-event-2027' }),
    buildCoveredSlot({ sportEventId: 'event-1', seasonSlotId: 'divisional-2027' }),
  ];

  it('shows a player-pick contest\'s board the event\'s player rows, valued in the set of its covered slots of that event in play order, and any other contest\'s board its field', async () => {
    const playerRow = buildSportEventParticipantView({ entry: { id: 'player-row' } });
    const fieldRow = buildSportEventParticipantView({ entry: { id: 'field-row' } });
    const leaderboardPlayers = jest.fn().mockResolvedValue([playerRow]);
    const deps = { eventField: { leaderboardPlayers, leaderboardField: async () => [fieldRow] } };

    await expect(loadLeaderboardField(deps, { typeDefinition: typeDefinitionOf(ContestType.CLUTCH_CARD), coveredSlots }, 'event-1')).resolves.toEqual([playerRow]);
    expect(leaderboardPlayers).toHaveBeenCalledWith('event-1', ['wild-card-2027', 'divisional-2027']);
    await expect(loadLeaderboardField(deps, { typeDefinition: typeDefinitionOf(ContestType.TIERED), coveredSlots }, 'event-1')).resolves.toEqual([fieldRow]);
  });

  it('scores a player-pick contest from the event\'s player rows and any other contest from its field, with no tier or price read', async () => {
    const playerRow = buildSportEventParticipantView({ entry: { id: 'player-row' } });
    const fieldRow = buildSportEventParticipantView({ entry: { id: 'field-row' } });
    const deps = { eventField: { scoringPlayers: async () => [playerRow], scoringField: async () => [fieldRow] } };

    await expect(loadScoringField(deps, { typeDefinition: typeDefinitionOf(ContestType.CLUTCH_CARD) }, 'event-1')).resolves.toEqual([playerRow]);
    await expect(loadScoringField(deps, { typeDefinition: typeDefinitionOf(ContestType.TIERED) }, 'event-1')).resolves.toEqual([fieldRow]);
  });
});

// #478: every round a golfer does not play scores a fixed 80 strokes in contest scoring, as
// 80 minus that round's par against par.
// Team scores come from an event's games; nothing else a contest scores does (#3985).
describe('how one entry\'s settled picks scored (#4096)', () => {
  const leader = golfer('sep-leader', 'COMPLETE', [[1, 'COMPLETED', 70, -2], [2, 'COMPLETED', 70, -2], [3, 'COMPLETED', 70, -2]]);
  const cut = golfer('sep-cut', 'ELIMINATED', [[1, 'COMPLETED', 72, 0], [2, 'MISSED_CUT', 74, 2]]);
  /** The row as a read by id answers it. */
  const picked = (row: SportEventParticipantView) => ({ ...row, entry: { ...row.entry, seedNumber: undefined } });
  const of = (row: SportEventParticipantView, scoring: ContestScoringSettings) => ({
    contestId: 'contest-1', sportEventId: 'event-1', rows: [picked(row)], teams: [], matches: [], event: scoringEventRead({ status: SportEventStatus.COMPLETED }), scoring, coverage: { slotDefinitionIds: ['def-tournament'] },
  });
  const findFieldRounds = async () => [1, 2, 3, 4].map((roundNumber) => ({ sportEventId: 'event-1', roundNumber, calledOff: roundNumber === 4 }));

  it('explains a cut golfer by the rounds the field went on to play, read as one number, as the whole field\'s scoring does, and works out no score', async () => {
    const deps = { compositeTotals: { findCompositeTotals: jest.fn() }, fieldGames: { findFieldRounds }, eventField: { highestStartedRound: async () => 3 } };
    const [, wholeField] = await scoreContestField(deps, { ...of(cut, GOLF_SCORING), field: field(leader, cut) });

    const [alone] = await pickedRowScores(deps, of(cut, GOLF_SCORING));

    expect(alone).toEqual({ ...wholeField, score: null });
    expect(alone.detail).toEqual({ scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [3] });
  });

  it('explains a golfer in a contest that charges for no unplayed round with none', async () => {
    const deps = { compositeTotals: { findCompositeTotals: jest.fn() }, fieldGames: { findFieldRounds }, eventField: { highestStartedRound: async () => 3 } };
    const [alone] = await pickedRowScores(deps, of(cut, { scoringDefinition: 'KNOCKOUT_ROUND_POINTS', settings: { pointsPerWin: 1, roundMultiplier: 1, upsetBonusPerSeed: 0 } }));
    expect(alone.detail).toEqual({ scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [] });
  });

  it('explains a player summed over their Games by their stat line, with no score, and reads nothing for an entry with no picks', async () => {
    const findCompositeTotals = jest.fn().mockResolvedValue([{ participantId: cut.participant.id, total: 31, gameCount: 1, asOf: null, stats: [] }]);
    const deps = { compositeTotals: { findCompositeTotals }, fieldGames: { findFieldRounds: jest.fn() }, eventField: { highestStartedRound: jest.fn() } };
    const composite = of(cut, { scoringDefinition: 'COMPOSITE_TOTAL', settings: {} });

    expect(await pickedRowScores(deps, composite)).toMatchObject([{ sportEventParticipantId: 'sep-cut', score: null, detail: { scoringDefinition: 'COMPOSITE_TOTAL', gameCount: 1, stats: [] } }]);
    expect(await pickedRowScores(deps, { ...composite, rows: [] })).toEqual([]);
    expect(findCompositeTotals).toHaveBeenCalledTimes(1);
    expect(deps.eventField.highestStartedRound).not.toHaveBeenCalled();
  });
});

describe('the games a contest\'s scoring reads', () => {
  const eventOf = (sport: Sport) => ({ id: 'event-1', ...scoringEventRead(), sport, ...sportPlay(sport) });
  const teamGames = [legacyMatch({ id: 'match-1', sportEventId: 'event-1', roundNumber: 1, matchNumber: 1 })];
  const readsOf = () => ({ eventGames: { eventShapes: jest.fn().mockResolvedValue(teamGames) } });

  it('are the event\'s matchups, read once and with no score, for a contest scoring teams by the games they win', async () => {
    const deps = readsOf();

    await expect(loadScoredMatches(deps, eventOf(Sport.BASKETBALL), { scoringDefinition: 'KNOCKOUT_ROUND_POINTS' })).resolves.toBe(teamGames);
    expect(deps.eventGames.eventShapes.mock.calls).toEqual([[['event-1']]]);
  });

  it.each([
    ['golf, scored on the golfers\' rounds', Sport.GOLF, 'STROKES_TO_PAR_TOTAL'],
    ['a race, scored on where each driver finished', Sport.AUTO_RACING, 'FINISH_POSITION_POINTS'],
    ['a Clutch Card, summing its players\' stored Game scores', Sport.FOOTBALL, 'COMPOSITE_TOTAL'],
  ] as const)('are none for %s', async (_name, sport, scoringDefinition) => {
    const deps = readsOf();

    await expect(loadScoredMatches(deps, eventOf(sport), { scoringDefinition })).resolves.toEqual([]);
    expect(deps.eventGames.eventShapes).not.toHaveBeenCalled();
  });
});

describe('contest scoring of unplayed rounds', () => {
  // Made the cut and finished all four rounds at par 72, so each round's par is derivable.
  const leader = golfer('sep-leader', 'COMPLETE', [
    [1, 'COMPLETED', 70, -2],
    [2, 'COMPLETED', 70, -2],
    [3, 'COMPLETED', 70, -2],
    [4, 'COMPLETED', 70, -2],
  ]);

  it('scores a golfer cut after round 2 on par-72 rounds as their two rounds plus +8 for each of rounds 3 and 4', () => {
    const cut = golfer('sep-cut', 'ELIMINATED', [
      [1, 'COMPLETED', 72, 0],
      [2, 'MISSED_CUT', 74, 2],
    ]);

    const [, score] = toParticipantScores(field(leader, cut), scoringEvent({ roundCount: 4 }), GOLF_SCORING, { slotDefinitionIds: ['def-tournament'] });

    expect(score).toMatchObject({ sportEventParticipantId: 'sep-cut', score: 18, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [3, 4] } });
  });

  it('keeps round 1 of a golfer who withdrew during round 2 and scores +8 for each of rounds 2, 3 and 4', () => {
    const withdrawn = golfer('sep-wd', 'WITHDRAWN', [
      [1, 'COMPLETED', 71, -1],
      [2, 'DNF', 40, 3],
    ]);

    const [, score] = toParticipantScores(field(leader, withdrawn), scoringEvent({ roundCount: 4 }), GOLF_SCORING, { slotDefinitionIds: ['def-tournament'] });

    expect(score).toMatchObject({ score: 23, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [2, 3, 4] } });
  });

  it('scores a golfer who withdrew before the event +8 for every scheduled round', () => {
    const removed = golfer('sep-removed', null, [], { status: SportEventParticipantStatus.WITHDRAWN });

    const [, score] = toParticipantScores(field(leader, removed), scoringEvent({ roundCount: 4 }), GOLF_SCORING, { slotDefinitionIds: ['def-tournament'] });

    expect(score).toMatchObject({ score: 32, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [1, 2, 3, 4] } });
  });

  it('scores a golfer who withdrew before anyone teed off +8 for every scheduled round, needing no round\'s par', () => {
    const removed = golfer('sep-removed', null, [], { status: SportEventParticipantStatus.WITHDRAWN });

    const [score] = toParticipantScores(field(removed), scoringEvent({ roundCount: 4 }), GOLF_SCORING, { slotDefinitionIds: ['def-tournament'] });

    expect(score).toMatchObject({ score: 32, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [1, 2, 3, 4] } });
  });

  it('scores each unplayed round the contest\'s own unplayed-round score, not 80 strokes against the course\'s par', () => {
    // A par-71 course: 80 strokes would be +9 a round. The contest scores +10, its own setting.
    const parSeventyOne = golfer('sep-leader', 'COMPLETE', [[1, 'COMPLETED', 70, -1], [2, 'COMPLETED', 70, -1]]);
    const cut = golfer('sep-cut', 'ELIMINATED', [[1, 'COMPLETED', 72, 1], [2, 'COMPLETED', 74, 3]]);
    const scoring: ContestScoringSettings = { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 10 } };

    const [, score] = toParticipantScores(field(parSeventyOne, cut), scoringEvent({ roundCount: 4 }), scoring, { slotDefinitionIds: ['def-tournament'] });

    expect(score).toMatchObject({ score: 24, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [3, 4] } });
  });

  it('scores a golfer removed from the field after round 1 for that round plus +8 for each round after it', () => {
    const removed = golfer('sep-removed', 'COMPLETE', [[1, 'COMPLETED', 75, 3]], { status: SportEventParticipantStatus.WITHDRAWN });

    const [, score] = toParticipantScores(field(leader, removed), scoringEvent({ roundCount: 4 }), GOLF_SCORING, { slotDefinitionIds: ['def-tournament'] });

    expect(score).toMatchObject({ score: 27, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [2, 3, 4] } });
  });

  it('scores a cut golfer +8 for a round nobody has finished yet, as for every other round they will not play', () => {
    const midRound3 = golfer('sep-leader', 'IN_PROGRESS', [
      [1, 'COMPLETED', 70, -2],
      [2, 'COMPLETED', 70, -2],
      [3, 'COMPLETED', 70, -2],
      [4, 'IN_PROGRESS', 33, -1],
    ]);
    const cut = golfer('sep-cut', 'ELIMINATED', [
      [1, 'COMPLETED', 72, 0],
      [2, 'MISSED_CUT', 74, 2],
    ]);

    const [, score] = toParticipantScores(field(midRound3, cut), scoringEvent({ roundCount: 4 }), GOLF_SCORING, { slotDefinitionIds: ['def-tournament'] });

    expect(score).toMatchObject({ score: 18, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [3, 4] } });
  });

  it('never scores a round past the event\'s scheduled rounds', () => {
    const withdrawn = golfer('sep-wd', 'WITHDRAWN', [[1, 'DNF', 30, 1]]);

    const [, score] = toParticipantScores(field(leader, withdrawn), scoringEvent({ roundCount: 2 }), GOLF_SCORING, { slotDefinitionIds: ['def-tournament'] });

    expect(score).toMatchObject({ score: 16, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [1, 2] } });
  });

  it('leaves a golfer with no score unscored while the field is still on the round, then scores +8 once the field moves past it', () => {
    const roundOneLeader = golfer('sep-leader', 'COMPLETE', [[1, 'COMPLETED', 70, -2]]);
    const noScore = golfer('sep-none', null, []);

    expect(toParticipantScores(field(roundOneLeader, noScore), scoringEvent({ roundCount: 4 }), GOLF_SCORING, { slotDefinitionIds: ['def-tournament'] })[1])
      .toMatchObject({ score: null, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [] } });

    const roundTwoStarted = golfer('sep-leader', 'IN_PROGRESS', [
      [1, 'COMPLETED', 70, -2],
      [2, 'IN_PROGRESS', 20, -1],
    ]);
    expect(toParticipantScores(field(roundTwoStarted, noScore), scoringEvent({ roundCount: 4 }), GOLF_SCORING, { slotDefinitionIds: ['def-tournament'] })[1])
      .toMatchObject({ score: 8, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [1] } });
  });

  it('scores a golfer with no score +8 for every round once the event is complete', () => {
    const noScore = golfer('sep-none', null, []);

    const [, score] = toParticipantScores(field(leader, noScore), scoringEvent({ roundCount: 4, status: SportEventStatus.COMPLETED }), GOLF_SCORING, { slotDefinitionIds: ['def-tournament'] });

    expect(score).toMatchObject({ score: 32, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [1, 2, 3, 4] } });
  });

  it('scores a golfer still in the field with rounds 3 and 4 missing +8 for each once the event is complete', () => {
    const neverFlagged = golfer('sep-stale', 'COMPLETE', [
      [1, 'COMPLETED', 72, 0],
      [2, 'COMPLETED', 72, 0],
    ]);

    const [, score] = toParticipantScores(field(leader, neverFlagged), scoringEvent({ roundCount: 4, status: SportEventStatus.COMPLETED }), GOLF_SCORING, { slotDefinitionIds: ['def-tournament'] });

    expect(score).toMatchObject({ score: 16, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [3, 4] } });
  });

  it('scores no round of a completed tournament the field never reached: called off after round 2, a golfer who played both scores just those, and a golfer who missed round 2 +8 for it alone (#2384)', () => {
    const playedBoth = golfer('sep-both', 'COMPLETE', [[1, 'COMPLETED', 70, -2], [2, 'COMPLETED', 71, -1]]);
    const missedSecond = golfer('sep-missed', 'COMPLETE', [[1, 'COMPLETED', 72, 0]]);

    const [both, missed] = toParticipantScores(field(playedBoth, missedSecond), scoringEvent({ roundCount: 4, status: SportEventStatus.COMPLETED }), GOLF_SCORING, { slotDefinitionIds: ['def-tournament'] });

    expect(both).toMatchObject({ score: -3, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [] } });
    expect(missed).toMatchObject({ score: 8, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [2] } });
  });

  it('charges no golfer for a round the feed called off part way through: a golfer who never teed off in round 3 scores rounds 1 and 2 alone (#3359)', () => {
    const startedThird = golfer('sep-started', 'COMPLETE', [[1, 'COMPLETED', 70, -2], [2, 'COMPLETED', 71, -1], [3, 'IN_PROGRESS', 33, -1]]);
    const neverTeedOff = golfer('sep-waiting', 'COMPLETE', [[1, 'COMPLETED', 72, 0], [2, 'COMPLETED', 72, 0]]);

    const [, waiting] = toParticipantScores(field(startedThird, neverTeedOff), scoringEvent({ roundCount: 4, status: SportEventStatus.COMPLETED, cancelledRoundNumbers: [3, 4] }), GOLF_SCORING, { slotDefinitionIds: ['def-tournament'] });

    expect(waiting).toMatchObject({ score: 0, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [] } });
  });

  it('drops the strokes a golfer had in a round the feed called off part way through, so their score is the rounds they finished (#3359)', () => {
    const startedThird = golfer('sep-started', 'COMPLETE', [[1, 'COMPLETED', 70, -2], [2, 'COMPLETED', 71, -1], [3, 'IN_PROGRESS', 33, -1]]);

    const [started] = toParticipantScores(field(startedThird), scoringEvent({ roundCount: 4, status: SportEventStatus.COMPLETED, cancelledRoundNumbers: [3, 4] }), GOLF_SCORING, { slotDefinitionIds: ['def-tournament'] });

    expect(started).toMatchObject({ score: -3, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [] } });
  });

  it('charges a cut golfer nothing for the rounds the feed called off while the event is still being closed out (#3359)', () => {
    const cut = golfer('sep-cut', 'ELIMINATED', [[1, 'COMPLETED', 72, 0], [2, 'MISSED_CUT', 74, 2]]);

    const [score] = toParticipantScores(field(cut), scoringEvent({ roundCount: 4, cancelledRoundNumbers: [3, 4] }), GOLF_SCORING, { slotDefinitionIds: ['def-tournament'] });

    expect(score).toMatchObject({ score: 2, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [] } });
  });

  it('counts a called-off round again once the feed takes the call back and scores it: only the rounds still called off drop out (#3359)', () => {
    const playedThird = golfer('sep-back', 'COMPLETE', [[1, 'COMPLETED', 70, -2], [2, 'COMPLETED', 71, -1], [3, 'COMPLETED', 70, -2]]);
    const scored = (cancelledRoundNumbers: number[]) => toParticipantScores(field(playedThird), scoringEvent({ roundCount: 4, status: SportEventStatus.COMPLETED, cancelledRoundNumbers }), GOLF_SCORING, { slotDefinitionIds: ['def-tournament'] })[0];

    expect(scored([3, 4])).toMatchObject({ score: -3, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [] } });
    expect(scored([4])).toMatchObject({ score: -5, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [] } });
  });

  it('keeps scoring no round of a completed tournament that the feed neither scored nor called off: round 4 counts for nobody (#3359)', () => {
    const playedThree = golfer('sep-three', 'COMPLETE', [[1, 'COMPLETED', 70, -2], [2, 'COMPLETED', 70, -2], [3, 'COMPLETED', 70, -2]]);
    const missedThird = golfer('sep-two', 'COMPLETE', [[1, 'COMPLETED', 72, 0], [2, 'COMPLETED', 72, 0]]);

    const [three, two] = toParticipantScores(field(playedThree, missedThird), scoringEvent({ roundCount: 4, status: SportEventStatus.COMPLETED }), GOLF_SCORING, { slotDefinitionIds: ['def-tournament'] });

    expect(three).toMatchObject({ score: -6, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [] } });
    expect(two).toMatchObject({ score: 8, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [3] } });
  });

  it('counts a last round with every hole its slot gives a round scored as played when the event completes before its status flips', () => {
    const lastGroup = golfer('sep-last', 'IN_PROGRESS', [
      [1, 'COMPLETED', 70, -2],
      [2, 'COMPLETED', 70, -2],
      [3, 'COMPLETED', 70, -2],
      [4, 'IN_PROGRESS', 71, -1],
    ]);
    const lastRound = lastGroup.fieldResults.find((round) => round.roundNumber === 4);
    if (lastRound) lastRound.result = { ...lastRound.result, periodsCompleted: 18 };

    const [, score] = toParticipantScores(field(leader, lastGroup), scoringEvent({ roundCount: 4, status: SportEventStatus.COMPLETED }), GOLF_SCORING, { slotDefinitionIds: ['def-tournament'] });

    expect(score).toMatchObject({ score: -7, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [] } });
  });

  it('keeps a golfer still playing at their live to-par, even with a round in progress after the field has moved on', () => {
    const suspended = golfer('sep-live', 'IN_PROGRESS', [
      [1, 'COMPLETED', 70, -2],
      [2, 'IN_PROGRESS', 30, 1],
    ]);

    const [, score] = toParticipantScores(field(leader, suspended), scoringEvent({ roundCount: 4 }), GOLF_SCORING, { slotDefinitionIds: ['def-tournament'] });

    expect(score).toMatchObject({ score: -1, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [] } });
  });

  it('leaves golfers unscored under scoring that is not golf\'s, rather than score them under rules they lack', () => {
    const raceScoring: ContestScoringSettings = { scoringDefinition: 'FINISH_POSITION_POINTS', settings: { places: [{ place: 1, points: 1 }], didNotFinishPoints: 0 } };
    const cut = golfer('sep-cut', 'ELIMINATED', [[1, 'COMPLETED', 72, 0]]);

    expect(toParticipantScores(field(cut), scoringEvent({ roundCount: 4 }), raceScoring, { slotDefinitionIds: ['def-tournament'] })[0])
      .toMatchObject({ score: null, detail: { scoringFamily: 'STROKE_PLAY', unplayedRoundNumbers: [] } });
  });
});

type RoundTuple = [roundNumber: number, status: string, strokes: number, scoreToPar: number];

function golfer(
  id: string,
  standingStatus: string | null,
  rounds: RoundTuple[],
  entry: { status?: SportEventParticipantStatus } = {},
): SportEventParticipantView {
  const eventScoreToPar = rounds.reduce((sum, [, , , scoreToPar]) => sum + scoreToPar, 0);
  return buildSportEventParticipantView({
    entry: { id, status: entry.status ?? SportEventParticipantStatus.ACTIVE },
    participant: { name: id },
    standing: standingStatus === null
      ? null
      : golfStanding({ asOf: null, status: standingStatus as ParticipantStandingStatus, scoreToPar: eventScoreToPar }),
    // Each round is the golfer's side in that round's FIELD Game (#2008).
    fieldResults: rounds.map(([roundNumber, status, strokes, scoreToPar]) => golfRound({
      roundNumber,
      strokes,
      scoreToPar,
      thru: status === 'IN_PROGRESS' ? 9 : 18,
      status: sideStatusOfRound(status),
    })),
  });
}

/** The side status the stroke-play writer stores for each feed round status. */
function sideStatusOfRound(status: string): GameSideStatus | null {
  if (status === 'IN_PROGRESS') return null;
  if (status === 'DNF') return GameSideStatus.DID_NOT_FINISH;
  if (status === 'DSQ') return GameSideStatus.DISQUALIFIED;
  return GameSideStatus.FINISHED;
}

function field(...golfers: SportEventParticipantView[]): SportEventParticipantView[] {
  return golfers;
}

/** A world whose events have no round the feed called off. */
const NO_CALLED_OFF_ROUNDS = { findFieldRounds: async (): Promise<FieldRound[]> => [] };

/** The event as scoring reads it, before its rounds are read for it. */
function scoringEventRead(event: { status?: SportEventStatus } = {}): FieldScoringEventRead {
  // A tournament's rounds are played in its one slot, of 18 holes a round.
  const slotDefinitions = [{ id: 'slot-masters', ...ofKind(SlotKind.TOURNAMENT), canEndTied: false, periods: { unit: PeriodUnit.HOLE, count: 18 }, matchFormat: MatchFormat.FIELD }];
  return { sport: Sport.GOLF, scoringFamily: ScoringFamily.STROKE_PLAY, status: SportEventStatus.IN_PROGRESS, slotDefinitions, ...event };
}

/** The event as scoring scores it: its Round rows numbered 1 to `roundCount`, the `cancelledRoundNumbers` called off. */
function scoringEvent({ roundCount, cancelledRoundNumbers = [], ...event }: { roundCount: number; status?: SportEventStatus; cancelledRoundNumbers?: number[] }): FieldScoringEvent {
  const rounds = Array.from({ length: roundCount }, (_, index) => ({ roundNumber: index + 1, calledOff: cancelledRoundNumbers.includes(index + 1) }));
  return { ...scoringEventRead(event), rounds, matches: [] };
}
