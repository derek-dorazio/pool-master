import { bracketInput, HOME_SIDE, homeAwayOf, legacyMatch, MatchSide, withHomeAway } from '../../support/match-sides';
import { expect } from '@jest/globals';
import { matchIsNeutralSite, matchPlaceOf, MatchEnding, MatchStatus, type SportEventRoundMatchResults } from '@poolmaster/shared/domain';
import {
  findReseededPlaceGaps,
  findRoundMatchupProblems,
  matchesPlaceableAfter,
  proposeRoundMatchups,
  reseededRounds,
  roundLooksPlaceable,
  roundPlacementBlocker,
  type RoundMatchup,
} from '../../../packages/core-api/src/modules/events/bracket-reseed';
import type { BracketMatchInput } from '../../../packages/core-api/src/modules/events/sport-event-bracket-service';
import { findBracketProblems } from '../../../packages/core-api/src/modules/events/bracket-problems';
import { bracketRoundSlots, reseedingBracketRoundSlots } from '../../support/round-slots';
import { expectDefined } from '../../support/expect-defined';

// The pure rules of a reseeded bracket (#722), on an NFL-shaped playoff: seven seeds in each
// conference, the 1 seed on a bye, Wild Card games that link nowhere, a Divisional round placed by
// seed, and conference championships and a Super Bowl fed by links.

/** Field row ids are the team's conference and seed: "AFC-1" is the AFC's 1 seed. */
/** The NFL's postseason slots, the Super Bowl its FINAL (#2006): the Divisional round and conference championships reseed (#1926). */
const NFL_ROUND_SLOTS = reseedingBracketRoundSlots(4, [1, 2, 3, 4]);
const seedOf = new Map(['AFC', 'NFC'].flatMap((conference) => [1, 2, 3, 4, 5, 6, 7].map((seed) => [`${conference}-${seed}`, seed] as const)));

interface MatchSpec {
  matchNumber: number;
  round: number;
  home: string | null;
  away: string | null;
  region: string | null;
  advancesTo?: { matchNumber: number; side: MatchSide };
}

function nflPlayoff(): SportEventRoundMatchResults[] {
  const specs: MatchSpec[] = [
    { matchNumber: 1, round: 1, home: 'AFC-2', away: 'AFC-7', region: 'AFC' },
    { matchNumber: 2, round: 1, home: 'AFC-3', away: 'AFC-6', region: 'AFC' },
    { matchNumber: 3, round: 1, home: 'AFC-4', away: 'AFC-5', region: 'AFC' },
    { matchNumber: 4, round: 1, home: 'NFC-2', away: 'NFC-7', region: 'NFC' },
    { matchNumber: 5, round: 1, home: 'NFC-3', away: 'NFC-6', region: 'NFC' },
    { matchNumber: 6, round: 1, home: 'NFC-4', away: 'NFC-5', region: 'NFC' },
    { matchNumber: 7, round: 2, home: 'AFC-1', away: null, region: 'AFC', advancesTo: { matchNumber: 11, side: MatchSide.HOME } },
    { matchNumber: 8, round: 2, home: null, away: null, region: 'AFC', advancesTo: { matchNumber: 11, side: MatchSide.AWAY } },
    { matchNumber: 9, round: 2, home: 'NFC-1', away: null, region: 'NFC', advancesTo: { matchNumber: 12, side: MatchSide.HOME } },
    { matchNumber: 10, round: 2, home: null, away: null, region: 'NFC', advancesTo: { matchNumber: 12, side: MatchSide.AWAY } },
    { matchNumber: 11, round: 3, home: null, away: null, region: 'AFC', advancesTo: { matchNumber: 13, side: MatchSide.HOME } },
    { matchNumber: 12, round: 3, home: null, away: null, region: 'NFC', advancesTo: { matchNumber: 13, side: MatchSide.AWAY } },
    { matchNumber: 13, round: 4, home: null, away: null, region: null },
  ];
  return specs.map((spec) => (legacyMatch({
    id: `m${spec.matchNumber}`,
    sportEventId: 'super-bowl-lxi',
    roundNumber: spec.round,
    slot: NFL_ROUND_SLOTS[spec.round - 1],
    matchNumber: spec.matchNumber,
    homeSportEventParticipantId: spec.home,
    awaySportEventParticipantId: spec.away,
    isNeutralSite: spec.round === 4,
    scheduledDate: null,
    status: MatchStatus.SCHEDULED,
    winnerSide: null,
    homeScore: null,
    awayScore: null,
    homeShootoutScore: null,
    awayShootoutScore: null, ending: MatchEnding.PLAYED,
    advancesToMatchId: spec.advancesTo ? `m${spec.advancesTo.matchNumber}` : null,
    advancesToSide: spec.advancesTo?.side ?? null,
    seedGroupId: spec.region,
    seedGroupCode: spec.region,
    seedGroupName: spec.region,
    homeSpread: null,
    completedAt: null,
    periodScores: [],
    createdAt: new Date('2027-01-01T00:00:00.000Z'),
    updatedAt: new Date('2027-01-01T00:00:00.000Z'),
  })));
}

/** The bracket after Wild Card weekend, each match won by the side named. */
function afterWildCard(winners: ReadonlyMap<number, MatchSide>): SportEventRoundMatchResults[] {
  return nflPlayoff().map((match) => {
    const winnerSide = winners.get(match.matchNumber);
    return winnerSide === undefined ? match : withHomeAway(match, { status: MatchStatus.COMPLETED, winnerSide });
  });
}

// AFC: the 7 upsets the 2, the 3 and the 5 win; NFC: every home team wins.
const UPSET_WEEKEND = new Map([[1, MatchSide.AWAY], [2, MatchSide.HOME], [3, MatchSide.AWAY], [4, MatchSide.HOME], [5, MatchSide.HOME], [6, MatchSide.HOME]]);

/** A matchup with its host on side 2 and the visitor on side 1. */
const pair = (matchNumber: number, home: string, away: string): RoundMatchup => ({ matchNumber, sides: [{ sideNumber: 1, sportEventParticipantId: away }, { sideNumber: 2, sportEventParticipantId: home }] });

describe('reseededRounds', () => {
  it('names each round after a slot the model pairs by reseeding, as the NFL\'s reference data marks all four: rounds 2 to 4, never the Wild Card, which no round feeds', () => {
    expect([...reseededRounds(nflPlayoff())].sort((left, right) => left - right)).toEqual([2, 3, 4]);
  });

  it('reads a slot\'s pairing as how its winners meet in the next round: a reseeding Wild Card slot reseeds the Divisional round, not itself', () => {
    const slots = reseedingBracketRoundSlots(4, [1]);
    expect([...reseededRounds(nflPlayoff().map((match) => ({ ...match, slot: slots[match.roundNumber - 1] })))]).toEqual([2]);
  });

  it('names no round of a bracket whose slots are all fixed, however its matches link', () => {
    const fixed = bracketRoundSlots(4);
    expect(reseededRounds(nflPlayoff().map((match) => ({ ...match, slot: fixed[match.roundNumber - 1] }))).size).toBe(0);
  });
});

describe('roundPlacementBlocker', () => {
  it('blocks placing the Divisional round while a Wild Card game has no result', () => {
    const fiveResults = new Map([...UPSET_WEEKEND].filter(([matchNumber]) => matchNumber !== 6));
    expect(roundPlacementBlocker(afterWildCard(fiveResults), 2)).toEqual({
      code: 'BRACKET_ROUND_NOT_FINISHED',
      reason: 'match 6 of round 1 has no result yet',
    });
  });

  it('blocks placing a round once one of its games has started, and allows it in between', () => {
    const bracket = afterWildCard(UPSET_WEEKEND);
    expect(roundPlacementBlocker(bracket, 2)).toBeNull();

    const started = bracket.map((match) => (match.matchNumber === 9 ? { ...match, status: MatchStatus.IN_PROGRESS } : match));
    expect(roundPlacementBlocker(started, 2)).toMatchObject({ code: 'BRACKET_ROUND_ALREADY_PLAYED' });
  });

  it('blocks placing a round once one of its games has a quarter score, though its status is still scheduled', () => {
    const scored = afterWildCard(UPSET_WEEKEND).map((match) => (match.matchNumber === 9
      ? withHomeAway(match, { periodScores: [{ periodNumber: 1, homeScore: 7, awayScore: 0 }] })
      : match));

    expect(roundPlacementBlocker(scored, 2)).toMatchObject({ code: 'BRACKET_ROUND_ALREADY_PLAYED' });
  });
});

describe('roundLooksPlaceable', () => {
  it('says a round may be placed once every match of the round before has its result and none of its own has started, reading no Game', () => {
    const finished = afterWildCard(UPSET_WEEKEND).map(({ games: _games, ...shape }) => shape);
    const oneShort = finished.map((match) => (match.roundNumber === 1 && match.matchNumber === 6 ? { ...match, status: MatchStatus.SCHEDULED } : match));
    const started = finished.map((match) => (match.roundNumber === 2 && match.matchNumber === 9 ? { ...match, status: MatchStatus.IN_PROGRESS } : match));

    expect([finished, oneShort, started].map((bracket) => roundLooksPlaceable(bracket, 2))).toEqual([true, false, false]);
  });
});

describe('proposeRoundMatchups', () => {
  it('pairs each conference\'s best seed left with its worst and keeps the 1 seed on its bye\'s home side', () => {
    const { matchups, problems } = proposeRoundMatchups(afterWildCard(UPSET_WEEKEND), 2, seedOf);

    expect(problems).toEqual([]);
    expect(matchups).toEqual([
      pair(7, 'AFC-1', 'AFC-7'),
      pair(8, 'AFC-3', 'AFC-5'),
      pair(9, 'NFC-1', 'NFC-4'),
      pair(10, 'NFC-2', 'NFC-3'),
    ]);
  });

  it('gives the bye team the away side when that is the side it holds', () => {
    const bracket = afterWildCard(UPSET_WEEKEND).map((match) => (match.matchNumber === 7
      ? withHomeAway(match, { homeSportEventParticipantId: null, awaySportEventParticipantId: 'AFC-1' })
      : match));

    expect(proposeRoundMatchups(bracket, 2, seedOf).matchups[0]).toEqual(pair(7, 'AFC-7', 'AFC-1'));
  });

  it('proposes nothing and names the region when its teams do not fill its matches', () => {
    const bracket = afterWildCard(UPSET_WEEKEND).filter((match) => match.matchNumber !== 3);

    expect(proposeRoundMatchups(bracket, 2, seedOf)).toEqual({
      matchups: [],
      problems: ['round 2 in AFC has 4 places for 3 teams'],
    });
  });
});

describe('an NFL bracket whose conference championships are reseeded too', () => {
  // The Divisional games link nowhere, so the best seed left hosts each conference championship.
  const unlinkedDivisional = (): SportEventRoundMatchResults[] => nflPlayoff().map((match) => (match.roundNumber === 2
    ? withHomeAway(match, { advancesToMatchId: null, advancesToSide: null })
    : match));

  it('names both the Divisional round and the conference championships as reseeded', () => {
    expect([...reseededRounds(unlinkedDivisional())].sort((left, right) => left - right)).toEqual([2, 3, 4]);
  });

  it('gives the 2 seed the home side over the 4 seed once the 4 seed knocks out the 1 seed', () => {
    // Every home team wins on Wild Card weekend. Divisional: the AFC 4 seed beats the 1 and the 2
    // beats the 3; in the NFC the 1 and 2 seeds win.
    const bracket = unlinkedDivisional().map((match) => {
      const placed: Partial<Record<number, [string, string, MatchSide]>> = {
        7: ['AFC-1', 'AFC-4', MatchSide.AWAY],
        8: ['AFC-2', 'AFC-3', MatchSide.HOME],
        9: ['NFC-1', 'NFC-7', MatchSide.HOME],
        10: ['NFC-2', 'NFC-3', MatchSide.HOME],
      };
      const row = placed[match.matchNumber];
      if (row) return withHomeAway(match, { homeSportEventParticipantId: row[0], awaySportEventParticipantId: row[1], status: MatchStatus.COMPLETED, winnerSide: row[2] });
      return match.roundNumber === 1 ? withHomeAway(match, { status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME }) : match;
    });

    expect(proposeRoundMatchups(bracket, 3, seedOf)).toEqual({
      matchups: [pair(11, 'AFC-2', 'AFC-4'), pair(12, 'NFC-1', 'NFC-2')],
      problems: [],
    });
  });
});

describe('findRoundMatchupProblems', () => {
  const bracket = afterWildCard(UPSET_WEEKEND);
  const proposal = proposeRoundMatchups(bracket, 2, seedOf).matchups;

  it('accepts the proposed pairing, and any other that keeps the bye and each team in its conference', () => {
    expect(findRoundMatchupProblems(bracket, 2, proposal, seedOf)).toEqual([]);
    const swapped = [pair(7, 'AFC-1', 'AFC-5'), pair(8, 'AFC-7', 'AFC-3'), proposal[2], proposal[3]];
    expect(findRoundMatchupProblems(bracket, 2, swapped, seedOf)).toEqual([]);
  });

  it.each([
    ['a match left out', proposal.slice(0, 3), ['match 10 of round 2 is not set']],
    ['a match set twice', [...proposal, proposal[3]], ['match 10 is set more than once']],
    ['a match of another round', [...proposal, pair(11, 'AFC-1', 'AFC-3')], ['match 11 is not in round 2']],
    ['a team that lost on Wild Card weekend', [proposal[0], pair(8, 'AFC-3', 'AFC-6'), proposal[2], proposal[3]], [
      'match 8 side 1 names a team that is not left in round 2',
      '1 team left in round 2 is not placed',
    ]],
    ['a team placed twice', [proposal[0], pair(8, 'AFC-3', 'AFC-7'), proposal[2], proposal[3]], [
      'match 8 side 1 names a team already placed',
      '1 team left in round 2 is not placed',
    ]],
    ['a team moved to the other conference', [proposal[0], pair(8, 'AFC-3', 'NFC-3'), proposal[2], pair(10, 'NFC-2', 'AFC-5')], [
      'match 8 side 1 names a team from NFC, but the match is in AFC',
      'match 10 side 1 names a team from AFC, but the match is in NFC',
    ]],
    ['the bye team moved off its match', [pair(7, 'AFC-3', 'AFC-7'), pair(8, 'AFC-1', 'AFC-5'), proposal[2], proposal[3]], [
      'match 8 side 2 moves a team that holds match 7 side 2',
    ]],
  ])('reports %s', (_case, matchups, expected) => {
    expect(findRoundMatchupProblems(bracket, 2, matchups, seedOf)).toEqual(expected);
  });
});

describe('findBracketProblems on a league that reseeds', () => {
  const asInput = (match: SportEventRoundMatchResults, _index: number, all: readonly SportEventRoundMatchResults[]): BracketMatchInput => (bracketInput({
    matchNumber: match.matchNumber,
    roundNumber: match.roundNumber,
    homeSportEventParticipantId: homeAwayOf(match).homeSportEventParticipantId,
    awaySportEventParticipantId: homeAwayOf(match).awaySportEventParticipantId,
    isNeutralSite: matchIsNeutralSite(match),
    scheduledDate: null,
    advancesTo: match.advancesToMatchId === null ? null : { ...matchPlaceOf(expectDefined(all.find((next) => next.id === match.advancesToMatchId), 'the next match')), side: homeAwayOf(match).advancesToSide ?? MatchSide.HOME },
    seedGroupId: match.seedGroupId,
  }));
  const matches = nflPlayoff().map(asInput);
  const context = { roundNumbers: new Set([1, 2, 3, 4]), finalRoundNumbers: new Set([4]), fieldIds: new Set(seedOf.keys()) };

  it('accepts Wild Card games that link nowhere when the league reseeds, and refuses them when it does not', () => {
    expect(findBracketProblems(matches, { ...context, reseeds: true })).toEqual([]);
    expect(findBracketProblems(matches, context)).not.toEqual([]);
  });

  it('still asks a reseeded bracket for one final, the one match of its FINAL slot\'s round', () => {
    const twoFinals = matches.map((match) => (match.matchNumber === 12 ? { ...match, roundNumber: 4, advancesTo: null } : match));

    expect(findBracketProblems(twoFinals, { ...context, reseeds: true })).toContain('a bracket has one final, the one match of its FINAL slot\'s round, but this one has 2');
  });
});

describe('findReseededPlaceGaps', () => {
  it('finds no gap when each conference\'s open Divisional places match its Wild Card games', () => {
    expect(findReseededPlaceGaps(nflPlayoff())).toEqual([]);
  });

  it('names the conference whose bye team was left out: one place more than the winners to come', () => {
    const noBye = nflPlayoff().map((match) => (match.matchNumber === 7 ? withHomeAway(match, { homeSportEventParticipantId: null }) : match));

    expect(findReseededPlaceGaps(noBye)).toEqual([{ roundNumber: 2, seedGroupId: 'AFC', seedGroupName: 'AFC', openPlaces: 4, winnersToCome: 3 }]);
  });

  it('checks every reseeded round in order, here the Divisional round, the conference championships and the Super Bowl, which loses its NFC place with the NFC game', () => {
    const unlinkedDivisional = nflPlayoff().map((match) => (match.roundNumber === 2 ? withHomeAway(match, { advancesToMatchId: null, advancesToSide: null }) : match));

    expect(findReseededPlaceGaps(unlinkedDivisional)).toEqual([]);
    expect(findReseededPlaceGaps(unlinkedDivisional.filter((match) => match.matchNumber !== 12))).toEqual([
      { roundNumber: 3, seedGroupId: 'NFC', seedGroupName: 'NFC', openPlaces: 0, winnersToCome: 2 },
      { roundNumber: 4, seedGroupId: null, seedGroupName: null, openPlaces: 1, winnersToCome: 0 },
    ]);
  });

  it('counts a side as open when the match linking into it names no side', () => {
    const sideless = nflPlayoff().map((match) => (match.matchNumber === 1
      ? withHomeAway(match, { roundNumber: 2, seedGroupId: 'NFC', seedGroupCode: 'NFC', seedGroupName: 'NFC', advancesToMatchId: 'm8', advancesToSide: null })
      : match));

    expect(findReseededPlaceGaps(sideless)).toEqual([{ roundNumber: 2, seedGroupId: 'AFC', seedGroupName: 'AFC', openPlaces: 3, winnersToCome: 2 }]);
  });
});

describe('roundPlacementBlocker — wording', () => {
  it('names every unfinished game, and every started game, in the plural', () => {
    expect(roundPlacementBlocker(nflPlayoff(), 2)).toEqual({
      code: 'BRACKET_ROUND_NOT_FINISHED',
      reason: 'matches 1, 2, 3, 4, 5, 6 of round 1 have no result yet',
    });
    const twoStarted = afterWildCard(UPSET_WEEKEND).map((match) => (match.matchNumber === 9 || match.matchNumber === 10
      ? { ...match, status: MatchStatus.IN_PROGRESS }
      : match));
    expect(roundPlacementBlocker(twoStarted, 2)).toEqual({
      code: 'BRACKET_ROUND_ALREADY_PLAYED',
      reason: 'matches 9, 10 of round 2 have started',
    });
    const oneStarted = afterWildCard(UPSET_WEEKEND).map((match) => (match.matchNumber === 9 ? { ...match, status: MatchStatus.IN_PROGRESS } : match));
    expect(roundPlacementBlocker(oneStarted, 2)?.reason).toBe('match 9 of round 2 has started');
  });
});

describe('proposeRoundMatchups — edge cases', () => {
  it('sorts a team with no seed after every seeded one, so it meets the best seed', () => {
    const noSevenSeed = new Map([...seedOf].filter(([rowId]) => rowId !== 'AFC-7' && rowId !== 'AFC-5'));

    expect(proposeRoundMatchups(afterWildCard(UPSET_WEEKEND), 2, noSevenSeed).matchups.slice(0, 2)).toEqual([
      pair(7, 'AFC-1', 'AFC-5'),
      pair(8, 'AFC-3', 'AFC-7'),
    ]);
  });

  it('re-proposes the same pairing once the winners are already named in the round', () => {
    const bracket = afterWildCard(UPSET_WEEKEND);
    const placed = proposeRoundMatchups(bracket, 2, seedOf).matchups;
    const saved = bracket.map((match) => {
      const matchup = placed.find((candidate) => candidate.matchNumber === match.matchNumber);
      const teamOn = (sideNumber: number) => matchup?.sides.find((side) => side.sideNumber === sideNumber)?.sportEventParticipantId ?? null;
      return matchup ? withHomeAway(match, { homeSportEventParticipantId: teamOn(2), awaySportEventParticipantId: teamOn(1) }) : match;
    });

    expect(proposeRoundMatchups(saved, 2, seedOf)).toEqual({ matchups: placed, problems: [] });
  });

  it('keeps a Wild Card winner its link already placed in the round', () => {
    // The AFC 3 v 6 game links into match 8 side 2, where the 3 seed already stands.
    const bracket = afterWildCard(UPSET_WEEKEND).map((match) => (match.matchNumber === 2
      ? withHomeAway(match, { advancesToMatchId: 'm8', advancesToSide: MatchSide.HOME })
      : match.matchNumber === 8 ? withHomeAway(match, { homeSportEventParticipantId: 'AFC-3' }) : match));

    const { matchups, problems } = proposeRoundMatchups(bracket.filter((match) => match.seedGroupId === 'AFC' && match.roundNumber <= 2), 2, seedOf);

    expect(problems).toEqual([]);
    expect(matchups).toEqual([pair(7, 'AFC-1', 'AFC-7'), pair(8, 'AFC-3', 'AFC-5')]);
  });

  it('places a bye team that carries no seed on the side it holds', () => {
    const bracket = afterWildCard(UPSET_WEEKEND).filter((match) => match.matchNumber === 1 || match.matchNumber === 7);
    const noByeSeed = new Map([...seedOf].filter(([rowId]) => rowId !== 'AFC-1'));

    expect(proposeRoundMatchups(bracket, 2, noByeSeed)).toEqual({ matchups: [pair(7, 'AFC-1', 'AFC-7')], problems: [] });
  });

  it('refuses a pairing of two teams that each hold a different match, and a pair left with no open match', () => {
    // AFC: the 1 seed holds match 7 and the 5 seed is placed on match 8, so 1 v 5... the best and
    // worst seeds left hold different matches, and the middle pair has nowhere to go.
    const bracket = afterWildCard(new Map([[1, MatchSide.HOME], [2, MatchSide.HOME], [3, MatchSide.HOME]]))
      .filter((match) => match.seedGroupId === 'AFC' && match.roundNumber <= 2)
      .map((match) => (match.matchNumber === 3 ? withHomeAway(match, { awaySportEventParticipantId: 'AFC-6', homeSportEventParticipantId: 'AFC-4' })
        : match.matchNumber === 2 ? withHomeAway(match, { homeSportEventParticipantId: 'AFC-3', awaySportEventParticipantId: 'AFC-7' })
          : match.matchNumber === 8 ? withHomeAway(match, { homeSportEventParticipantId: 'AFC-5' }) : match))
      .filter((match) => match.matchNumber !== 1);

    expect(proposeRoundMatchups(bracket, 2, seedOf)).toEqual({
      matchups: [],
      problems: [
        'round 2 in AFC: the teams in matches 7 and 8 would meet, but each already holds its place',
        'round 2 in AFC has no open match left for a pair',
      ],
    });
  });

  it('counts no team for a Wild Card game without a result', () => {
    expect(proposeRoundMatchups(nflPlayoff(), 2, seedOf).problems).toEqual([
      expect.stringContaining('round 2 in AFC has 4 places for 1 team'),
      expect.stringContaining('round 2 in NFC has 4 places for 1 team'),
    ]);
  });

  it('names the round without a region when its matches carry none', () => {
    const unregioned = afterWildCard(UPSET_WEEKEND)
      .filter((match) => match.seedGroupId === 'AFC' && match.roundNumber <= 2 && match.matchNumber !== 3)
      .map((match) => ({ ...match, seedGroupId: null, seedGroupCode: null, seedGroupName: null }));

    expect(proposeRoundMatchups(unregioned, 2, seedOf).problems).toEqual(['round 2 has 4 places for 3 teams']);
  });
});

describe('findRoundMatchupProblems — wording', () => {
  const bracket = afterWildCard(UPSET_WEEKEND);

  it('names every unset match in the plural, and no unplaced teams while a match is unset', () => {
    expect(findRoundMatchupProblems(bracket, 2, [], seedOf)).toEqual(['matches 7, 8, 9, 10 of round 2 are not set']);
  });

  it('counts unplaced teams in the plural, and names a team or match with no region', () => {
    const proposal = proposeRoundMatchups(bracket, 2, seedOf).matchups;
    const unregioned = bracket.map((match) => (match.matchNumber === 10 ? { ...match, seedGroupId: null, seedGroupCode: null, seedGroupName: null } : match));

    expect(findRoundMatchupProblems(unregioned, 2, [proposal[0], pair(8, 'AFC-3', 'AFC-3'), proposal[2], pair(10, 'NFC-2', 'NFC-2')], seedOf)).toEqual([
      'match 8 side 1 names a team already placed',
      'match 10 side 2 names a team from NFC, but the match is in no region',
      'match 10 side 1 names a team already placed',
      'match 10 side 1 names a team from NFC, but the match is in no region',
      '2 teams left in round 2 are not placed',
    ]);
  });

  it('names a team with no region played into a regional match', () => {
    const unregionedTeam = bracket.map((match) => (match.matchNumber === 6 ? { ...match, seedGroupId: null, seedGroupCode: null, seedGroupName: null } : match));
    const proposal = proposeRoundMatchups(bracket, 2, seedOf).matchups;

    expect(findRoundMatchupProblems(unregionedTeam, 2, proposal, seedOf)).toEqual(['match 9 side 1 names a team from no region, but the match is in NFC']);
  });
});

describe('a reseeded final across seed groups, as the NFL\'s Super Bowl in its seated bracket', () => {
  // The seated bracket leaves the Super Bowl unlinked, since the conference championships' slot
  // reseeds; its one match has no seed group, and each conference's champion comes from its own.
  const conferenceChampions = (): SportEventRoundMatchResults[] => nflPlayoff().map((match) => {
    if (match.roundNumber !== 3) return match;
    const [home, away] = match.matchNumber === 11 ? ['AFC-1', 'AFC-3'] : ['NFC-2', 'NFC-4'];
    return withHomeAway(match, { homeSportEventParticipantId: home, awaySportEventParticipantId: away, advancesToMatchId: null, advancesToSide: null, status: MatchStatus.COMPLETED, winnerSide: match.matchNumber === 11 ? MatchSide.AWAY : MatchSide.HOME });
  });

  it('pairs both conference champions in the final, whose match has no seed group, the better seed on the host side', () => {
    expect(proposeRoundMatchups(conferenceChampions(), 4, seedOf)).toEqual({ matchups: [pair(13, 'NFC-2', 'AFC-3')], problems: [] });
  });

  it('gives a final between two equal seeds the host side by the order of the matches they won, the first match\'s winner hosting: at a neutral site the side is only display order', () => {
    const bothFirstSeeds = conferenceChampions().map((match) => (match.matchNumber === 11 ? withHomeAway(match, { winnerSide: MatchSide.HOME }) : match));
    expect(proposeRoundMatchups(bothFirstSeeds, 4, seedOf)).toEqual({ matchups: [pair(13, 'AFC-1', 'NFC-2')], problems: [] });
    const equal = new Map([...seedOf, ['NFC-2', 1]]);
    expect(proposeRoundMatchups(bothFirstSeeds, 4, equal)).toEqual({ matchups: [pair(13, 'AFC-1', 'NFC-2')], problems: [] });
  });

  it('accepts that pairing either way round, and still refuses a team that is not left in the final', () => {
    const bracket = conferenceChampions();
    expect(findRoundMatchupProblems(bracket, 4, [pair(13, 'NFC-2', 'AFC-3')], seedOf)).toEqual([]);
    expect(findRoundMatchupProblems(bracket, 4, [pair(13, 'AFC-3', 'NFC-2')], seedOf)).toEqual([]);
    expect(findRoundMatchupProblems(bracket, 4, [pair(13, 'NFC-2', 'AFC-1')], seedOf)).toEqual(['match 13 side 1 names a team that is not left in round 4', '1 team left in round 4 is not placed']);
  });

  it('finds no gap before the final: its two places wait for the two conference champions', () => {
    expect(findReseededPlaceGaps(conferenceChampions().map((match) => (match.roundNumber === 3 ? withHomeAway(match, { status: MatchStatus.SCHEDULED, winnerSide: null }) : match)))).toEqual([]);
  });
});


describe('matchesPlaceableAfter: whether a result leaves a match the field sync can now place (#3724, #3734)', () => {
  const [semifinalSlot, finalSlot] = bracketRoundSlots(2);
  /** A fixed bracket: the semifinals' winners meet in the final, whose away side the first semifinal already filled. */
  const fixed = (secondSemifinal: MatchStatus = MatchStatus.COMPLETED): SportEventRoundMatchResults[] => [
    legacyMatch({ id: 's1', roundNumber: 1, matchNumber: 1, slot: semifinalSlot, homeSportEventParticipantId: 'a', awaySportEventParticipantId: 'b', status: MatchStatus.COMPLETED }),
    legacyMatch({ id: 's2', roundNumber: 1, matchNumber: 2, slot: semifinalSlot, homeSportEventParticipantId: 'c', awaySportEventParticipantId: 'd', status: secondSemifinal }),
    legacyMatch({ id: 'f', roundNumber: 2, matchNumber: 1, slot: finalSlot, awaySportEventParticipantId: 'a' }),
  ];
  const finalFill = [{ id: 'f', sideNumber: HOME_SIDE, sportEventParticipantId: 'c' }];

  it('answers yes for a result whose winner sets the last open side of a match whose Game holds no feed id', async () => {
    const asked: string[][] = [];
    await expect(matchesPlaceableAfter(fixed(), fixed()[1], finalFill, async (ids) => { asked.push([...ids]); return new Set(ids); })).resolves.toBe(true);
    expect(asked).toEqual([['f']]);
  });

  it('answers no when the completed match\'s Game already holds its feed id', async () => {
    await expect(matchesPlaceableAfter(fixed(), fixed()[1], finalFill, async () => new Set())).resolves.toBe(false);
  });

  it('answers no, reading nothing, for a result that leaves a side of its next match open', async () => {
    const bracket = fixed().map((match) => (match.id === 'f' ? legacyMatch({ id: 'f', roundNumber: 2, matchNumber: 1, slot: finalSlot }) : match));
    const unlinked = jest.fn(async (ids: readonly string[]) => new Set(ids));
    await expect(matchesPlaceableAfter(bracket, bracket[1], finalFill, unlinked)).resolves.toBe(false);
    expect(unlinked).not.toHaveBeenCalled();
  });

  it('answers yes, reading nothing, for the result that completes the round before an open reseeded round', async () => {
    const [first, second] = reseedingBracketRoundSlots(2, [1]);
    const bracket = fixed().map((match) => ({ ...match, slot: match.roundNumber === 1 ? first : second }));
    const unlinked = jest.fn(async (ids: readonly string[]) => new Set(ids));
    await expect(matchesPlaceableAfter(bracket, bracket[1], [], unlinked)).resolves.toBe(true);
    expect(unlinked).not.toHaveBeenCalled();
  });

  it('answers yes, reading nothing, for a corrected result that replaces a team on a match whose Game already holds its feed id (#3770)', async () => {
    const bracket = fixed().map((match) => (match.id === 'f' ? legacyMatch({ id: 'f', roundNumber: 2, matchNumber: 1, slot: finalSlot, homeSportEventParticipantId: 'c', awaySportEventParticipantId: 'a' }) : match));
    const unlinked = jest.fn(async () => new Set<string>());
    await expect(matchesPlaceableAfter(bracket, bracket[1], [{ id: 'f', sideNumber: HOME_SIDE, sportEventParticipantId: 'd' }], unlinked)).resolves.toBe(true);
    expect(unlinked).not.toHaveBeenCalled();
  });

  it('answers no when a correction writes the same team again on a match whose Game holds its feed id', async () => {
    const bracket = fixed().map((match) => (match.id === 'f' ? legacyMatch({ id: 'f', roundNumber: 2, matchNumber: 1, slot: finalSlot, homeSportEventParticipantId: 'c', awaySportEventParticipantId: 'a' }) : match));
    await expect(matchesPlaceableAfter(bracket, bracket[1], finalFill, async () => new Set())).resolves.toBe(false);
  });

  it('answers no for a reseeded round whose round before still has a match to play', async () => {
    const [first, second] = reseedingBracketRoundSlots(2, [1]);
    const bracket = fixed(MatchStatus.SCHEDULED).map((match) => ({ ...match, slot: match.roundNumber === 1 ? first : second }));
    await expect(matchesPlaceableAfter(bracket, bracket[0], [], async (ids) => new Set(ids))).resolves.toBe(false);
  });
});
