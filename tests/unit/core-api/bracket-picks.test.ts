/**
 * Bracket picks (#721): the pure rules of a bracket pool — which teams each game offers an entry
 * from its own picks, which picks stand once an earlier one changes, how the picks score against
 * the results, and how entries level on points are ranked by their tiebreaker.
 */

import { AWAY_SIDE, homeAndAwayOf, MatchSide, withHomeAway } from '../../support/match-sides';
import { expect } from '@jest/globals';
import {
  MatchStatus,
  SportEventParticipantStatus,
  PickOutcome,
  PlayInLinkTargetKind,
  PlayInOutcome,
  SlotKind,
  type BracketSeat,
  type KnockoutRoundPointsSettings,
  type PlayInLink,
  type SportEventRoundMatchResults,
} from '@poolmaster/shared/domain';
import {
  contestCoveredGames,
  fedSeatsOf,
  finalTotalPoints,
  findBracketProblem,
  findKnockoutProblem,
  knockoutGames,
  pickedTeamOf,
  predictedOn,
  predictedSideOf,
  rankPredictionStandings,
  realSides,
  resolveBracketPicks,
  scoreBracketPicks,
  type FedSeat,
} from '../../../packages/core-api/src/modules/scoring-families/head-to-head/bracket-picks';
import { holderOf, PickHolderKind, type PickHolder } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/pick-holder';
import { knockoutSeeds, withdrawnRowIds } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/score-team';
import {
  EIGHT_SEEDS,
  NFL_SEEDS,
  bracketMatches,
  bracketPick as pick,
  bracketSeatPick,
  eightTeamBracket,
  nflPlayoff,
  sixTeamByeBracket,
  thirdPlaceBracket,
  withResults,
  type GameResult,
} from '../../support/bracket-fixtures';
import { roundSlot, weekRoundSlot } from '../../support/round-slots';

const { HOME, AWAY } = MatchSide;
/** A team on a side, as the bracket rule holds it. */
const teamHolder = (participantId: string): PickHolder => ({ kind: PickHolderKind.TEAM, participantId });
/** The teams the picks put on a game, home and away as the fixtures name them. */
const sidesOf = (resolved: ReturnType<typeof resolveBracketPicks>, matchNumber: number) => homeAndAwayOf(resolved.sides.get(`m${matchNumber}`));
const ids = (picks: ReadonlyArray<{ sportEventRoundMatchId: string }>) => picks.map((each) => each.sportEventRoundMatchId);

describe('reading a game\'s predicted sides', () => {
  const sides = new Map([[1, teamHolder('T8')], [2, null]]);

  it('names the team on a side and the side a team is on, and nothing for a side or team not there', () => {
    expect([predictedOn(sides, 1), predictedOn(sides, 2), predictedOn(sides, 3)]).toEqual([teamHolder('T8'), null, null]);
    expect([predictedSideOf(sides, teamHolder('T8')), predictedSideOf(sides, teamHolder('T1'))]).toEqual([1, null]);
  });

  it('names nothing for a game the picks have no sides for', () => {
    expect(predictedOn(undefined, 1)).toBeNull();
    expect(predictedSideOf(undefined, teamHolder('T8'))).toBeNull();
  });

  it('tells a fed seat from a team, so a seat pick is on its seat\'s side and never on a team\'s', () => {
    const fed = new Map([[1, teamHolder('T1')], [2, { kind: PickHolderKind.FED_SEAT, seasonSeatId: 'seat-16' } as const]]);
    expect(predictedSideOf(fed, { kind: PickHolderKind.FED_SEAT, seasonSeatId: 'seat-16' })).toBe(2);
    expect(predictedSideOf(fed, teamHolder('seat-16'))).toBeNull();
  });
});

describe('resolveBracketPicks — a fixed-link bracket', () => {
  it('offers each first-round game its real teams and a later game the teams the entry picked to win the games feeding it', () => {
    const resolved = resolveBracketPicks(eightTeamBracket(), [pick(1, 'T1'), pick(2, 'T5'), pick(5, 'T5')], EIGHT_SEEDS);

    expect(sidesOf(resolved, 1)).toEqual({ home: 'T1', away: 'T8' });
    expect(sidesOf(resolved, 5)).toEqual({ home: 'T1', away: 'T5' });
    expect(sidesOf(resolved, 6)).toEqual({ home: null, away: null });
    expect(sidesOf(resolved, 7)).toEqual({ home: 'T5', away: null });
    expect(ids(resolved.kept)).toEqual(['m1', 'm2', 'm5']);
    expect(resolved.stranded).toEqual([]);
  });

  it('strands a first-round pick naming a team not playing that game', () => {
    const resolved = resolveBracketPicks(eightTeamBracket(), [pick(1, 'T2')], EIGHT_SEEDS);

    expect(resolved.kept).toEqual([]);
    expect(ids(resolved.stranded)).toEqual(['m1']);
  });

  it('strands a later pick whose team the entry did not pick to get there', () => {
    // T4 is picked to lose game 2, so it cannot be picked to win game 5.
    const resolved = resolveBracketPicks(eightTeamBracket(), [pick(1, 'T1'), pick(2, 'T5'), pick(5, 'T4')], EIGHT_SEEDS);

    expect(ids(resolved.kept)).toEqual(['m1', 'm2']);
    expect(ids(resolved.stranded)).toEqual(['m5']);
  });

  it('strands the picks of two later rounds that followed from a changed first-round pick, keeping the others', () => {
    // The entry had T5 through game 2, game 5 and the final; game 2 now goes to T4.
    const picks = [pick(1, 'T1'), pick(2, 'T4'), pick(3, 'T2'), pick(4, 'T3'), pick(5, 'T5'), pick(6, 'T2'), pick(7, 'T5')];
    const resolved = resolveBracketPicks(eightTeamBracket(), picks, EIGHT_SEEDS);

    expect(sidesOf(resolved, 5)).toEqual({ home: 'T1', away: 'T4' });
    expect(sidesOf(resolved, 7)).toEqual({ home: null, away: 'T2' });
    expect(ids(resolved.kept)).toEqual(['m1', 'm2', 'm3', 'm4', 'm6']);
    expect(ids(resolved.stranded)).toEqual(['m5', 'm7']);
  });

  it('keeps the entry\'s own predicted sides once the real later games are filled in by the results', () => {
    // T8 really beat T1, but the entry picked T1, so its game 5 is still T1 against its game-2 pick.
    const played = withResults(eightTeamBracket(), new Map([
      [1, { winner: AWAY }],
      [5, { home: 'T8', away: 'T4', winner: HOME }],
    ]));
    const resolved = resolveBracketPicks(played, [pick(1, 'T1'), pick(2, 'T4'), pick(5, 'T1')], EIGHT_SEEDS);

    expect(sidesOf(resolved, 5)).toEqual({ home: 'T1', away: 'T4' });
    expect(ids(resolved.kept)).toEqual(['m1', 'm2', 'm5']);
  });
});

describe('resolveBracketPicks — what a fixed bracket\'s own links decide', () => {
  it('keeps a fixed bracket\'s pairings when the picks upset its seeds, rather than reseeding them', () => {
    const resolved = resolveBracketPicks(eightTeamBracket(), [pick(1, 'T8'), pick(2, 'T4'), pick(3, 'T2'), pick(4, 'T3')], EIGHT_SEEDS);

    expect(sidesOf(resolved, 5)).toEqual({ home: 'T8', away: 'T4' });
    expect(sidesOf(resolved, 6)).toEqual({ home: 'T2', away: 'T3' });
  });

  it('leaves empty a later side no game feeds that holds a team who played the first round, as only the entry\'s picks put a team there', () => {
    const unlinked = bracketMatches('event-bracket', [
      { matchNumber: 1, round: 1, home: 'T1', away: 'T8' },
      { matchNumber: 2, round: 1, home: 'T4', away: 'T5', advancesTo: { matchNumber: 5, side: AWAY } },
      { matchNumber: 5, round: 2, home: 'T1', away: null },
    ]);

    const resolved = resolveBracketPicks(unlinked, [pick(1, 'T1'), pick(2, 'T4'), pick(5, 'T1')], EIGHT_SEEDS);

    expect(sidesOf(resolved, 5)).toEqual({ home: null, away: 'T4' });
    expect(ids(resolved.stranded)).toEqual(['m5']);
  });

  it('stands by a pick of a withdrawn team only in the first round: a later pick of it the entry did not send there is stranded', () => {
    const resolved = resolveBracketPicks(eightTeamBracket(), [pick(1, 'T1'), pick(2, 'T4'), pick(5, 'T8')], EIGHT_SEEDS, new Set(['T8']));

    expect(ids(resolved.kept)).toEqual(['m1', 'm2']);
    expect(ids(resolved.stranded)).toEqual(['m5']);
  });
});

describe('resolveBracketPicks — a team on a bye', () => {
  it('keeps a team placed straight into round 2 on its side, and fills the other side from the entry\'s round-1 pick', () => {
    const resolved = resolveBracketPicks(sixTeamByeBracket(), [pick(1, 'T5'), pick(3, 'T1'), pick(4, 'T2')], EIGHT_SEEDS);

    expect(sidesOf(resolved, 3)).toEqual({ home: 'T1', away: 'T5' });
    expect(sidesOf(resolved, 4)).toEqual({ home: 'T2', away: null });
    expect(sidesOf(resolved, 5)).toEqual({ home: 'T1', away: 'T2' });
    expect(ids(resolved.kept)).toEqual(['m1', 'm3', 'm4']);
  });

  it('lets an entry pick the bye team before the game feeding its opponent is picked', () => {
    const resolved = resolveBracketPicks(sixTeamByeBracket(), [pick(3, 'T1')], EIGHT_SEEDS);

    expect(ids(resolved.kept)).toEqual(['m3']);
  });
});

describe('resolveBracketPicks — a reseeded round, as the NFL plays its Divisional round', () => {
  // AFC: the 7 upsets the 2, the 3 and the 5 win; NFC: every home team wins.
  const wildCard = [pick(1, 'AFC-7'), pick(2, 'AFC-3'), pick(3, 'AFC-5'), pick(4, 'NFC-2'), pick(5, 'NFC-3'), pick(6, 'NFC-4')];

  it('pairs the entry\'s picked Wild Card winners by seed in each conference, the 1 seed hosting the worst seed left', () => {
    const resolved = resolveBracketPicks(nflPlayoff(), wildCard, NFL_SEEDS);

    expect(sidesOf(resolved, 7)).toEqual({ home: 'AFC-1', away: 'AFC-7' });
    expect(sidesOf(resolved, 8)).toEqual({ home: 'AFC-3', away: 'AFC-5' });
    expect(sidesOf(resolved, 9)).toEqual({ home: 'NFC-1', away: 'NFC-4' });
    expect(sidesOf(resolved, 10)).toEqual({ home: 'NFC-2', away: 'NFC-3' });
  });

  it('leaves the Divisional games open beside the bye team until every Wild Card game is picked', () => {
    const resolved = resolveBracketPicks(nflPlayoff(), wildCard.slice(0, 5), NFL_SEEDS);

    expect(sidesOf(resolved, 7)).toEqual({ home: 'AFC-1', away: null });
    expect(sidesOf(resolved, 8)).toEqual({ home: null, away: null });
  });

  it('re-pairs the round when a Wild Card pick changes, stranding a Divisional pick whose team moved game and the championship pick after it', () => {
    // With AFC-7 through, AFC-5 visits AFC-3 in game 8; with AFC-2 through instead, AFC-5 visits AFC-1 in game 7.
    const before = [...wildCard, pick(7, 'AFC-1'), pick(8, 'AFC-5'), pick(11, 'AFC-5')];
    expect(resolveBracketPicks(nflPlayoff(), before, NFL_SEEDS).stranded).toEqual([]);

    const after = before.map((each) => (each.sportEventRoundMatchId === 'm1' ? pick(1, 'AFC-2') : each));
    const resolved = resolveBracketPicks(nflPlayoff(), after, NFL_SEEDS);

    expect(sidesOf(resolved, 7)).toEqual({ home: 'AFC-1', away: 'AFC-5' });
    expect(sidesOf(resolved, 8)).toEqual({ home: 'AFC-2', away: 'AFC-3' });
    expect(sidesOf(resolved, 11)).toEqual({ home: 'AFC-1', away: null });
    expect(ids(resolved.stranded)).toEqual(['m8', 'm11']);
  });

  it('pairs by the entry\'s picks, not the Divisional games the admin placed from the real results', () => {
    const placed = withResults(nflPlayoff(), new Map([
      [1, { winner: HOME }], [2, { winner: HOME }], [3, { winner: HOME }],
      [4, { winner: HOME }], [5, { winner: HOME }], [6, { winner: HOME }],
    ])).map((match) => (match.matchNumber === 7 ? withHomeAway(match, { awaySportEventParticipantId: 'AFC-4' })
      : match.matchNumber === 8 ? withHomeAway(match, { homeSportEventParticipantId: 'AFC-2', awaySportEventParticipantId: 'AFC-3' })
        : match));
    const resolved = resolveBracketPicks(placed, wildCard, NFL_SEEDS);

    expect(sidesOf(resolved, 7)).toEqual({ home: 'AFC-1', away: 'AFC-7' });
    expect(sidesOf(resolved, 8)).toEqual({ home: 'AFC-3', away: 'AFC-5' });
  });
});

describe('resolveBracketPicks — a third-place game, played by the semifinals\' losers', () => {
  const quarterfinalPicks = [pick(1, 'T1'), pick(2, 'T5'), pick(3, 'T2'), pick(4, 'T6')];

  it('offers the third-place game the team the entry picked to lose each semifinal, on the side that semifinal\'s loser goes to, whatever the round the knockout starts in', () => {
    const fromQuarterfinals = resolveBracketPicks(thirdPlaceBracket(), [...quarterfinalPicks, pick(5, 'T5'), pick(6, 'T2')], EIGHT_SEEDS);
    const fromSemifinals = resolveBracketPicks(thirdPlaceBracket(false), [pick(5, 'T1'), pick(6, 'T3')], EIGHT_SEEDS);

    expect(sidesOf(fromQuarterfinals, 7)).toEqual({ home: 'T1', away: 'T6' });
    expect(sidesOf(fromQuarterfinals, 8)).toEqual({ home: 'T5', away: 'T2' });
    expect(sidesOf(fromSemifinals, 7)).toEqual({ home: 'T4', away: 'T2' });
    expect(sidesOf(fromSemifinals, 8)).toEqual({ home: 'T1', away: 'T3' });
  });

  it('leaves a third-place side open until its semifinal is picked, and fills the other', () => {
    const resolved = resolveBracketPicks(thirdPlaceBracket(), [...quarterfinalPicks, pick(5, 'T5')], EIGHT_SEEDS);

    expect(sidesOf(resolved, 7)).toEqual({ home: 'T1', away: null });
  });

  it('keeps a third-place pick of a predicted semifinal loser, and strands it once the entry picks that team to win its semifinal instead', () => {
    const bracket = thirdPlaceBracket();
    const picked = resolveBracketPicks(bracket, [...quarterfinalPicks, pick(5, 'T5'), pick(6, 'T2'), pick(7, 'T1'), pick(8, 'T2')], EIGHT_SEEDS);
    const changed = resolveBracketPicks(bracket, [...quarterfinalPicks, pick(5, 'T1'), pick(6, 'T2'), pick(7, 'T1'), pick(8, 'T2')], EIGHT_SEEDS);

    expect(ids(picked.stranded)).toEqual([]);
    expect(ids(picked.kept)).toContain('m7');
    expect(ids(changed.stranded)).toEqual(['m7']);
    expect(sidesOf(changed, 7)).toEqual({ home: 'T5', away: 'T6' });
  });

  it('finds nothing wrong with a bracket whose third-place game is fed by its semifinals\' losers', () => {
    expect(findBracketProblem(thirdPlaceBracket(), EIGHT_SEEDS)).toBeNull();
    expect(findBracketProblem(thirdPlaceBracket(false), EIGHT_SEEDS)).toBeNull();
  });
});

describe('resolveBracketPicks — byes into the semifinals beside a third-place game', () => {
  // T1 and T2 enter at the semifinals; the semifinals' losers play for third.
  const byesAndThirdPlace = () => bracketMatches('event-byes-third-place', [
    { matchNumber: 1, round: 1, home: 'T4', away: 'T5', advancesTo: { matchNumber: 3, side: AWAY } },
    { matchNumber: 2, round: 1, home: 'T3', away: 'T6', advancesTo: { matchNumber: 4, side: AWAY } },
    { matchNumber: 3, round: 2, home: 'T1', away: null, advancesTo: { matchNumber: 6, side: HOME }, loserAdvancesTo: { matchNumber: 5, side: HOME } },
    { matchNumber: 4, round: 2, home: 'T2', away: null, advancesTo: { matchNumber: 6, side: AWAY }, loserAdvancesTo: { matchNumber: 5, side: AWAY } },
    { matchNumber: 5, round: 3, home: null, away: null },
    { matchNumber: 6, round: 4, home: null, away: null },
  ], (round) => roundSlot(round === 1 ? SlotKind.QUARTERFINAL : round === 2 ? SlotKind.SEMIFINAL : round === 3 ? SlotKind.THIRD_PLACE : SlotKind.FINAL));

  it('puts a team on a bye on its semifinal side, which no game\'s loser is sent to', () => {
    const resolved = resolveBracketPicks(byesAndThirdPlace(), [pick(1, 'T4'), pick(2, 'T3')], EIGHT_SEEDS);

    expect(sidesOf(resolved, 3)).toEqual({ home: 'T1', away: 'T4' });
    expect(sidesOf(resolved, 4)).toEqual({ home: 'T2', away: 'T3' });
  });
});

describe('scoreBracketPicks — a third-place game', () => {
  // 1, 2 and 4 points for a correct pick in the quarterfinals, semifinals and final; the third-place game is no round.
  const SETTINGS: KnockoutRoundPointsSettings = { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 };
  const picks = [pick(1, 'T1'), pick(2, 'T5'), pick(3, 'T2'), pick(4, 'T6'), pick(5, 'T5'), pick(6, 'T2'), pick(7, 'T1'), pick(8, 'T2')];
  const quarterfinals: Array<[number, GameResult]> = [[1, { winner: HOME }], [2, { winner: AWAY }], [3, { winner: HOME }], [4, { winner: AWAY }]];
  // T5 beats T1 and T2 beats T6, as the entry picked: T1 and T6 go to the third-place game.
  const semifinals: Array<[number, GameResult]> = [[5, { home: 'T1', away: 'T5', winner: AWAY }], [6, { home: 'T2', away: 'T6', winner: HOME }]];
  const outcomeOf = (bracket: ReturnType<typeof thirdPlaceBracket>, matchNumber: number) => scoreBracketPicks(bracket, picks, EIGHT_SEEDS, SETTINGS).picks.get(`m${matchNumber}`)?.outcome;

  it('leaves a third-place pick of a semifinal loser pending until that game is played, then scores it', () => {
    const afterSemifinals = withResults(thirdPlaceBracket(), new Map([...quarterfinals, ...semifinals]));
    const afterThirdPlace = withResults(thirdPlaceBracket(), new Map<number, GameResult>([...quarterfinals, ...semifinals, [7, { home: 'T1', away: 'T6', winner: HOME }]]));
    const lostThirdPlace = withResults(thirdPlaceBracket(), new Map<number, GameResult>([...quarterfinals, ...semifinals, [7, { home: 'T1', away: 'T6', winner: AWAY }]]));

    expect(outcomeOf(afterSemifinals, 7)).toBe(PickOutcome.PENDING);
    expect(outcomeOf(afterThirdPlace, 7)).toBe(PickOutcome.CORRECT);
    expect(outcomeOf(lostThirdPlace, 7)).toBe(PickOutcome.BUSTED);
  });

  it('busts a third-place pick once its team wins its semifinal or goes out before it, since neither plays that game', () => {
    const wonSemifinal = withResults(thirdPlaceBracket(), new Map<number, GameResult>([...quarterfinals, [5, { home: 'T1', away: 'T5', winner: HOME }]]));
    const outEarly = withResults(thirdPlaceBracket(), new Map([[1, { winner: AWAY }]]));

    expect(outcomeOf(wonSemifinal, 7)).toBe(PickOutcome.BUSTED);
    expect(outcomeOf(outEarly, 7)).toBe(PickOutcome.BUSTED);
  });

  it('keeps a wrong semifinal pick busted after its team also loses the third-place game', () => {
    const played = withResults(thirdPlaceBracket(), new Map<number, GameResult>([...quarterfinals, [5, { home: 'T1', away: 'T5', winner: HOME }], [6, { home: 'T2', away: 'T6', winner: HOME }], [7, { home: 'T5', away: 'T6', winner: AWAY }]]));

    expect(outcomeOf(played, 5)).toBe(PickOutcome.BUSTED);
  });
});

describe('scoreBracketPicks — round values beside a third-place game', () => {
  const SETTINGS: KnockoutRoundPointsSettings = { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 };
  const picks = [pick(1, 'T1'), pick(2, 'T5'), pick(3, 'T2'), pick(4, 'T6'), pick(5, 'T5'), pick(6, 'T2'), pick(7, 'T1'), pick(8, 'T2')];
  const played = new Map<number, GameResult>([
    [1, { winner: HOME }], [2, { winner: AWAY }], [3, { winner: HOME }], [4, { winner: AWAY }],
    [5, { home: 'T1', away: 'T5', winner: AWAY }], [6, { home: 'T2', away: 'T6', winner: HOME }],
    [7, { home: 'T1', away: 'T6', winner: HOME }], [8, { home: 'T5', away: 'T2', winner: AWAY }],
  ]);

  it('scores the final the last knockout round value, the third-place game taking no round of its own', () => {
    const score = scoreBracketPicks(withResults(thirdPlaceBracket(), played), picks, EIGHT_SEEDS, SETTINGS);

    expect(score.picks.get('m5')).toEqual({ outcome: PickOutcome.CORRECT, points: 2 });
    expect(score.picks.get('m8')).toEqual({ outcome: PickOutcome.CORRECT, points: 4 });
  });

  it('scores a correct third-place pick what a pick of the round that sends its losers there scores', () => {
    const score = scoreBracketPicks(withResults(thirdPlaceBracket(), played), picks, EIGHT_SEEDS, SETTINGS);

    expect(score.picks.get('m7')).toEqual({ outcome: PickOutcome.CORRECT, points: 2 });
    // Four quarterfinals at 1, two semifinals at 2, the third-place game at 2 and the final at 4.
    expect(score.points).toBe(14);
  });

  it('counts an unplayed third-place pick in the most the entry can still score at the same value', () => {
    const score = scoreBracketPicks(thirdPlaceBracket(), picks, EIGHT_SEEDS, SETTINGS);

    expect(score.maxPossiblePoints).toBe(14);
  });
});

describe('findKnockoutProblem (#2225, #3722)', () => {
  /** A season's bowl games: one round of games on one TOURNAMENT slot, none leading to another. */
  const bowls = () => bracketMatches('event-bowls', [
    { matchNumber: 1, round: 1, home: 'T1', away: 'T2' },
    { matchNumber: 2, round: 1, home: 'T3', away: 'T4' },
    { matchNumber: 3, round: 1, home: 'T5', away: 'T6' },
  ], () => roundSlot(SlotKind.TOURNAMENT));

  it('lets knockout round points score a slate of one-off games, each its own final, though they form no bracket', () => {
    expect(findBracketProblem(bowls(), EIGHT_SEEDS)).toBe('its final has 0 games, not one');
    expect(findKnockoutProblem(bowls())).toBeNull();
  });

  it('lets them score a bracket, as before', () => {
    expect(findKnockoutProblem(eightTeamBracket())).toBeNull();
  });

  it('refuses a regular-season week, played by pick\'em and survivor rather than a round reached, and an event with no rounds', () => {
    const week = bracketMatches('event-week', [
      { matchNumber: 1, round: 1, home: 'T1', away: 'T2' },
      { matchNumber: 2, round: 1, home: 'T3', away: 'T4' },
    ], () => weekRoundSlot(1));

    expect(findKnockoutProblem(week)).toBe('it plays no knockout round');
    expect(findKnockoutProblem([])).toBe('it plays no knockout round');
  });

  it('lets them score a fed draw whose games no link joins, each game in the round the feed states: a Slam draw of one slot over several rounds, and a knockout\'s first round placed before its later rounds', () => {
    const draw = bracketMatches('event-draw', [
      { matchNumber: 1, round: 1, home: 'T1', away: 'T2' },
      { matchNumber: 2, round: 1, home: 'T3', away: 'T4' },
      { matchNumber: 1, round: 2, home: 'T1', away: 'T4' },
    ], () => roundSlot(SlotKind.TOURNAMENT));
    const firstRound = bracketMatches('event-first-round', [
      { matchNumber: 1, round: 1, home: 'T1', away: 'T8' },
      { matchNumber: 2, round: 1, home: 'T4', away: 'T5' },
    ], () => roundSlot(SlotKind.QUARTERFINAL));

    expect(findBracketProblem(draw, EIGHT_SEEDS)).toBe('its final has 0 games, not one');
    expect(findKnockoutProblem(draw)).toBeNull();
    expect(findKnockoutProblem(firstRound)).toBeNull();
  });

  /** A soccer tournament's rounds: three group matchdays, then a semifinal, a third-place play-off and the final. */
  const tournamentRounds = [
    { slot: weekRoundSlot(1) }, { slot: weekRoundSlot(2) }, { slot: weekRoundSlot(3) },
    { slot: roundSlot(SlotKind.SEMIFINAL) }, { slot: roundSlot(SlotKind.THIRD_PLACE) }, { slot: roundSlot(SlotKind.FINAL) },
  ];
  const groupGames = () => bracketMatches('event-tournament', [
    { matchNumber: 1, round: 1, home: 'T1', away: 'T2' },
    { matchNumber: 2, round: 2, home: 'T3', away: 'T4' },
    { matchNumber: 3, round: 3, home: 'T1', away: 'T4' },
  ], (round) => weekRoundSlot(round));

  it('lets knockout round points score a tournament before its knockout games are placed, by its rounds; its group games alone play none', () => {
    expect(findKnockoutProblem(tournamentRounds)).toBeNull();
    expect(findKnockoutProblem(groupGames())).toBe('it plays no knockout round');
  });

  it('lets them score a tournament\'s placed knockout games, linked or not', () => {
    const unlinked = bracketMatches('event-tournament', [
      { matchNumber: 4, round: 4, home: 'T1', away: 'T2' },
      { matchNumber: 6, round: 6, home: null, away: null },
    ], (round) => round === 4 ? roundSlot(SlotKind.SEMIFINAL) : roundSlot(SlotKind.FINAL));

    expect(findKnockoutProblem([...groupGames(), ...unlinked])).toBeNull();
  });
});

describe('an event\'s knockout games (#2241)', () => {
  it('keeps the games of its knockout rounds, and leaves out a group matchday\'s and the third-place play-off\'s', () => {
    const games = bracketMatches('event-cup', [
      { matchNumber: 1, round: 1, home: 'T1', away: 'T2' },
      { matchNumber: 2, round: 2, home: 'T3', away: 'T4' },
      { matchNumber: 3, round: 3, home: 'T5', away: 'T6' },
      { matchNumber: 4, round: 4, home: 'T7', away: 'T8' },
    ], (round) => roundSlot(round === 1 ? SlotKind.WEEK : round === 2 ? SlotKind.SEMIFINAL : round === 3 ? SlotKind.THIRD_PLACE : SlotKind.FINAL));

    expect(knockoutGames(games).map((game) => game.id)).toEqual(['m2', 'm4']);
  });
});

describe('findBracketProblem', () => {
  it('finds nothing in a fixed-link bracket, a bracket with byes, or a reseeded NFL playoff', () => {
    expect(findBracketProblem(eightTeamBracket(), EIGHT_SEEDS)).toBeNull();
    expect(findBracketProblem(sixTeamByeBracket(), EIGHT_SEEDS)).toBeNull();
    expect(findBracketProblem(nflPlayoff(), NFL_SEEDS)).toBeNull();
  });

  it('refuses an event with no games', () => {
    expect(findBracketProblem([], EIGHT_SEEDS)).toBe('it has no games');
  });

  it('refuses a bracket with no game in its FINAL slot, so its last round of two games is no final (#2006)', () => {
    const noFinal = eightTeamBracket().filter((match) => match.roundNumber < 3);

    expect(findBracketProblem(noFinal, EIGHT_SEEDS)).toBe('its final has 0 games, not one');
  });

  it('refuses a first-round game with a team still to be decided', () => {
    const bracket = eightTeamBracket().map((match) => (match.matchNumber === 3 ? withHomeAway(match, { awaySportEventParticipantId: null }) : match));

    expect(findBracketProblem(bracket, EIGHT_SEEDS)).toBe('game 3 of round 1 has a team that no pick can decide');
  });

  it('refuses a later game that no earlier game leads to', () => {
    const bracket = bracketMatches('event-orphan', [
      { matchNumber: 1, round: 1, home: 'T1', away: 'T4', advancesTo: { matchNumber: 3, side: HOME } },
      { matchNumber: 2, round: 1, home: 'T2', away: 'T3', advancesTo: { matchNumber: 3, side: AWAY } },
      { matchNumber: 3, round: 2, home: null, away: null, advancesTo: { matchNumber: 5, side: HOME } },
      { matchNumber: 4, round: 2, home: null, away: null, advancesTo: { matchNumber: 5, side: AWAY } },
      { matchNumber: 5, round: 3, home: null, away: null },
    ]);

    expect(findBracketProblem(bracket, EIGHT_SEEDS)).toBe('game 4 of round 2 has a team that no pick can decide');
  });
});

describe('scoreBracketPicks', () => {
  // 1, 2 and 4 points for a correct pick in rounds 1 to 3.
  const NO_BONUS: KnockoutRoundPointsSettings = { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 };
  const SEED_BONUS: KnockoutRoundPointsSettings = { ...NO_BONUS, upsetBonusPerSeed: 1 };
  // Round 1: T1 and T3 win at home; T5 beats T4 and T7 beats T2, both upsets. Round 2 still to play.
  const afterRoundOne = withResults(eightTeamBracket(), new Map([
    [1, { winner: HOME }], [2, { winner: AWAY }], [3, { winner: AWAY }], [4, { winner: HOME }],
  ]));
  const picks = [pick(1, 'T1'), pick(2, 'T5'), pick(3, 'T2'), pick(4, 'T3'), pick(5, 'T1'), pick(6, 'T2'), pick(7, 'T2')];

  it('scores each correct pick its round\'s points, busts every pick on a team that is out, and leaves the rest pending', () => {
    const score = scoreBracketPicks(afterRoundOne, picks, EIGHT_SEEDS, NO_BONUS);

    expect(Object.fromEntries(score.picks)).toEqual({
      m1: { outcome: PickOutcome.CORRECT, points: 1 },
      m2: { outcome: PickOutcome.CORRECT, points: 1 },
      m3: { outcome: PickOutcome.BUSTED, points: 0 },
      m4: { outcome: PickOutcome.CORRECT, points: 1 },
      m5: { outcome: PickOutcome.PENDING, points: null },
      m6: { outcome: PickOutcome.BUSTED, points: 0 },
      m7: { outcome: PickOutcome.BUSTED, points: 0 },
    });
    expect(score.points).toBe(3);
    expect(score.correctPickCount).toBe(3);
    expect(score.decidedPickCount).toBe(6);
  });

  it('adds the round value of every pending pick to the points for the most the entry can still reach', () => {
    const score = scoreBracketPicks(afterRoundOne, picks, EIGHT_SEEDS, NO_BONUS);

    // 3 points so far, and only T1 in game 5 (worth 2) can still come true.
    expect(score.maxPossiblePoints).toBe(5);
  });

  it('adds the seed difference to a correct upset pick under the seed-difference bonus', () => {
    const score = scoreBracketPicks(afterRoundOne, picks, EIGHT_SEEDS, SEED_BONUS);

    // T5 over T4: 1 for the round plus 1 for the seed difference.
    expect(score.picks.get('m2')).toEqual({ outcome: PickOutcome.CORRECT, points: 2 });
    expect(score.points).toBe(4);
    expect(score.maxPossiblePoints).toBe(6);
  });

  it('shrinks the most possible as later rounds are played, until it equals the points', () => {
    const allPending = scoreBracketPicks(eightTeamBracket(), picks, EIGHT_SEEDS, NO_BONUS);
    expect(allPending).toMatchObject({ points: 0, maxPossiblePoints: 1 * 4 + 2 * 2 + 4, decidedPickCount: 0 });

    const finished = withResults(afterRoundOne, new Map([
      [5, { home: 'T1', away: 'T5', winner: HOME }],
      [6, { home: 'T7', away: 'T3', winner: AWAY }],
      [7, { home: 'T1', away: 'T3', winner: HOME, homeScore: 70, awayScore: 64 }],
    ]));
    const score = scoreBracketPicks(finished, picks, EIGHT_SEEDS, NO_BONUS);
    expect(score).toMatchObject({ points: 5, maxPossiblePoints: 5, correctPickCount: 4, decidedPickCount: 7 });
  });

  it('counts a pick correct when its team wins a game of that round in another game than the entry predicted', () => {
    // The entry's Wild Card picks send AFC-5 to game 7; the real reseeding put it in game 8, which it won.
    const realResults = withResults(nflPlayoff(), new Map([
      [1, { winner: AWAY }], [2, { winner: HOME }], [3, { winner: AWAY }],
      [7, { home: 'AFC-1', away: 'AFC-7', winner: HOME }],
      [8, { home: 'AFC-3', away: 'AFC-5', winner: AWAY }],
    ]));
    const score = scoreBracketPicks(realResults, [pick(7, 'AFC-5')], NFL_SEEDS, { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 });

    expect(score.picks.get('m7')).toEqual({ outcome: PickOutcome.CORRECT, points: 2 });
  });

  it('keeps a pick on a team that won its earlier rounds pending until it loses', () => {
    const played = withResults(afterRoundOne, new Map([[5, { home: 'T1', away: 'T5', winner: AWAY }]]));
    const score = scoreBracketPicks(played, [pick(1, 'T1'), pick(7, 'T5')], EIGHT_SEEDS, NO_BONUS);

    expect(score.picks.get('m1')).toEqual({ outcome: PickOutcome.CORRECT, points: 1 });
    expect(score.picks.get('m7')).toEqual({ outcome: PickOutcome.PENDING, points: null });
  });

  it('counts an unseeded winner as the field\'s worst seed for the upset bonus', () => {
    const seeds = knockoutSeeds([{ id: 'T1', seedNumber: 1 }, { id: 'T8', seedNumber: 8 }, { id: 'X' }]);
    const bracket = bracketMatches('event-unseeded', [{ matchNumber: 1, round: 1, home: 'T1', away: 'X' }]);
    const score = scoreBracketPicks(withResults(bracket, new Map([[1, { winner: AWAY }]])), [pick(1, 'X')], seeds, {
      pointsPerWin: 1, roundMultiplier: 1, upsetBonusPerSeed: 2,
    });

    expect(seeds.get('X')).toBe(8);
    expect(score.points).toBe(1 + (8 - 1) * 2);
  });
});

describe('scoreBracketPicks — a field with byes', () => {
  const SETTINGS: KnockoutRoundPointsSettings = { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 };

  it('scores a pick of a bye team only for the game it was picked to win: the bye itself earns the entry nothing', () => {
    // Round 1: T4 and T3 win; round 2: T1 (on a bye) beats T4, T3 beats T2 (on a bye).
    const played = withResults(sixTeamByeBracket(), new Map([
      [1, { winner: HOME }], [2, { winner: HOME }],
      [3, { away: 'T4', winner: HOME }], [4, { away: 'T3', winner: AWAY }],
    ]));
    const picks = [pick(1, 'T4'), pick(2, 'T3'), pick(3, 'T1'), pick(4, 'T2')];

    const score = scoreBracketPicks(played, picks, EIGHT_SEEDS, SETTINGS);

    expect(Object.fromEntries(score.picks)).toEqual({
      m1: { outcome: PickOutcome.CORRECT, points: 1 },
      m2: { outcome: PickOutcome.CORRECT, points: 1 },
      m3: { outcome: PickOutcome.CORRECT, points: 2 },
      m4: { outcome: PickOutcome.BUSTED, points: 0 },
    });
    expect(score.points).toBe(4);
  });
});

describe('scoreBracketPicks — edges', () => {
  const ONE_ROUND: KnockoutRoundPointsSettings = { pointsPerWin: 1, roundMultiplier: 1, upsetBonusPerSeed: 1 };

  it('ignores a pick on a game the bracket does not have', () => {
    const score = scoreBracketPicks(eightTeamBracket(), [pick(99, 'T1')], EIGHT_SEEDS, ONE_ROUND);

    expect(score).toMatchObject({ points: 0, maxPossiblePoints: 0, decidedPickCount: 0 });
    expect(score.picks.size).toBe(0);
  });

  it('scores a correct pick in a later round the same as round 1 under a multiplier of 1, and adds no upset bonus without seeds', () => {
    const played = withResults(eightTeamBracket(), new Map([[1, { winner: AWAY }], [5, { home: 'T8', away: 'T4', winner: HOME }]]));

    const score = scoreBracketPicks(played, [pick(1, 'T8'), pick(5, 'T8')], new Map(), ONE_ROUND);

    expect(score.picks.get('m1')).toEqual({ outcome: PickOutcome.CORRECT, points: 1 });
    expect(score.picks.get('m5')).toEqual({ outcome: PickOutcome.CORRECT, points: 1 });
  });

  it('scores a walkover win over an empty side its round value with no upset bonus, and busts a team that lost a result to an empty side', () => {
    const bracket = bracketMatches('event-walkover', [
      { matchNumber: 1, round: 1, home: 'T8', away: null },
      { matchNumber: 2, round: 1, home: 'T2', away: null },
    ]);
    const played = withResults(bracket, new Map([[1, { winner: HOME }], [2, { winner: AWAY }]]));

    const score = scoreBracketPicks(played, [pick(1, 'T8'), pick(2, 'T2')], EIGHT_SEEDS, ONE_ROUND);

    expect(score.picks.get('m1')).toEqual({ outcome: PickOutcome.CORRECT, points: 1 });
    expect(score.picks.get('m2')).toEqual({ outcome: PickOutcome.BUSTED, points: 0 });
  });
});

describe('finalTotalPoints', () => {
  it('is null until the final is played, then both teams\' points together', () => {
    expect(finalTotalPoints(eightTeamBracket())).toBeNull();
    const played = withResults(eightTeamBracket(), new Map([[7, { home: 'T1', away: 'T2', winner: HOME, homeScore: 71, awayScore: 65 }]]));
    expect(finalTotalPoints(played)).toBe(136);
  });
});

describe('rankPredictionStandings', () => {
  const standing = (entryId: string, points: number, tiebreakerValue: number | null) => ({ entryId, points, tiebreakerValue });
  const places = (...args: Parameters<typeof rankPredictionStandings>) =>
    rankPredictionStandings(...args).map(({ entryId, position, displayPosition }) => ({ entryId, position, displayPosition }));

  it('hands each standing back whole, with its place added', () => {
    expect(rankPredictionStandings([{ ...standing('a', 3, null), note: 'kept' }], null)).toEqual([
      { entryId: 'a', points: 3, tiebreakerValue: null, note: 'kept', position: 1, displayPosition: '1' },
    ]);
  });

  it('ranks by points, most first, sharing a place between entries level on points while the final is unplayed', () => {
    expect(places([standing('b', 7, 140), standing('a', 10, 100), standing('c', 7, 155)], null)).toEqual([
      { entryId: 'a', position: 1, displayPosition: '1' },
      { entryId: 'b', position: 2, displayPosition: 'T2' },
      { entryId: 'c', position: 2, displayPosition: 'T2' },
    ]);
  });

  it('puts the entry whose tiebreaker is closest to the final\'s total first among entries level on points', () => {
    expect(places([standing('b', 7, 140), standing('a', 10, 100), standing('c', 7, 155)], 150)).toEqual([
      { entryId: 'a', position: 1, displayPosition: '1' },
      { entryId: 'c', position: 2, displayPosition: '2' },
      { entryId: 'b', position: 3, displayPosition: '3' },
    ]);
  });

  it('never lets a closer tiebreaker lift an entry above one with more points', () => {
    expect(places([standing('close', 6, 150), standing('far', 7, 10)], 150).map((rank) => rank.entryId)).toEqual(['far', 'close']);
  });

  it('ranks an entry with no tiebreaker after the level entries that gave one', () => {
    expect(places([standing('none', 7, null), standing('far', 7, 300)], 150)).toEqual([
      { entryId: 'far', position: 1, displayPosition: '1' },
      { entryId: 'none', position: 2, displayPosition: '2' },
    ]);
  });

  it('shares a place between entries whose tiebreakers are equally close, over and under', () => {
    expect(places([standing('under', 7, 145), standing('over', 7, 155), standing('last', 2, 150)], 150)).toEqual([
      { entryId: 'under', position: 1, displayPosition: 'T1' },
      { entryId: 'over', position: 1, displayPosition: 'T1' },
      { entryId: 'last', position: 3, displayPosition: '3' },
    ]);
  });
});

/** A contest covering every round: every slot definition the bracket's games play. */
const everySlotOf = (bracket: ReadonlyArray<{ slot: { slotDefinitionId: string } }>) => ({ slotDefinitionIds: [...new Set(bracket.map((match) => match.slot.slotDefinitionId))] });

describe('contestCoveredGames', () => {
  it('picks every game of the event but a cancelled one, for a contest covering every round', () => {
    const gameIds = (games: ReadonlyArray<{ id: string }>) => games.map((each) => each.id);
    expect(gameIds(contestCoveredGames(eightTeamBracket(), everySlotOf(eightTeamBracket())))).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7']);
    const cancelled = eightTeamBracket().map((match) => (match.matchNumber === 6 ? { ...match, status: MatchStatus.CANCELLED } : match));
    expect(gameIds(contestCoveredGames(cancelled, everySlotOf(cancelled)))).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm7']);
  });
});

describe('a bracket over the rounds its contest covers, the play-in left out (#2014)', () => {
  // The play-in is the event's round 1 (#2184): P1 and P2 play for the place against T1 in round
  // 2, the first round the contest covers.
  const playInBracket = () => bracketMatches('event-play-in', [
    { matchNumber: 1, round: 1, home: 'P1', away: 'P2', advancesTo: { matchNumber: 2, side: AWAY } },
    { matchNumber: 2, round: 2, home: 'T1', away: null, advancesTo: { matchNumber: 4, side: HOME } },
    { matchNumber: 3, round: 2, home: 'T2', away: 'T3', advancesTo: { matchNumber: 4, side: AWAY } },
    { matchNumber: 4, round: 3, home: null, away: null },
  ]);
  const coveringRoundsFrom = (bracket: ReturnType<typeof playInBracket>, firstRound: number) => ({
    slotDefinitionIds: [...new Set(bracket.filter((match) => match.roundNumber >= firstRound).map((match) => match.slot.slotDefinitionId))],
  });

  it('asks no pick of a play-in game the contest does not cover', () => {
    const bracket = playInBracket();

    expect(contestCoveredGames(bracket, coveringRoundsFrom(bracket, 2)).map((game) => game.id)).toEqual(['m2', 'm3', 'm4']);
  });

  it('scores a pick in the first covered round at the first round value, and the final at the second', () => {
    const results = withResults(playInBracket(), new Map([
      [1, { winner: HOME }],
      [2, { away: 'P1', winner: HOME }],
      [3, { winner: HOME }],
      [4, { home: 'T1', away: 'T2', winner: HOME }],
    ]));
    const games = contestCoveredGames(results, coveringRoundsFrom(results, 2));
    const settings: KnockoutRoundPointsSettings = { pointsPerWin: 1, roundMultiplier: 4, upsetBonusPerSeed: 0 };

    const score = scoreBracketPicks(games, [pick(2, 'T1'), pick(3, 'T2'), pick(4, 'T1')], new Map(), settings);

    expect(score).toMatchObject({ points: 6, maxPossiblePoints: 6, correctPickCount: 3 });
  });
});

describe('a team withdrawn after the draw and replaced in its first-round game (#704)', () => {
  const NO_BONUS: KnockoutRoundPointsSettings = { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 };
  // T8 withdrew before game 1, and LL took its place against T1.
  const replaced = eightTeamBracket().map((match) => (match.matchNumber === 1 ? withHomeAway(match, { awaySportEventParticipantId: 'LL' }) : match));
  const withdrawn = new Set(['T8']);
  const picks = [pick(1, 'T8'), pick(2, 'T4'), pick(5, 'T8'), pick(7, 'T8')];

  it('keeps a pick of the withdrawn team made before, and the later picks that followed from it, rather than stranding them', () => {
    const resolved = resolveBracketPicks(replaced, picks, EIGHT_SEEDS, withdrawn);

    expect(ids(resolved.kept)).toEqual(['m1', 'm2', 'm5', 'm7']);
    expect(sidesOf(resolved, 5)).toEqual({ home: 'T8', away: 'T4' });
    expect(sidesOf(resolved, 1)).toEqual({ home: 'T1', away: 'LL' });
  });

  it('strands the same picks when nobody is withdrawn, as a pick of a team not in its game always is', () => {
    expect(ids(resolveBracketPicks(replaced, picks, EIGHT_SEEDS).stranded)).toEqual(['m1', 'm5', 'm7']);
  });

  it('busts every pick of the withdrawn team as a first-round loss before game 1 is played, and leaves the others pending', () => {
    const score = scoreBracketPicks(replaced, picks, EIGHT_SEEDS, NO_BONUS, withdrawn);

    expect(Object.fromEntries(score.picks)).toEqual({
      m1: { outcome: PickOutcome.BUSTED, points: 0 },
      m2: { outcome: PickOutcome.PENDING, points: null },
      m5: { outcome: PickOutcome.BUSTED, points: 0 },
      m7: { outcome: PickOutcome.BUSTED, points: 0 },
    });
    expect(score.maxPossiblePoints).toBe(1);
  });

  it('carries a withdrawn team the entry picked into a reseeded round, so its later picks stand rather than being stranded and cleared', () => {
    // AFC-7 withdrew before Wild Card game 1, and LL took its place against AFC-2.
    const reseeded = nflPlayoff().map((match) => (match.matchNumber === 1 ? withHomeAway(match, { awaySportEventParticipantId: 'LL' }) : match));
    const wildCard = [pick(1, 'AFC-7'), pick(2, 'AFC-3'), pick(3, 'AFC-5'), pick(4, 'NFC-2'), pick(5, 'NFC-3'), pick(6, 'NFC-4'), pick(7, 'AFC-7')];

    const resolved = resolveBracketPicks(reseeded, wildCard, NFL_SEEDS, new Set(['AFC-7']));

    expect(sidesOf(resolved, 7)).toEqual({ home: 'AFC-1', away: 'AFC-7' });
    expect(ids(resolved.kept)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7']);
    expect(resolved.stranded).toEqual([]);
  });
});

describe('withdrawnRowIds — which field rows count as withdrawn after the draw (#704)', () => {
  // T8 withdrew, and LL took its place in game 1.
  const bracket = eightTeamBracket().map((match) => (match.matchNumber === 1 ? withHomeAway(match, { awaySportEventParticipantId: 'LL' }) : match));

  it('counts a row inactive as WITHDRAWN that no game names any more, the one a replacement took the place of', () => {
    expect(withdrawnRowIds([{ id: 'T8', status: SportEventParticipantStatus.WITHDRAWN }], bracket)).toEqual(new Set(['T8']));
  });

  it('does not count a row made inactive in the field grid while a game still names it, so it stays in its game', () => {
    expect(withdrawnRowIds([{ id: 'T1', status: SportEventParticipantStatus.WITHDRAWN }], bracket)).toEqual(new Set());
  });

  it('does not count a row inactive for another reason, such as eliminated', () => {
    expect(withdrawnRowIds([{ id: 'T8', status: SportEventParticipantStatus.ELIMINATED }], bracket)).toEqual(new Set());
  });
});

describe('a first-round side a play-in feeds, picked as its seat', () => {
  // Game 1's away side is fed by a play-in between two teams; its winner takes the seat's seed, 8.
  const SEAT = 'seat-8';
  const fedSeats: FedSeat[] = [{ seasonSeatId: SEAT, sportEventRoundMatchId: 'm1', sideNumber: AWAY_SIDE, seed: 8, seedGroupId: null, candidateParticipantIds: ['p-8a', 'p-8b'] }];
  const ROUND_POINTS: KnockoutRoundPointsSettings = { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 1 };
  // Before the play-in, game 1's away side holds no team.
  const unplayed = eightTeamBracket().map((match) => (match.matchNumber === 1 ? withHomeAway(match, { awaySportEventParticipantId: null }) : match));
  // After it, the winner (T8) is on that side.
  const played = eightTeamBracket();
  const seatPicks = [bracketSeatPick(1, SEAT), pick(2, 'T4'), pick(3, 'T2'), pick(4, 'T3'), bracketSeatPick(5, SEAT), pick(6, 'T2'), bracketSeatPick(7, SEAT)];

  it('offers the seat on its side before the play-in is played, and carries a seat pick through every later round', () => {
    const resolved = resolveBracketPicks(unplayed, seatPicks, EIGHT_SEEDS, new Set(), fedSeats);

    expect(sidesOf(resolved, 1)).toEqual({ home: 'T1', away: SEAT });
    // The seat is game 1's away side only: game 2's away side keeps its team.
    expect(sidesOf(resolved, 2)).toEqual({ home: 'T4', away: 'T5' });
    expect(sidesOf(resolved, 5)).toEqual({ home: SEAT, away: 'T4' });
    expect(sidesOf(resolved, 7)).toEqual({ home: SEAT, away: 'T2' });
    expect(ids(resolved.kept)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7']);
    expect(resolved.stranded).toEqual([]);
  });

  it('finds a bracket in the games after a play-in: a side the play-in feeds is decided by its seat, and the play-in\'s own games, one fed by another\'s loser, are no game of the bracket', () => {
    const [opener] = unplayed;
    const playInSlot = roundSlot(SlotKind.PLAY_IN);
    // The play-in's last-chance game: its side 1 is the seven-eight game's loser, still to be decided.
    // As the event stores them, each game's winner also advances to the first-round side its seat is on.
    const playIn = [
      { ...withHomeAway(opener, { homeSportEventParticipantId: 'p-8a', awaySportEventParticipantId: 'p-8b' }), id: 'pi-1', slot: playInSlot, advancesToMatchId: 'm1', advancesToSideNumber: AWAY_SIDE },
      { ...withHomeAway(opener, { homeSportEventParticipantId: null, awaySportEventParticipantId: 'p-9' }), id: 'pi-3', matchNumber: 3, slot: playInSlot, advancesToMatchId: 'm1', advancesToSideNumber: AWAY_SIDE },
    ];

    expect(findBracketProblem([...playIn, ...unplayed], EIGHT_SEEDS)).toBe('game 3 of round 1 has a team that no pick can decide');
    expect(findBracketProblem([...playIn, ...unplayed], EIGHT_SEEDS, [], fedSeats)).toBeNull();
  });

  it('judges a play-in like any other game when the event has no seats to say which side it feeds, its winner filling the side it advances to', () => {
    // Seeds 4 and 5 play in for the away side of the 1 seed's semi-final.
    const linked = bracketMatches('event-linked-play-in', [
      { matchNumber: 1, round: 1, home: 'T4', away: 'T5', advancesTo: { matchNumber: 2, side: MatchSide.AWAY } },
      { matchNumber: 2, round: 2, home: 'T1', away: null, advancesTo: { matchNumber: 4, side: MatchSide.HOME } },
      { matchNumber: 3, round: 2, home: 'T2', away: 'T3', advancesTo: { matchNumber: 4, side: MatchSide.AWAY } },
      { matchNumber: 4, round: 3, home: null, away: null },
    ], (round) => roundSlot(round === 1 ? SlotKind.PLAY_IN : round === 2 ? SlotKind.SEMIFINAL : SlotKind.FINAL));

    expect(findBracketProblem(linked, EIGHT_SEEDS)).toBeNull();
  });

  it('keeps offering the seat once a team has come through it, so a seat pick never changes meaning', () => {
    const resolved = resolveBracketPicks(played, seatPicks, EIGHT_SEEDS, new Set(), fedSeats);

    expect(sidesOf(resolved, 1)).toEqual({ home: 'T1', away: SEAT });
    expect(ids(resolved.kept)).toHaveLength(7);
  });

  it('strands a team pick of the team that came through, as that side is the seat\'s', () => {
    const resolved = resolveBracketPicks(played, [pick(1, 'T8')], EIGHT_SEEDS, new Set(), fedSeats);

    expect(ids(resolved.stranded)).toEqual(['m1']);
  });

  it('leaves a seat pick pending while the play-in is unplayed, and scores it as the team that came through once it is', () => {
    expect(scoreBracketPicks(unplayed, seatPicks, EIGHT_SEEDS, ROUND_POINTS, new Set(), fedSeats).picks.get('m1')).toEqual({ outcome: PickOutcome.PENDING, points: null });

    // T8, through the seat, beats T1: the seat pick is right, with the seat's seed's upset bonus (8 - 1).
    const upset = withResults(played, new Map([[1, { winner: AWAY }]]));
    expect(scoreBracketPicks(upset, seatPicks, EIGHT_SEEDS, ROUND_POINTS, new Set(), fedSeats).picks.get('m1')).toEqual({ outcome: PickOutcome.CORRECT, points: 8 });

    // T1 wins: the seat pick, and every later one on the seat, is busted.
    const favourite = withResults(played, new Map([[1, { winner: HOME }]]));
    const busted = scoreBracketPicks(favourite, seatPicks, EIGHT_SEEDS, ROUND_POINTS, new Set(), fedSeats).picks;
    expect([busted.get('m1')?.outcome, busted.get('m5')?.outcome, busted.get('m7')?.outcome]).toEqual([PickOutcome.BUSTED, PickOutcome.BUSTED, PickOutcome.BUSTED]);
  });
});

describe('the fed seats of an event and the team a pick means (10h.2f.2)', () => {
  const seat = (seatId: string, slotId: string, matchNumber: number | null, startingSideNumber: number | null, participantId: string | null = null): BracketSeat => ({
    seatId, slotId, seedGroupId: slotId === 'PI' ? null : 'region', seed: slotId === 'PI' ? null : 16, matchNumber, startingSideNumber, participantId, teamSetAt: null,
  });
  const link = (matchNumber: number, target: PlayInLink['target'], outcome: PlayInOutcome = PlayInOutcome.WINNER): PlayInLink => ({ slotId: 'PI', matchNumber, outcome, target });
  const toSeat = (seatId: string) => ({ kind: PlayInLinkTargetKind.SEAT, seatId }) as const;
  // Play-in 1 (teams a and b) feeds the 16 seat on game 1's side 2; play-in 2 has one team seated so far.
  const seats = [
    seat('pi-1-1', 'PI', 1, 1, 'a'), seat('pi-1-2', 'PI', 1, 2, 'b'), seat('pi-2-1', 'PI', 2, 1, 'c'), seat('pi-2-2', 'PI', 2, 2),
    seat('r1-16', 'R1', 1, 2), seat('r1-15', 'R1', 2, 2), seat('r1-14', 'R1', 3, 2), seat('r1-none', 'R1', null, null),
  ];
  const matches = [1, 2].map((matchNumber) => ({ id: `r1-m${String(matchNumber)}`, matchNumber, slot: { seasonSlotId: 'R1' } }) as Pick<SportEventRoundMatchResults, 'id' | 'matchNumber' | 'slot'>);

  it('finds each seat a play-in winner fills, on its stored match and side, with its seed and the teams seated behind it', () => {
    expect(fedSeatsOf({ seats, playInLinks: [link(1, toSeat('r1-16')), link(2, toSeat('r1-15'))] }, matches)).toEqual([
      { seasonSeatId: 'r1-16', sportEventRoundMatchId: 'r1-m1', sideNumber: 2, seed: 16, seedGroupId: 'region', candidateParticipantIds: ['a', 'b'] },
      { seasonSeatId: 'r1-15', sportEventRoundMatchId: 'r1-m2', sideNumber: 2, seed: 16, seedGroupId: 'region', candidateParticipantIds: ['c'] },
    ]);
  });

  it('finds none for an event with no seats, a loser link, a side link, an unknown seat, a seat starting in no match, or a seat whose match is not stored yet', () => {
    expect(fedSeatsOf(null, matches)).toEqual([]);
    expect(fedSeatsOf({ seats, playInLinks: [
      link(1, toSeat('r1-16'), PlayInOutcome.LOSER),
      link(1, { kind: PlayInLinkTargetKind.SIDE, matchNumber: 2, sideNumber: 2 }),
      link(2, toSeat('unknown')),
      link(2, toSeat('r1-none')),
      link(2, toSeat('r1-14')),
    ] }, matches)).toEqual([]);
  });

  it('finds none for a seat whose match number is stored only on another slot, or a seat with a match but no starting side', () => {
    const onPlayInSlot = { id: 'pi-m3', matchNumber: 3, slot: { seasonSlotId: 'PI' } } as Pick<SportEventRoundMatchResults, 'id' | 'matchNumber' | 'slot'>;

    expect(fedSeatsOf({ seats: [...seats, seat('r1-no-side', 'R1', 1, null)], playInLinks: [link(1, toSeat('r1-14')), link(2, toSeat('r1-no-side'))] }, [...matches, onPlayInSlot])).toEqual([]);
  });

  it('reads a pick naming a seat as that seat, one naming a team as that team, and refuses one naming neither', () => {
    expect(holderOf({ sportEventParticipantId: null, fedSeasonSeatId: 'r1-16' })).toEqual({ kind: PickHolderKind.FED_SEAT, seasonSeatId: 'r1-16' });
    expect(holderOf({ sportEventParticipantId: 'T1', fedSeasonSeatId: null })).toEqual({ kind: PickHolderKind.TEAM, participantId: 'T1' });
    expect(() => holderOf({ sportEventParticipantId: null, fedSeasonSeatId: null })).toThrow('neither a team nor a fed seat');
  });

  it('means the team on its own seat\'s side, among several fed seats', () => {
    const came = withHomeAway(eightTeamBracket()[0], { homeSportEventParticipantId: 'T1', awaySportEventParticipantId: 'T8' });
    const fed: FedSeat[] = [
      { seasonSeatId: 'r1-15', sportEventRoundMatchId: 'm2', sideNumber: AWAY_SIDE, seed: 15, seedGroupId: null, candidateParticipantIds: [] },
      { seasonSeatId: 'r1-16', sportEventRoundMatchId: came.id, sideNumber: AWAY_SIDE, seed: 16, seedGroupId: null, candidateParticipantIds: [] },
    ];

    expect(pickedTeamOf({ kind: PickHolderKind.FED_SEAT, seasonSeatId: 'r1-16' }, [came], fed)).toBe('T8');
  });

  it('means no team yet for a seat that is no fed seat of the bracket, or whose match is not in it', () => {
    const fed: FedSeat[] = [{ seasonSeatId: 'r1-16', sportEventRoundMatchId: 'gone', sideNumber: 2, seed: 16, seedGroupId: null, candidateParticipantIds: [] }];

    expect(pickedTeamOf({ kind: PickHolderKind.FED_SEAT, seasonSeatId: 'other' }, eightTeamBracket(), fed)).toBeNull();
    expect(pickedTeamOf({ kind: PickHolderKind.FED_SEAT, seasonSeatId: 'r1-16' }, eightTeamBracket(), fed)).toBeNull();
  });
});

describe('a game\'s real teams as predicted sides', () => {
  it('holds each side\'s team, and nothing on a side with no team yet', () => {
    const game = withHomeAway(eightTeamBracket()[0], { homeSportEventParticipantId: 'T1', awaySportEventParticipantId: null });

    expect(homeAndAwayOf(realSides(game))).toEqual({ home: 'T1', away: null });
    // Nothing on the empty side, not a team holder naming no team.
    expect([...realSides(game).values()]).toEqual(expect.arrayContaining([teamHolder('T1'), null]));
  });
});

describe('a bracket\'s games read in any order', () => {
  const SETTINGS: KnockoutRoundPointsSettings = { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 };
  const outcomes = (score: ReturnType<typeof scoreBracketPicks>) => Object.fromEntries([...score.picks].sort(([left], [right]) => left.localeCompare(right)));
  const resolvedAs = (resolved: ReturnType<typeof resolveBracketPicks>) => ({
    kept: ids(resolved.kept).sort(),
    stranded: ids(resolved.stranded).sort(),
    sides: [...resolved.sides.keys()].sort().map((matchId) => [matchId, homeAndAwayOf(resolved.sides.get(matchId))]),
  });

  it('resolves a fixed-link bracket\'s picks the same when its games are listed last round first', () => {
    const picks = [pick(1, 'T1'), pick(2, 'T5'), pick(3, 'T2'), pick(4, 'T3'), pick(5, 'T1'), pick(6, 'T2'), pick(7, 'T2')];

    expect(resolvedAs(resolveBracketPicks([...eightTeamBracket()].reverse(), picks, EIGHT_SEEDS))).toEqual(resolvedAs(resolveBracketPicks(eightTeamBracket(), picks, EIGHT_SEEDS)));
  });

  it('pairs a reseeded round the same when the playoff\'s games are listed last round first', () => {
    const wildCard = [pick(1, 'AFC-7'), pick(2, 'AFC-3'), pick(3, 'AFC-5'), pick(4, 'NFC-2'), pick(5, 'NFC-3'), pick(6, 'NFC-4')];

    expect(resolvedAs(resolveBracketPicks([...nflPlayoff()].reverse(), wildCard, NFL_SEEDS))).toEqual(resolvedAs(resolveBracketPicks(nflPlayoff(), wildCard, NFL_SEEDS)));
  });

  it('scores a bracket with a third-place game the same when its games are listed last round first', () => {
    const picks = [pick(1, 'T1'), pick(2, 'T5'), pick(3, 'T2'), pick(4, 'T6'), pick(5, 'T5'), pick(6, 'T2'), pick(7, 'T1'), pick(8, 'T2')];
    const played = withResults(thirdPlaceBracket(), new Map<number, GameResult>([
      [1, { winner: HOME }], [2, { winner: AWAY }], [3, { winner: HOME }], [4, { winner: AWAY }],
      [5, { home: 'T1', away: 'T5', winner: AWAY }], [6, { home: 'T2', away: 'T6', winner: HOME }],
      [7, { home: 'T1', away: 'T6', winner: HOME }],
    ]));

    expect(outcomes(scoreBracketPicks([...played].reverse(), picks, EIGHT_SEEDS, SETTINGS))).toEqual(outcomes(scoreBracketPicks(played, picks, EIGHT_SEEDS, SETTINGS)));
    expect(scoreBracketPicks([...played].reverse(), picks, EIGHT_SEEDS, SETTINGS).picks.get('m7')).toEqual({ outcome: PickOutcome.CORRECT, points: 2 });
  });
});
