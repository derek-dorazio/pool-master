import { golfStanding } from '../../support/golf-rounds';
import { expectDefined } from '../../support/expect-defined';
import { legacyMatch, MatchSide } from '../../support/match-sides';
import { sportPlay } from '../../support/sport-play';
import {
  MatchEnding,
  MatchStatus,
  SportEventParticipantStatus,
  ScoringFamily,
  SlotKind,
  Sport,
  SportEventStatus,
  type KnockoutStanding,
  type ContestRoundCoverage,
  type ContestScoringSettings,
  type SportEventRoundMatchResults,
  type SportEventRoundSlot,
} from '@poolmaster/shared/domain';
import { scoreDetailOf } from '../../support/score-detail';
import { scoringFamilyForEvent } from '../../../packages/core-api/src/modules/scoring-families';
import { byeEntries, knockoutStandingWithNoFieldRow, knockoutSeeds, upsetBonusFor } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/score-team';
import { bracketStandings, gameStandings } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/match-result-service';
import { formsNoBracket } from '../../../packages/core-api/src/modules/events/bracket-problems';
import type { FieldScoringEvent } from '../../../packages/core-api/src/modules/scoring-families/scoring-family-module';
import type { SportEventParticipantView } from '@poolmaster/shared/db';
import { InMemorySportEvents } from '../../support/in-memory-sport-events';
import { bracketRoundSlots, roundSlot, weekRoundSlot } from '../../support/round-slots';
import { ofKind, slotKindDefinitions } from '../../support/slot-kind-definitions';

// Knockout round points (#699): what each team scores from the bracket's results under a
// contest's points per win, round multiplier and upset bonus per seed, and when a team is left unscored.

const family = scoringFamilyForEvent({ scoringFamily: ScoringFamily.HEAD_TO_HEAD });
const TOURNAMENT: FieldScoringEvent = { sport: Sport.BASKETBALL, ...sportPlay(Sport.BASKETBALL), rounds: [{ roundNumber: 1, calledOff: false }, { roundNumber: 2, calledOff: false }], status: SportEventStatus.IN_PROGRESS, slotDefinitions: [], matches: [] };
/** One point for a first-round win, multiplied by `roundMultiplier` each round after, with `upsetBonusPerSeed` per seed of difference. */
function knockout(roundMultiplier = 2, upsetBonusPerSeed = 0): ContestScoringSettings {
  return { scoringDefinition: 'KNOCKOUT_ROUND_POINTS', settings: { pointsPerWin: 1, roundMultiplier, upsetBonusPerSeed } };
}

interface TeamInput {
  name: string;
  seed?: number;
  /** Withdrew after the draw (#704), its place taken by a replacement. */
  withdrawn?: boolean;
}

interface MatchInput {
  matchNumber: number;
  round: number;
  home: string | null;
  away: string | null;
  winner?: MatchSide;
  /** The match number and side its winner advances to. */
  advancesTo?: number;
  /** The round's slot, when not the bracket's own round of that number (a group matchday). */
  slot?: SportEventRoundSlot;
  /** The match's status where its winner does not say it: a level matchday, one under way, a cancelled one. */
  status?: MatchStatus;
}

/** An event as team scoring reads it: its field rows, and its matches with their results, each once. */
interface BracketField {
  rows: SportEventParticipantView[];
  matches: SportEventRoundMatchResults[];
}

/** The event's field of teams and its bracket's matches. */
function bracketField(teams: TeamInput[], matchInputs: MatchInput[]): BracketField {
  const store = new InMemorySportEvents();
  const sport = store.addSport(Sport.BASKETBALL);
  const event = store.addEvent({ sport: Sport.BASKETBALL });
  const rows = teams.map(({ name, seed, withdrawn = false }) => {
    const participant = store.addParticipant(sport.id, name, { participantType: 'TEAM' });
    const entry = store.addToField(event.id, participant.id, {
      ...(seed === undefined ? {} : { seedNumber: seed }),
      ...(withdrawn ? { status: SportEventParticipantStatus.WITHDRAWN } : {}),
    });
    return { name, entry, participant };
  });
  const idOf = (name: string | null) => (name === null ? null : rows.find((row) => row.name === name)?.entry.id ?? null);
  const matches: SportEventRoundMatchResults[] = matchInputs.map((input) => (legacyMatch({
    id: `match-${input.matchNumber}`,
    sportEventId: event.id,
    roundNumber: input.round,
    slot: input.slot ?? bracketRoundSlots(Math.max(2, ...matchInputs.map((each) => each.round)))[input.round - 1],
    matchNumber: input.matchNumber,
    homeSportEventParticipantId: idOf(input.home),
    awaySportEventParticipantId: idOf(input.away),
    isNeutralSite: true,
    scheduledDate: null,
    status: input.status ?? (input.winner === undefined ? MatchStatus.SCHEDULED : MatchStatus.COMPLETED),
    winnerSide: input.winner ?? null,
    homeScore: null,
    awayScore: null,
    homeShootoutScore: null,
    awayShootoutScore: null, ending: MatchEnding.PLAYED,
    advancesToMatchId: input.advancesTo === undefined ? null : `match-${input.advancesTo}`,
    advancesToSide: input.advancesTo === undefined ? null : MatchSide.HOME,
    seedGroupId: null,
    seedGroupCode: null,
    seedGroupName: null,
    homeSpread: null,
    completedAt: null,
    periodScores: [],
    createdAt: new Date('2027-03-18T16:00:00.000Z'),
    updatedAt: new Date('2027-03-18T16:00:00.000Z'),
  })));
  const fieldRows = rows.map(({ entry, participant }) => ({
    entry,
    participant,
    valuation: null,
    standing: null,
    fieldResults: [],
    affiliatedWithSportLeague: true, holdsSeat: null,
  }));
  return { rows: fieldRows, matches };
}

/**
 * The field scored as the event's results stand. Every case here also holds one team at a time to
 * the same record (#4096): an entry's settled picks are explained without the rest of the field.
 */
function scoreField(field: BracketField, scoring: ContestScoringSettings, coverage: ContestRoundCoverage) {
  const event = { ...TOURNAMENT, matches: field.matches };
  const scores = family.scoreField(field.rows, event, scoring, coverage);
  const wholeField = { highestStartedRound: 0, seedById: knockoutSeeds(field.rows.map((row) => row.entry)) };
  expect(field.rows.flatMap((row) => family.detailOfRows([row], wholeField, event, scoring, coverage))).toEqual(scores.map((score) => score.detail));
  return scores;
}

/** The same field with other matches in the event. */
function withMatches(field: BracketField, change: (matches: SportEventRoundMatchResults[]) => SportEventRoundMatchResults[]): BracketField {
  return { ...field, matches: change(field.matches) };
}

/** The same matches with each field row changed. */
function withRows(field: BracketField, change: (row: SportEventParticipantView) => SportEventParticipantView): BracketField {
  return { ...field, rows: field.rows.map(change) };
}

/** A contest covering every round of the field's bracket: every slot definition its games play. */
function everyRound(field: BracketField): ContestRoundCoverage {
  return { slotDefinitionIds: [...new Set(field.matches.map((match) => match.slot.slotDefinitionId))] };
}

function scores(field: BracketField, scoring: ContestScoringSettings, coverage: ContestRoundCoverage = everyRound(field)): Record<string, number | null> {
  return Object.fromEntries(scoreField(field, scoring, coverage).map((row) => [row.name, row.score]));
}

/** Where each team stands in the event, by name, in a contest covering every round. */
function standingsOf(field: BracketField): Record<string, KnockoutStanding> {
  return Object.fromEntries(scoreField(field, knockout(), everyRound(field)).map((row) => (
    [row.name, scoreDetailOf(ScoringFamily.HEAD_TO_HEAD, row.detail).standing]
  )));
}

/** A contest covering only the given rounds of the field's bracket: the slot definitions its template would list. */
function coveringRounds(field: BracketField, rounds: number[]): ContestRoundCoverage {
  const matches = field.matches.filter((match) => rounds.includes(match.roundNumber));
  return { slotDefinitionIds: [...new Set(matches.map((match) => match.slot.slotDefinitionId))] };
}

const SEEDED = [
  { name: 'Duke', seed: 1 },
  { name: 'Vermont', seed: 4 },
  { name: 'Houston', seed: 2 },
  { name: 'Texas', seed: 3 },
];

describe('knockout round points — a slate of one-off games (#2225)', () => {
  it('scores a one-round slate\'s win 1 and its loss 0 at 1 point per win, each game its own final, and leaves a game still to play at 0', () => {
    const field = bracketField([{ name: 'Hoosiers' }, { name: 'Ducks' }, { name: 'Bulldogs' }, { name: 'Buckeyes' }, { name: 'Utes' }, { name: 'Tigers' }], [
      { matchNumber: 1, round: 1, home: 'Ducks', away: 'Hoosiers', winner: MatchSide.AWAY },
      { matchNumber: 2, round: 1, home: 'Buckeyes', away: 'Bulldogs', winner: MatchSide.HOME },
      { matchNumber: 3, round: 1, home: 'Tigers', away: 'Utes' },
    ]);

    expect(scores(field, knockout())).toEqual({ Hoosiers: 1, Ducks: 0, Bulldogs: 0, Buckeyes: 1, Utes: 0, Tigers: 0 });
  });
});

describe('knockout round points — points per round', () => {
  it('scores each win its round\'s value, summed over the rounds a team won', () => {
    const field = bracketField(SEEDED, [
      { matchNumber: 1, round: 1, home: 'Duke', away: 'Vermont', winner: MatchSide.HOME, advancesTo: 3 },
      { matchNumber: 2, round: 1, home: 'Houston', away: 'Texas', winner: MatchSide.HOME, advancesTo: 3 },
      { matchNumber: 3, round: 2, home: 'Duke', away: 'Houston', winner: MatchSide.HOME },
    ]);

    expect(scores(field, knockout())).toEqual({ Duke: 3, Vermont: 0, Houston: 1, Texas: 0 });
  });

  it('leaves every team unscored until the bracket has a result, since nobody has won or lost yet', () => {
    const field = bracketField(SEEDED, [
      { matchNumber: 1, round: 1, home: 'Duke', away: 'Vermont', advancesTo: 3 },
      { matchNumber: 2, round: 1, home: 'Houston', away: 'Texas', advancesTo: 3 },
      { matchNumber: 3, round: 2, home: null, away: null },
    ]);

    expect(scores(field, knockout())).toEqual({ Duke: null, Vermont: null, Houston: null, Texas: null });
  });

  it('scores a team whose match is still to be played 0 once another match has a result', () => {
    const field = bracketField(SEEDED, [
      { matchNumber: 1, round: 1, home: 'Duke', away: 'Vermont', winner: MatchSide.AWAY, advancesTo: 3 },
      { matchNumber: 2, round: 1, home: 'Houston', away: 'Texas', advancesTo: 3 },
    ]);

    expect(scores(field, knockout())).toEqual({ Duke: 0, Vermont: 1, Houston: 0, Texas: 0 });
  });

  it('scores a win in every round the contest covers, and a team placed straight into round 2 round 1\'s points for its bye', () => {
    const field = bracketField(SEEDED, [
      { matchNumber: 1, round: 1, home: 'Duke', away: 'Vermont', winner: MatchSide.HOME, advancesTo: 3 },
      { matchNumber: 3, round: 2, home: 'Duke', away: 'Houston', winner: MatchSide.HOME },
    ]);

    // Houston, placed straight into round 2, scores round 1's points for its bye; its loss adds nothing.
    expect(scores(field, knockout())).toMatchObject({ Duke: 1 + 2, Houston: 1 });
  });

  it('leaves every team unscored under another family\'s scoring definition', () => {
    const field = bracketField(SEEDED, [
      { matchNumber: 1, round: 1, home: 'Duke', away: 'Vermont', winner: MatchSide.HOME },
    ]);

    expect(scores(field, { scoringDefinition: 'FINISH_POSITION_POINTS', settings: { places: [{ place: 1, points: 5 }], didNotFinishPoints: 0 } }))
      .toEqual({ Duke: null, Vermont: null, Houston: null, Texas: null });
  });
});

describe('knockout round points — only the rounds the contest covers count', () => {
  // A play-in is the event's round 1 (#2184): Iowa and Utah play it for a place against Duke in
  // round 2, which a contest covering round 2 on scores as its first round.
  const PLAY_IN_FIELD = [
    { name: 'Duke', seed: 1 },
    { name: 'Houston', seed: 2 },
    { name: 'Texas', seed: 3 },
    { name: 'Iowa', seed: 4 },
    { name: 'Utah', seed: 4 },
  ];
  const PLAY_IN_BRACKET: MatchInput[] = [
    { matchNumber: 1, round: 1, home: 'Iowa', away: 'Utah', winner: MatchSide.HOME, advancesTo: 2 },
    { matchNumber: 2, round: 2, home: 'Duke', away: 'Iowa', winner: MatchSide.HOME, advancesTo: 4 },
    { matchNumber: 3, round: 2, home: 'Houston', away: 'Texas', winner: MatchSide.HOME, advancesTo: 4 },
    { matchNumber: 4, round: 3, home: 'Duke', away: 'Houston', winner: MatchSide.HOME },
  ];

  it('scores a first covered round win at the points per win and a play-in win at nothing, the play-in not counting as a bye', () => {
    const field = bracketField(PLAY_IN_FIELD, PLAY_IN_BRACKET);

    expect(scores(field, knockout(), coveringRounds(field, [2, 3]))).toEqual({ Duke: 3, Houston: 1, Texas: 0, Iowa: 0, Utah: 0 });
  });

  it('counts only covered wins in a team\'s record, and still puts a play-in loser out', () => {
    const field = bracketField(PLAY_IN_FIELD, PLAY_IN_BRACKET);
    const records = Object.fromEntries(scoreField(field, knockout(), coveringRounds(field, [2, 3]))
      .map((row) => [row.name, row.detail]));

    expect(records).toMatchObject({
      Duke: { wins: 2, standing: 'IN' },
      Iowa: { wins: 0, standing: 'OUT' },
      Utah: { wins: 0, standing: 'OUT' },
    });
  });

  it('lists each team\'s decided games in round order with its opponent and result, and the round a loser went out in', () => {
    const field = bracketField(PLAY_IN_FIELD, PLAY_IN_BRACKET);
    const nameOf = (id: string | null) => field.rows.find((row) => row.entry.id === id)?.participant.name ?? null;
    const records = Object.fromEntries(scoreField(field, knockout(), coveringRounds(field, [2, 3]))
      .map((row) => [row.name, row.detail]));
    const gamesOf = (name: string) => {
      const detail = scoreDetailOf(ScoringFamily.HEAD_TO_HEAD, expectDefined(records[name]));
      return detail.games.map((game) => ({ round: game.roundNumber, opponent: nameOf(game.opponentId), outcome: game.outcome }));
    };

    expect(gamesOf('Iowa')).toEqual([{ round: 1, opponent: 'Utah', outcome: 'WON' }, { round: 2, opponent: 'Duke', outcome: 'LOST' }]);
    expect(gamesOf('Duke')).toEqual([{ round: 2, opponent: 'Iowa', outcome: 'WON' }, { round: 3, opponent: 'Houston', outcome: 'WON' }]);
    expect(records).toMatchObject({
      Iowa: { outInRoundNumber: 2, nextGame: null },
      Utah: { outInRoundNumber: 1, nextGame: null },
      Houston: { outInRoundNumber: 3 },
      Duke: { outInRoundNumber: null, standing: 'IN', nextGame: null },
    });
  });

  it('lists a team\'s decided games in round order however the field\'s matches are listed', () => {
    const field = bracketField(PLAY_IN_FIELD, [...PLAY_IN_BRACKET].reverse());
    const iowa = expectDefined(scoreField(field, knockout(), coveringRounds(field, [2, 3])).find((row) => row.name === 'Iowa'));

    expect(scoreDetailOf(ScoringFamily.HEAD_TO_HEAD, iowa.detail).games.map((game) => game.roundNumber)).toEqual([1, 2]);
  });

  it('names a team\'s next game, its round and opponent, only while the team is alive', () => {
    const field = bracketField(PLAY_IN_FIELD, [
      PLAY_IN_BRACKET[0],
      PLAY_IN_BRACKET[1],
      PLAY_IN_BRACKET[2],
      { matchNumber: 4, round: 3, home: 'Duke', away: 'Houston' },
    ]);
    const nameOf = (id: string | null) => field.rows.find((row) => row.entry.id === id)?.participant.name ?? null;
    const records = Object.fromEntries(scoreField(field, knockout(), coveringRounds(field, [2, 3]))
      .map((row) => [row.name, row.detail]));
    const nextOf = (name: string) => {
      const detail = scoreDetailOf(ScoringFamily.HEAD_TO_HEAD, expectDefined(records[name]));
      return detail.nextGame === null ? null : { round: detail.nextGame.roundNumber, opponent: nameOf(detail.nextGame.opponentId), inProgress: detail.nextGame.inProgress };
    };

    expect(nextOf('Duke')).toEqual({ round: 3, opponent: 'Houston', inProgress: false });
    expect(nextOf('Houston')).toEqual({ round: 3, opponent: 'Duke', inProgress: false });
    expect(nextOf('Texas')).toBeNull();
    expect(nextOf('Iowa')).toBeNull();
  });

  it('leaves every team unscored while only the play-in has a result', () => {
    const field = bracketField(PLAY_IN_FIELD, [
      PLAY_IN_BRACKET[0],
      { matchNumber: 2, round: 2, home: 'Duke', away: 'Iowa', advancesTo: 4 },
      { matchNumber: 3, round: 2, home: 'Houston', away: 'Texas', advancesTo: 4 },
    ]);

    expect(scores(field, knockout(), coveringRounds(field, [2]))).toEqual({ Duke: null, Houston: null, Texas: null, Iowa: null, Utah: null });
  });
});

describe('knockout round points — a bye counts as a win', () => {
  // Duke and Houston are placed straight into round 2; the other four play round 1 for their places.
  const BYES = [
    { name: 'Duke', seed: 1 },
    { name: 'Houston', seed: 2 },
    { name: 'Texas', seed: 3 },
    { name: 'Vermont', seed: 4 },
    { name: 'Iowa', seed: 5 },
    { name: 'Utah', seed: 6 },
  ];
  const ROUND_ONE: MatchInput[] = [
    { matchNumber: 1, round: 1, home: 'Texas', away: 'Iowa', winner: MatchSide.HOME, advancesTo: 3 },
    { matchNumber: 2, round: 1, home: 'Vermont', away: 'Utah', winner: MatchSide.AWAY, advancesTo: 4 },
  ];
  const detailsOf = (field: BracketField, scoring: ContestScoringSettings) =>
    Object.fromEntries(scoreField(field, scoring, everyRound(field)).map((row) => [row.name, row.detail]));

  it('scores a team on a bye the skipped round\'s value once every game of that round is decided, and counts the bye as a win', () => {
    const field = bracketField(BYES, [
      ...ROUND_ONE,
      { matchNumber: 3, round: 2, home: 'Duke', away: 'Texas', advancesTo: 5 },
      { matchNumber: 4, round: 2, home: 'Houston', away: 'Utah', advancesTo: 5 },
    ]);

    expect(scores(field, knockout())).toEqual({ Duke: 1, Houston: 1, Texas: 1, Vermont: 0, Iowa: 0, Utah: 1 });
    expect(detailsOf(field, knockout())).toMatchObject({
      Duke: { wins: 1, upsetBonusPoints: 0, standing: 'IN' },
      Houston: { wins: 1, upsetBonusPoints: 0, standing: 'IN' },
    });
  });

  it('scores a team on a bye nothing for the skipped round while any game of that round is still to be played', () => {
    const field = bracketField(BYES, [
      { ...ROUND_ONE[0] },
      { matchNumber: 2, round: 1, home: 'Vermont', away: 'Utah', advancesTo: 4 },
      { matchNumber: 3, round: 2, home: 'Duke', away: 'Texas', advancesTo: 5 },
      { matchNumber: 4, round: 2, home: 'Houston', away: null, advancesTo: 5 },
    ]);

    expect(scores(field, knockout())).toMatchObject({ Duke: 0, Houston: 0, Texas: 1 });
    expect(detailsOf(field, knockout())).toMatchObject({ Duke: { wins: 0 }, Houston: { wins: 0 } });
  });

  // No team of such a game is known, so it is on no field row; its round is still to be played (#3985).
  it('counts a round as not decided, giving no bye its credit, while one of its games has neither side drawn', () => {
    const field = bracketField(BYES, [
      ...ROUND_ONE,
      { matchNumber: 6, round: 1, home: null, away: null },
      { matchNumber: 3, round: 2, home: 'Duke', away: 'Texas', advancesTo: 5 },
      { matchNumber: 4, round: 2, home: 'Houston', away: 'Utah', advancesTo: 5 },
    ]);

    expect(scores(field, knockout())).toMatchObject({ Duke: 0, Houston: 0, Texas: 1, Utah: 1 });
  });

  it('leaves a team on a bye unscored, like every team, until the bracket has a result', () => {
    const field = bracketField(BYES, [
      { matchNumber: 1, round: 1, home: 'Texas', away: 'Iowa', advancesTo: 3 },
      { matchNumber: 2, round: 1, home: 'Vermont', away: 'Utah', advancesTo: 4 },
      { matchNumber: 3, round: 2, home: 'Duke', away: null, advancesTo: 5 },
      { matchNumber: 4, round: 2, home: 'Houston', away: null, advancesTo: 5 },
    ]);

    expect(scores(field, knockout())).toMatchObject({ Duke: null, Houston: null });
  });

  it('gives a bye no upset bonus, since nobody was beaten, while the bye team\'s later upset wins still earn theirs', () => {
    const field = bracketField(BYES, [
      ...ROUND_ONE,
      { matchNumber: 3, round: 2, home: 'Duke', away: 'Texas', winner: MatchSide.AWAY, advancesTo: 5 },
      { matchNumber: 4, round: 2, home: 'Houston', away: 'Utah', winner: MatchSide.HOME, advancesTo: 5 },
    ]);

    const details = detailsOf(field, knockout(2, 1));

    expect(scores(field, knockout(2, 1))).toMatchObject({ Duke: 1, Houston: 1 + 2, Texas: 1 + 2 + 2 });
    expect(details).toMatchObject({
      Duke: { wins: 1, upsetBonusPoints: 0, standing: 'OUT' },
      Houston: { wins: 2, upsetBonusPoints: 0, standing: 'IN' },
    });
  });

  it('scores a team on a bye that loses its first game 1 under Straight up values, for the bye alone', () => {
    const field = bracketField(BYES, [
      ...ROUND_ONE,
      { matchNumber: 3, round: 2, home: 'Duke', away: 'Texas', winner: MatchSide.HOME, advancesTo: 5 },
      { matchNumber: 4, round: 2, home: 'Houston', away: 'Utah', winner: MatchSide.AWAY, advancesTo: 5 },
    ]);

    expect(scores(field, knockout(1))).toMatchObject({ Duke: 2, Houston: 1, Utah: 2 });
    expect(detailsOf(field, knockout(1))).toMatchObject({ Houston: { wins: 1, standing: 'OUT' } });
  });

  it('scores a bye team that wins out every round\'s value, the skipped one included', () => {
    const field = bracketField(BYES, [
      ...ROUND_ONE,
      { matchNumber: 3, round: 2, home: 'Duke', away: 'Texas', winner: MatchSide.HOME, advancesTo: 5 },
      { matchNumber: 4, round: 2, home: 'Houston', away: 'Utah', winner: MatchSide.HOME, advancesTo: 5 },
      { matchNumber: 5, round: 3, home: 'Duke', away: 'Houston', winner: MatchSide.HOME },
    ]);

    expect(scores(field, knockout())).toEqual({ Duke: 1 + 2 + 4, Houston: 1 + 2, Texas: 1, Vermont: 0, Iowa: 0, Utah: 1 });
  });

  it('scores both 1 seeds of an NFL-shaped playoff (14 teams, two byes) round 1\'s value once Wild Card weekend is played', () => {
    const teams = ['AFC', 'NFC'].flatMap((conference) => [1, 2, 3, 4, 5, 6, 7].map((seed) => ({ name: `${conference}-${String(seed)}`, seed })));
    const wildCard = ['AFC', 'NFC'].flatMap((conference, index): MatchInput[] => [
      { matchNumber: index * 3 + 1, round: 1, home: `${conference}-2`, away: `${conference}-7`, winner: MatchSide.HOME },
      { matchNumber: index * 3 + 2, round: 1, home: `${conference}-3`, away: `${conference}-6`, winner: MatchSide.AWAY },
      { matchNumber: index * 3 + 3, round: 1, home: `${conference}-4`, away: `${conference}-5`, winner: MatchSide.HOME },
    ]);
    const field = bracketField(teams, [
      ...wildCard,
      { matchNumber: 7, round: 2, home: 'AFC-1', away: null },
      { matchNumber: 9, round: 2, home: 'NFC-1', away: null },
    ]);

    const scored = scores(field, knockout(2, 1));

    expect([scored['AFC-1'], scored['NFC-1']]).toEqual([1, 1]);
    expect([scored['AFC-2'], scored['AFC-6'], scored['AFC-4'], scored['AFC-7'], scored['AFC-3']]).toEqual([1, 1 + 3, 1, 0, 0]);
    expect(detailsOf(field, knockout(2, 1))).toMatchObject({
      'AFC-1': { wins: 1, upsetBonusPoints: 0, standing: 'IN' },
      'NFC-1': { wins: 1, upsetBonusPoints: 0, standing: 'IN' },
    });
  });

  it('scores a field with no byes exactly as before: each team only for the games it won', () => {
    const field = bracketField(SEEDED, [
      { matchNumber: 1, round: 1, home: 'Duke', away: 'Vermont', winner: MatchSide.AWAY, advancesTo: 3 },
      { matchNumber: 2, round: 1, home: 'Houston', away: 'Texas', winner: MatchSide.HOME, advancesTo: 3 },
      { matchNumber: 3, round: 2, home: 'Vermont', away: 'Houston', winner: MatchSide.AWAY },
    ]);

    expect(scores(field, knockout())).toEqual({ Duke: 0, Vermont: 1, Houston: 1 + 2, Texas: 0 });
  });
});

describe('knockout round points — upset bonus', () => {
  it('adds nothing for an upset with the bonus off', () => {
    const field = bracketField(SEEDED, [
      { matchNumber: 1, round: 1, home: 'Duke', away: 'Vermont', winner: MatchSide.AWAY },
    ]);

    expect(scores(field, knockout())).toMatchObject({ Vermont: 1 });
  });

  it('adds the seed difference to a win by the worse seed with the bonus on', () => {
    const field = bracketField(SEEDED, [
      { matchNumber: 1, round: 1, home: 'Duke', away: 'Vermont', winner: MatchSide.AWAY },
    ]);

    expect(scores(field, knockout(2, 1))).toMatchObject({ Duke: 0, Vermont: 1 + 3 });
  });

  it('adds nothing when the better seed wins', () => {
    const field = bracketField(SEEDED, [
      { matchNumber: 1, round: 1, home: 'Duke', away: 'Vermont', winner: MatchSide.HOME },
    ]);

    expect(scores(field, knockout(2, 1))).toMatchObject({ Duke: 1 });
  });

  it('multiplies the seed difference by the multiplier', () => {
    const field = bracketField(SEEDED, [
      { matchNumber: 1, round: 1, home: 'Duke', away: 'Vermont', winner: MatchSide.AWAY },
    ]);

    expect(scores(field, knockout(2, 5))).toMatchObject({ Vermont: 1 + 3 * 5 });
  });

  it('counts an unseeded team as the field\'s worst seed, so its win over the best seed earns the full difference', () => {
    const field = bracketField(
      [{ name: 'Duke', seed: 1 }, { name: 'Houston', seed: 8 }, { name: 'Gonzaga' }],
      [{ matchNumber: 1, round: 1, home: 'Duke', away: 'Gonzaga', winner: MatchSide.AWAY }],
    );

    expect(scores(field, knockout(2, 1))).toMatchObject({ Gonzaga: 1 + 7 });
  });

  it('gives no bonus for a win between equal seeds', () => {
    expect(upsetBonusFor(1, 4, 4)).toBe(0);
  });

  it('shows the bonus part, wins and where the team stands as the pick\'s detail', () => {
    const field = bracketField(SEEDED, [
      { matchNumber: 1, round: 1, home: 'Duke', away: 'Vermont', winner: MatchSide.AWAY, advancesTo: 3 },
      { matchNumber: 2, round: 1, home: 'Houston', away: 'Texas', winner: MatchSide.HOME, advancesTo: 3 },
      { matchNumber: 3, round: 2, home: 'Vermont', away: 'Houston' },
    ]);

    const details = Object.fromEntries(scoreField(field, knockout(2, 1), everyRound(field)).map((row) => [row.name, row.detail]));

    expect(details).toMatchObject({
      Vermont: { scoringFamily: ScoringFamily.HEAD_TO_HEAD, wins: 1, upsetBonusPoints: 3, standing: 'IN' },
      Duke: { scoringFamily: ScoringFamily.HEAD_TO_HEAD, wins: 0, upsetBonusPoints: 0, standing: 'OUT' },
    });
  });

  it('scores a team withdrawn after the draw and replaced in its place nothing, and shows it withdrawn', () => {
    const field = bracketField(
      [{ name: 'Duke', seed: 1, withdrawn: true }, { name: 'Lucky Loser' }, { name: 'Vermont', seed: 4 }],
      [{ matchNumber: 1, round: 1, home: 'Lucky Loser', away: 'Vermont', winner: MatchSide.HOME }],
    );

    const rows = Object.fromEntries(scoreField(field, knockout(), everyRound(field)).map((row) => [row.name, row]));

    expect(rows['Duke']).toMatchObject({ score: 0, detail: { wins: 0, standing: 'WITHDRAWN' } });
    expect(rows['Lucky Loser']).toMatchObject({ score: 1, detail: { wins: 1, standing: 'IN' } });
  });

  it('shows a team made inactive in the field grid as withdrawn, and still gives its next game, while that game names it', () => {
    const field = bracketField(
      [{ name: 'Duke', seed: 1, withdrawn: true }, { name: 'Vermont', seed: 4 }, { name: 'Houston', seed: 2 }, { name: 'Texas', seed: 3 }],
      [
        { matchNumber: 1, round: 1, home: 'Duke', away: 'Vermont' },
        { matchNumber: 2, round: 1, home: 'Houston', away: 'Texas', winner: MatchSide.HOME },
      ],
    );

    const rows = Object.fromEntries(scoreField(field, knockout(), everyRound(field)).map((row) => [row.name, row]));

    expect(rows['Duke']).toMatchObject({ detail: { wins: 0, standing: 'WITHDRAWN', nextGame: { roundNumber: 1 } } });
  });
});

describe('knockout round points — where a team stands in the event (#4287)', () => {
  const FINAL_PLAYED: MatchInput[] = [
    { matchNumber: 1, round: 1, home: 'Duke', away: 'Vermont', winner: MatchSide.HOME, advancesTo: 3 },
    { matchNumber: 2, round: 1, home: 'Houston', away: 'Texas', winner: MatchSide.HOME, advancesTo: 3 },
    { matchNumber: 3, round: 2, home: 'Duke', away: 'Houston', winner: MatchSide.HOME },
  ];
  /** The field with each row's stored standing as its event's result writer left it. */
  function withStoredStandings(field: BracketField): BracketField {
    const asOf = new Date('2027-04-05T03:00:00.000Z');
    const stored = formsNoBracket(field.matches, (match) => match.advancesToMatchId !== null)
      ? gameStandings(field.matches, asOf)
      : bracketStandings(field.matches, asOf, 2, slotKindDefinitions.allDefinitions());
    return withRows(field, (row) => {
      const written = stored.find((each) => each.sportEventParticipantId === row.entry.id);
      return written === undefined ? row : { ...row, standing: { ...golfStanding({ scoreToPar: null }), ...written } };
    });
  }

  it('makes the winner of the final the champion and every team it put out, the beaten finalist too, out', () => {
    expect(standingsOf(withStoredStandings(bracketField(SEEDED, FINAL_PLAYED))))
      .toEqual({ Duke: 'CHAMPION', Houston: 'OUT', Vermont: 'OUT', Texas: 'OUT' });
  });

  it('has no champion while the final is still to play: its two teams are in', () => {
    const final: MatchInput = { matchNumber: 3, round: 2, home: 'Duke', away: 'Houston' };

    expect(standingsOf(withStoredStandings(bracketField(SEEDED, [...FINAL_PLAYED.slice(0, 2), final]))))
      .toEqual({ Duke: 'IN', Houston: 'IN', Vermont: 'OUT', Texas: 'OUT' });
  });

  it('shows a team no longer active in the field as withdrawn, even one that has won games or the event', () => {
    const field = withRows(withStoredStandings(bracketField(SEEDED, FINAL_PLAYED)), (row) => (
      row.participant.name === 'Duke' || row.participant.name === 'Houston'
        ? { ...row, entry: { ...row.entry, status: SportEventParticipantStatus.WITHDRAWN } }
        : row
    ));

    expect(standingsOf(field)).toMatchObject({ Duke: 'WITHDRAWN', Houston: 'WITHDRAWN' });
  });

  it('crowns nobody in a set of one-off games, whose teams all complete the event with no place', () => {
    const field = withStoredStandings(bracketField(SEEDED, [
      { matchNumber: 1, round: 1, home: 'Duke', away: 'Vermont', winner: MatchSide.HOME },
      { matchNumber: 2, round: 1, home: 'Houston', away: 'Texas', winner: MatchSide.HOME },
    ]));

    expect(standingsOf(field)).toEqual({ Duke: 'IN', Houston: 'IN', Vermont: 'OUT', Texas: 'OUT' });
  });
});

describe('knockout round points — edges', () => {
  it('gives no upset bonus when no team in the field carries a seed', () => {
    const field = bracketField([{ name: 'Duke' }, { name: 'Vermont' }], [
      { matchNumber: 1, round: 1, home: 'Duke', away: 'Vermont', winner: MatchSide.AWAY },
    ]);

    expect(scores(field, knockout(2, 1))).toEqual({ Duke: 0, Vermont: 1 });
  });

  it('gives a win over an empty side (a walkover) its round\'s points and no upset bonus', () => {
    const field = bracketField(SEEDED, [
      { matchNumber: 1, round: 1, home: 'Vermont', away: null, winner: MatchSide.HOME },
    ]);

    expect(scores(field, knockout(2, 1))['Vermont']).toBe(1);
  });
});

// A soccer tournament's sweepstake covers its group matchdays and its knockout (#2241): the
// matchdays are WEEK slots, where a team plays on after a loss, so only the knockout scores.
describe('knockout round points — a tournament with a group stage (#2241)', () => {
  const SEMIFINAL = roundSlot(SlotKind.SEMIFINAL);
  const FINAL = roundSlot(SlotKind.FINAL);
  const THIRD_PLACE = roundSlot(SlotKind.THIRD_PLACE);
  /** Two matchdays of a group of five, then a semifinal round, a third-place play-off and the final; Erie goes out in the group. */
  function groupStageField(): BracketField {
    return bracketField([{ name: 'Argentina' }, { name: 'Brazil' }, { name: 'Chile' }, { name: 'Denmark' }, { name: 'Erie' }], [
      { matchNumber: 1, round: 1, slot: weekRoundSlot(1), home: 'Argentina', away: 'Brazil', winner: MatchSide.AWAY },
      { matchNumber: 2, round: 1, slot: weekRoundSlot(1), home: 'Chile', away: 'Erie', winner: MatchSide.HOME },
      { matchNumber: 3, round: 2, slot: weekRoundSlot(2), home: 'Erie', away: 'Denmark', winner: MatchSide.AWAY },
      { matchNumber: 4, round: 2, slot: weekRoundSlot(2), home: 'Argentina', away: 'Chile' },
      { matchNumber: 5, round: 3, slot: SEMIFINAL, home: 'Argentina', away: 'Denmark', winner: MatchSide.HOME, advancesTo: 8 },
      { matchNumber: 6, round: 3, slot: SEMIFINAL, home: 'Brazil', away: 'Chile', winner: MatchSide.AWAY, advancesTo: 8 },
      { matchNumber: 7, round: 4, slot: THIRD_PLACE, home: 'Denmark', away: 'Brazil', winner: MatchSide.HOME },
      { matchNumber: 8, round: 5, slot: FINAL, home: 'Argentina', away: 'Chile', winner: MatchSide.HOME },
    ]);
  }

  it('scores the knockout rounds by their values from the first knockout round, a group matchday win and the third-place play-off scoring nothing', () => {
    expect(scores(groupStageField(), knockout())).toEqual({ Argentina: 3, Brazil: 0, Chile: 1, Denmark: 0, Erie: 0 });
  });

  it('keeps a team that lost a group matchday in the running until it loses a knockout match, and a team no knockout match names too where the event has no seats', () => {
    const field = withMatches(groupStageField(), (matches) => matches.filter((match) => match.roundNumber <= 3));
    const records = Object.fromEntries(scoreField(field, knockout(), everyRound(field)).map((row) => [row.name, row.detail]));

    expect(records).toMatchObject({
      Argentina: { wins: 1, standing: 'IN' },
      Brazil: { wins: 0, standing: 'OUT' },
      Chile: { wins: 1, standing: 'IN' },
      Denmark: { wins: 0, standing: 'OUT' },
      // Only a seat says who did not go through (#2971): this event has none.
      Erie: { wins: 0, standing: 'IN' },
    });
  });

  /** The group stage's field with match 4 (Argentina v Chile, matchday 2) set to `status`, and only matchday 1 and match 4 able to have a result. */
  function afterMatchdayOne(status: MatchStatus): BracketField {
    return withMatches(groupStageField(), (matches) => matches.map((match) => {
      if (match.matchNumber === 4) return { ...match, status };
      return match.roundNumber === 1 ? match : { ...match, status: MatchStatus.SCHEDULED };
    }));
  }
  function knockoutRecordsOf(field: BracketField) {
    const nameOf = (id: string | null) => field.rows.find((row) => row.entry.id === id)?.participant.name ?? null;
    const records = Object.fromEntries(scoreField(field, knockout(), everyRound(field))
      .map((row) => [row.name, scoreDetailOf(ScoringFamily.HEAD_TO_HEAD, row.detail)]));
    return { nameOf, records };
  }

  it('lists a group matchday that ended level as a tie, and keeps the team in with no next game left', () => {
    const field = withMatches(groupStageField(), (matches) => matches.map((match) => (match.matchNumber === 4 ? { ...match, status: MatchStatus.COMPLETED } : match)));
    const { nameOf, records } = knockoutRecordsOf(field);
    const argentina = expectDefined(records['Argentina']);

    expect(argentina.games.map((game) => [game.roundNumber, nameOf(game.opponentId), game.outcome])).toEqual([
      [1, 'Brazil', 'LOST'],
      [2, 'Chile', 'TIED'],
      [3, 'Denmark', 'WON'],
      [5, 'Chile', 'WON'],
    ]);
    expect([argentina.standing, argentina.outInRoundNumber, argentina.nextGame]).toEqual(['IN', null, null]);
  });

  it('names a team\'s earliest match still to play as its next game, though later rounds are scheduled too', () => {
    const { nameOf, records } = knockoutRecordsOf(afterMatchdayOne(MatchStatus.SCHEDULED));
    const next = expectDefined(expectDefined(records['Argentina']).nextGame);

    expect([next.roundNumber, nameOf(next.opponentId), next.inProgress]).toEqual([2, 'Chile', false]);
  });

  it('names a match under way as the team\'s next game, playing now', () => {
    const { nameOf, records } = knockoutRecordsOf(afterMatchdayOne(MatchStatus.IN_PROGRESS));
    const next = expectDefined(expectDefined(records['Argentina']).nextGame);

    expect([next.roundNumber, nameOf(next.opponentId), next.inProgress]).toEqual([2, 'Chile', true]);
  });

  it('skips a cancelled match, listing it neither as a result nor as the next game', () => {
    const { nameOf, records } = knockoutRecordsOf(afterMatchdayOne(MatchStatus.CANCELLED));
    const argentina = expectDefined(records['Argentina']);

    expect(argentina.games.map((game) => game.roundNumber)).toEqual([1]);
    expect([argentina.nextGame?.roundNumber, nameOf(argentina.nextGame?.opponentId ?? null)]).toEqual([3, 'Denmark']);
  });

  it('scores no team while only the group stage has results, as no knockout round is decided', () => {
    const field = withMatches(groupStageField(), (matches) => matches.filter((match) => match.roundNumber <= 2));

    expect(scores(field, knockout())).toEqual({ Argentina: null, Brazil: null, Chile: null, Denmark: null, Erie: null });
  });

  /** `knockout()` with what a win before the knockout rounds scores (#2971). */
  function withGroupWins(nonKnockoutPointsPerWin: number, pointsPerWin = 2): ContestScoringSettings {
    return { scoringDefinition: 'KNOCKOUT_ROUND_POINTS', settings: { pointsPerWin, roundMultiplier: 2, upsetBonusPerSeed: 0, nonKnockoutPointsPerWin } };
  }

  it('scores each group matchday win the contest\'s points for a win before the knockout rounds, on top of the knockout rounds\' own values', () => {
    // Brazil, Chile and Denmark each won one matchday; Argentina won a semifinal (2) and the final (4), Chile a semifinal.
    expect(scores(groupStageField(), withGroupWins(1))).toEqual({ Argentina: 6, Brazil: 1, Chile: 3, Denmark: 1, Erie: 0 });
    expect(scores(groupStageField(), withGroupWins(3, 1))).toEqual({ Argentina: 3, Brazil: 3, Chile: 4, Denmark: 3, Erie: 0 });
  });

  it('counts a group matchday win among a team\'s wins only where the contest scores it', () => {
    const winsOf = (scoring: ContestScoringSettings) => Object.fromEntries(scoreField(groupStageField(), scoring, everyRound(groupStageField())).map((row) => [row.name, scoreDetailOf(ScoringFamily.HEAD_TO_HEAD, row.detail).wins]));

    expect(winsOf(withGroupWins(1))).toMatchObject({ Argentina: 2, Brazil: 1, Chile: 2, Erie: 0 });
    expect(winsOf(knockout())).toMatchObject({ Argentina: 2, Brazil: 0, Chile: 1, Erie: 0 });
  });

  it('scores the field from its first group result where group wins score: a win its points, a loss and a level match 0, a team yet to play 0', () => {
    const levelMatchdayOnly = withMatches(groupStageField(), (matches) => matches.filter((match) => match.matchNumber === 4).map((match) => ({ ...match, status: MatchStatus.COMPLETED })));
    const matchdayOne = withMatches(groupStageField(), (matches) => matches.filter((match) => match.roundNumber === 1));

    expect(scores(matchdayOne, withGroupWins(1))).toEqual({ Argentina: 0, Brazil: 1, Chile: 1, Denmark: 0, Erie: 0 });
    expect(scores(levelMatchdayOnly, withGroupWins(1), { slotDefinitionIds: [weekRoundSlot(2).slotDefinitionId] })).toEqual({ Argentina: 0, Brazil: 0, Chile: 0, Denmark: 0, Erie: 0 });
  });

  it('scores no team where group wins score while the only group match listed is still to be played', () => {
    const unplayedOnly = withMatches(groupStageField(), (matches) => matches.filter((match) => match.matchNumber === 4));

    expect(scores(unplayedOnly, withGroupWins(1), { slotDefinitionIds: [weekRoundSlot(2).slotDefinitionId] })).toEqual({ Argentina: null, Brazil: null, Chile: null, Denmark: null, Erie: null });
  });

  it('scores no group matchday win in a round the contest does not cover', () => {
    const field = groupStageField();
    const knockoutOnly = { slotDefinitionIds: [SEMIFINAL.slotDefinitionId, FINAL.slotDefinitionId] };

    expect(scores(field, withGroupWins(1), knockoutOnly)).toEqual({ Argentina: 6, Brazil: 0, Chile: 2, Denmark: 0, Erie: 0 });
  });
});

// A tournament whose group stage is another event's (#2971): its knockout event keeps every team
// in its field and plays no group match, so only its Season seats say who went out in the groups.
describe('knockout round points — a seated knockout whose field holds teams with no seat (#2971)', () => {
  const TEAMS = [{ name: 'Argentina' }, { name: 'Brazil' }, { name: 'Chile' }, { name: 'Denmark' }, { name: 'Erie' }];
  /** A semifinal round and a final; every team but Erie holds a seat when the event has seats. */
  function knockoutField(seated: boolean | null, semifinalAway: string | null = 'Chile'): BracketField {
    return withRows(bracketField(TEAMS, [
      { matchNumber: 1, round: 1, home: 'Argentina', away: 'Denmark', winner: MatchSide.HOME, advancesTo: 3 },
      { matchNumber: 2, round: 1, home: 'Brazil', away: semifinalAway },
      { matchNumber: 3, round: 2, home: 'Argentina', away: null },
    ]), (row) => ({ ...row, holdsSeat: seated === null ? null : seated && row.participant.name !== 'Erie' }));
  }

  it('puts out a team holding no seat once the first knockout round is fully drawn, and keeps every seated team in until it loses', () => {
    expect(standingsOf(knockoutField(true))).toEqual({ Argentina: 'IN', Brazil: 'IN', Chile: 'IN', Denmark: 'OUT', Erie: 'OUT' });
  });

  it('keeps a team holding no seat in while the first knockout round still has a side to draw', () => {
    const undrawn = withRows(knockoutField(true, null), (row) => (row.participant.name === 'Chile' ? { ...row, holdsSeat: false } : row));

    expect(standingsOf(undrawn)).toMatchObject({ Chile: 'IN', Erie: 'IN' });
  });

  it('puts nobody out for being named by no match on an event with no seats', () => {
    expect(standingsOf(knockoutField(null))).toMatchObject({ Erie: 'IN' });
  });

  // A fed draw states a round's places only once the feed sends its games (#3837): a team that enters a later round is in until it loses.
  it('keeps a later round\'s entrant on a fed draw in while no match names it, and puts it out in the round of the game it loses', () => {
    const outOf = (field: BracketField) => Object.fromEntries(scoreField(field, knockout(), everyRound(field)).map((row) => {
      const detail = scoreDetailOf(ScoringFamily.HEAD_TO_HEAD, row.detail);
      return [row.name, [detail.standing, detail.outInRoundNumber]];
    }));
    const openingRound: MatchInput[] = [
      { matchNumber: 1, round: 1, home: 'Argentina', away: 'Denmark', winner: MatchSide.HOME, advancesTo: 3 },
      { matchNumber: 2, round: 1, home: 'Brazil', away: 'Chile', winner: MatchSide.HOME },
    ];
    const beforeItsGame = bracketField(TEAMS, openingRound);
    const afterItsGame = bracketField(TEAMS, [...openingRound, { matchNumber: 3, round: 2, home: 'Argentina', away: 'Erie', winner: MatchSide.HOME }]);

    expect(outOf(beforeItsGame)).toMatchObject({ Erie: ['IN', null], Denmark: ['OUT', 1] });
    expect(outOf(afterItsGame)).toMatchObject({ Erie: ['OUT', 2], Argentina: ['IN', null] });
  });

  const standingWithNoRow = (field: BracketField, event: { status: SportEventStatus }) => knockoutStandingWithNoFieldRow(field.rows.some((row) => row.holdsSeat !== null), field.matches, event);

  // A match neither of whose teams is known is no field row's, and still belongs to its round (#3985).
  it('keeps a team holding no seat in, and a team with no field row too, while a game of the first knockout round has neither side drawn', () => {
    const undrawnGame = withRows(bracketField(TEAMS, [
      { matchNumber: 1, round: 1, home: 'Argentina', away: 'Denmark' },
      { matchNumber: 2, round: 1, home: null, away: null },
    ]), (row) => ({ ...row, holdsSeat: row.participant.name !== 'Erie' }));

    expect(standingsOf(undrawnGame)).toMatchObject({ Erie: 'IN' });
    expect(standingWithNoRow(undrawnGame, { status: SportEventStatus.SCHEDULED })).toBe('IN');
  });

  // A whole-Season contest's team the event's field holds no row for: out only once the field is known to be whole.
  it('says a team with no row in a seated event\'s field is out once the first knockout round is fully drawn, and not before', () => {
    expect(standingWithNoRow(knockoutField(true), { status: SportEventStatus.SCHEDULED })).toBe('OUT');
    expect(standingWithNoRow(knockoutField(true, null), { status: SportEventStatus.SCHEDULED })).toBe('IN');
  });

  it('reads an event as seated when any row of its field holds a Season seat, even where other rows state none', () => {
    const partlySeated = withRows(knockoutField(true, null), (row) => (row.participant.name === 'Erie' ? { ...row, holdsSeat: null } : row));

    expect(standingWithNoRow(partlySeated, { status: SportEventStatus.SCHEDULED })).toBe('IN');
  });

  it('says no team without a row is out of a seated event whose rows hold no knockout game yet, however their week games are drawn', () => {
    const weekGamesOnly = withMatches(knockoutField(true), (matches) => matches.map((match) => ({ ...match, slot: { ...match.slot, ...ofKind(SlotKind.WEEK) } })));

    expect(standingWithNoRow(weekGamesOnly, { status: SportEventStatus.SCHEDULED })).toBe('IN');
    expect(standingWithNoRow(withMatches(knockoutField(true), () => []), { status: SportEventStatus.SCHEDULED })).toBe('IN');
  });

  it('says a team with no row in the field of an event with no seats is out once the event is released, and not while it is a draft', () => {
    expect(standingWithNoRow(knockoutField(null), { status: SportEventStatus.SCHEDULED })).toBe('OUT');
    expect(standingWithNoRow(knockoutField(null), { status: SportEventStatus.DRAFT })).toBe('IN');
    expect(knockoutStandingWithNoFieldRow(false, [], { status: SportEventStatus.DRAFT })).toBe('IN');
  });
});

describe('a knockout field\'s byes and seeds', () => {
  const match = (id: string, roundNumber: number, away: string, home: string) => legacyMatch({ id, sportEventId: 'knockout', roundNumber, awaySportEventParticipantId: away, homeSportEventParticipantId: home });

  it('names each team entering after the first round with the rounds it skipped, earliest first, however the bracket is listed, and no team that plays the first round', () => {
    const byes = byeEntries([match('final', 3, 'A', 'D'), match('semi', 2, 'A', 'C'), match('opener', 1, 'A', 'B')]);

    expect(byes).toEqual(new Map([['C', { entersAtRound: 2, skippedRounds: [1] }], ['D', { entersAtRound: 3, skippedRounds: [1, 2] }]]));
  });

  it('gives every team a null seed in a field with no seeds', () => {
    expect(knockoutSeeds([{ id: 'A' }, { id: 'B' }])).toEqual(new Map([['A', null], ['B', null]]));
  });
});
